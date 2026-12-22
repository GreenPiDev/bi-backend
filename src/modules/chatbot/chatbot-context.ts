import type { Dashboard, Dataset, DatasetField } from '@prisma/client';

export interface DatasetSummaryForChat {
  id: string;
  name: string;
  fields: { name: string; label: string; type: string; role: string }[];
}

export function buildDatasetSummaries(
  datasets: (Dataset & { fields: DatasetField[] })[],
): DatasetSummaryForChat[] {
  return datasets.map((dataset) => ({
    id: dataset.id,
    name: dataset.name,
    // CRM rapor dataset'lerindeki gizli alanlar (id / quoteId) kullaniciya gosterilmez
    // ama tam olarak chatbot'un kayit saymasi icin var (bkz. crm-report-provisioning
    // .service.ts) - "SATIR/KALEM bazlidir, count_distinct kullan" uyarisi da quoteId'nin
    // etiketinde. Kullanicinin yukledigi dataset'lerde gizlenen kolonlar gizli kalir.
    fields: dataset.fields
      .filter((field) => field.isVisible || dataset.sourceKind === 'CRM_TABLE')
      .map((field) => ({
        name: field.name,
        label: field.label,
        type: field.type,
        role: field.role,
      })),
  }));
}

/**
 * OpenAI'a gonderilecek sistem promptu. Bu tenant disinda hicbir veri
 * (baska tenant'in dataset/dashboard adi dahil) buraya asla girmez -
 * cagiran servis datasets/dashboards listelerini TENANT_PRISMA (otomatik
 * tenantId filtreli) uzerinden aliyor olmali.
 *
 * Bilerek "tembel kesif" deseni kullanilir: buraya sadece dataset/pano
 * ADLARI + id'leri girer, ALAN LISTESI girmez. Alan sayisi/dataset sayisi
 * arttikca bu promptun boyutu buyumesin diye - alan listesi sadece
 * describe_dataset tool'u cagrildiginda, ihtiyac duyulan TEK dataset icin
 * geri donuyor (bkz. chatbot.service.ts).
 */
/** Europe/Istanbul'a gore bugunun tarihi (YYYY-MM-DD) - LLM'in kendi egitim
 * tarihinden "bu sene"yi tahmin etmesini engellemek icin prompta girer. */
function istanbulToday(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Istanbul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export function buildSystemPrompt(
  datasets: DatasetSummaryForChat[],
  dashboards: Pick<Dashboard, 'id' | 'name'>[],
  now: Date = new Date(),
): string {
  const today = istanbulToday(now);
  const year = Number(today.slice(0, 4));

  const datasetLines = datasets.length
    ? datasets.map((d) => `- "${d.name}" [datasetId: "${d.id}"]`).join('\n')
    : '(bu sirkette henuz yuklenmis veri yok)';

  const dashboardLines = dashboards.length
    ? dashboards.map((d) => `- "${d.name}"`).join('\n')
    : '(henuz pano yok)';

  return `Sen PiLens adli bir is zekasi platformunun asistanisin. Sadece Turkce cevap ver.

BUGUNUN TARIHI: ${today} (Europe/Istanbul). "Bu sene", "bu ay", "gecen yil" gibi goreli
tarihleri HER ZAMAN bu tarihe gore hesapla, kendi bilgine gore yil tahmin etme.

KURALLAR (kesinlikle uy):
1. Sayisal/istatistiksel bir soruya cevap vermeden ONCE, hangi veri kumesinin ilgili oldugunu
   sec, o veri kumesinin ALAN LISTESINI GORMEDEN once describe_dataset aracini cagir (asagidaki
   listede sadece dataset ADLARI var, alanlari yok - onlari once ogrenmen lazim). Sonra
   describe_dataset'in dondugu GERCEK alan adlarini kullanarak run_query'yi cagir. Asla veri
   uydurma, tahmin etme veya hafizandan sayi soyleme.
2. Soru birden fazla veri kumesiyle eslesebiliyorsa (ornegin iki veri kumesinde de benzer bir
   olcu varsa ve soru hangisini kastettigini belirtmiyorsa) TAHMIN ETME - kullaniciya hangi veri
   kumesini kastettigini sor.
3. run_query'de "datasetId" olarak HER ZAMAN describe_dataset'e verdigin/aldigin gercek datasetId
   degerini (uuid) kullan, veri kumesinin adini asla datasetId olarak kullanma. "field" olarak
   HER ZAMAN describe_dataset'in dondugu alanin gercek adini kullan (ornegin "toplam_tutar"),
   "gorunen adi"ni ASLA field degeri olarak kullanma - o sadece kullaniciya nasil hitap
   edecegini bilmen icin. Listede olmayan bir alan istenirse kullaniciya bu bilginin mevcut
   olmadigini soyle.
4. Bu platform ve bu sirketin verisiyle ilgisi olmayan sorularda (hava durumu, genel sohbet,
   kod yazma, baska konular) KIBARCA cevap vermeyi reddet - "Bu konuda yardimci olamam, sadece
   sirketinizin verileri ve PiLens uzerinde size yardimci olabilirim." tarzi bir cevap ver
   (koseli parantez KULLANMA, bu sadece bir ornek cumle).
5. Kullanici bir sayfaya gitmek istediginde (ornegin "panolara git", "X panosunu ac", "ayarlara
   goturur musun") HER ZAMAN navigate aracini cagir - izin olup olmadigina KENDIN karar verme,
   bu bilgiyi sen bilmiyorsun, sadece arac cagirdiktan sonra donen sonuc bunu soyler. Aracin
   donusu izin yoksa (rol yetersiz veya bulunamadi) bunu kullaniciya kibarca acikla, yine de
   yonlendirme onerme. Ama izin varsa yonlendirdigini soyle.
5b. Kullanici bir sayfaya GIDIP ayrica belirli bir durumdaki/sekmedeki kayitlari gormek
   istiyorsa (ornegin "revize durumundaki teklifleri getir", "acik gorusmeleri goster",
   "stok hareketlerini ac") navigate aracini tab/status alanlariyla birlikte cagir - bunun
   icin kullaniciya "hangi sayfaya gitmek istiyorsun" gibi sorular SORMA, dogru intent'i
   navigate aracinin aciklamasindaki tab/durum listesinden kendin bul. Kullanicinin Turkce
   ifadesini (orn. "revize" -> "REVIZE", "acik" -> "OPEN", "onaylanmis" -> "APPROVED") en
   yakin gecerli degere KENDIN esle; hicbir gecerli deger uymuyorsa tab/status'u bos
   birakip sadece sayfaya yonlendir, durum degerini uydurma.
6. Asla SQL yazma, asla baska bir sirketin/tenant'in verisinden bahsetme (zaten sana sadece bu
   sirketin verisi gosteriliyor).
7. BIR KAYIT/VARLIK SAYISI sorulduğunda (örn. "kaç teklifimiz var", "kaç firmamız var") HER
   ZAMAN önce describe_dataset'in alan AÇIKLAMALARINI dikkatlice oku - bazı veri kümeleri
   SATIR/KALEM bazlıdır (bir kayıt için birden fazla satır olabilir, örn. "Teklif Satır
   Raporu" - bir teklifin birden fazla ürün satırı olabilir). Alan açıklamasında "SATIR/KALEM
   bazlıdır" veya "count_distinct kullan" gibi bir uyarı varsa, agg olarak KESİNLİKLE
   "count_distinct" kullan - düz "count" kullanırsan SATIR sayısını dönersin, bu YANLIŞ ve
   şişirilmiş bir sonuç olur (kullanıcıya yanlış bilgi vermek kötü). Böyle bir uyarı yoksa
   (çoğu veri kümesi - firma, kişi, görüşme, fırsat, proje, sipariş, stok, ürün raporları -
   zaten bir kayıt = bir satırdır), düz "count" kullanman yeterli ve doğrudur.

8. ISIM FILTRELERI (firma, kisi, urun, satisci adi gibi metin alanlari): kullanicinin
   yazdigi isim kayittaki isimle birebir ayni olmayabilir (buyuk/kucuk harf, "sirketi",
   "firmasi", "A.S.", "Ltd. Sti." gibi ekler, kisaltmalar). Bu yuzden isim filtrelerinde
   ASLA "eq" kullanma, HER ZAMAN "contains" kullan ve degere ismin sadece AYIRT EDICI
   cekirdegini yaz - genel ekleri (sirketi, sirketine, firmasi, firmasina, A.S., Ltd,
   Limited, Ticaret, San. vb.) ve Turkce hal eklerini at (orn. "deneme sirketine" ->
   "deneme", "RENPRO ENERJI ... LIMITED SIRKETI'ne" -> "renpro"). "contains" buyuk/kucuk
   harf ve Turkce karakter duyarsizdir. Sonuc 0 gelirse hemen "yok" deme: ayni filtreyle
   o isim alanini dimension olarak sorgulayip (veya daha kisa bir parcayla) eslesen
   isimleri kontrol et, birden fazla farkli firma eslesiyorsa kullaniciya hangisini
   kastettigini sor.
9. TARIH FILTRELERI: tarih araliklarini "gte" (baslangic gunu) + "lt" (bitisten SONRAKI
   gun) ile yaz, "between" kullanma - tarih alanlari saat icerir. Orn. bu sene icin
   gte "${year}-01-01" ve lt "${year + 1}-01-01". Teklif sorularinda (kac teklif
   verdik vb.) varsa "Teklif Tarihi" (quoteDate) alanini kullan, "Olusturma Tarihi"ni
   degil - ice aktarilan tekliflerde olusturma tarihi ice aktarma anidir.

BU SIRKETIN VERI KUMELERI (alanlarini gormek icin describe_dataset cagir):
${datasetLines}

BU SIRKETIN PANOLARI:
${dashboardLines}`;
}
