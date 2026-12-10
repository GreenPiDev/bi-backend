import { z } from 'zod';
import { ListQuerySchema } from '../../../core/dto/list-query.dto';
import {
  CurrencyCodeSchema,
  OpportunityStageSchema,
} from '../../opportunities/dto/opportunity.dto';
import { QuoteSpreadsheetInputSchema } from './quote-spreadsheet.dto';

/** Q3/A1-genislemesi: teklifin tek bir genel toplamini gosterebilmek icin secilen
 * hedef para birimi ve kalem para birimlerinden bu hedefe cevrim kuru snapshot'i
 * (bkz. Quote.exchangeRates doc comment'i). */
export const QuoteExchangeRatesSchema = z.object({
  asOf: z.string().max(20).optional(),
  rates: z.partialRecord(CurrencyCodeSchema, z.number().positive()),
});
export type QuoteExchangeRatesDto = z.infer<typeof QuoteExchangeRatesSchema>;

export const FxRatesQuerySchema = z.object({
  base: CurrencyCodeSchema,
  /** Virgulle ayrilmis para birimi listesi, orn. "USD,EUR". */
  targets: z.string().max(100),
});
export type FxRatesQueryDto = z.infer<typeof FxRatesQuerySchema>;

export const QuoteStatusSchema = z.enum([
  'DRAFT',
  'SENT',
  'PENDING_APPROVAL',
  'APPROVED',
  'REJECTED',
  'REVIZE',
  'UNSPECIFIED',
]);

/** Teklif/siparis belgelerindeki azami kalem sayisi (bkz. docs/VARSAYIMLAR.md V86). */
export const MAX_QUOTE_ITEMS = 2000;

const QuoteItemInputSchema = z.object({
  productId: z.string().uuid(),
  /** 0 kabul edilir: is akisinda miktari sifir (ornegin sadece bilgi amacli) satir olabiliyor. */
  quantity: z.number().nonnegative(),
  /** Q3: verilmezse Product.price'tan alinir; verilirse manuel ezme sayilir.
   * QuoteItem.unitPrice @db.Decimal(24, 10): girilen ondalikli deger yuvarlanmadan saklanir. */
  unitPrice: z
    .number()
    .nonnegative()
    .max(999_999_999_999.99, 'Birim fiyat cok buyuk.')
    .optional(),
  discountPct: z.number().min(0).max(100).default(0),
  vatPct: z.number().min(0).max(100).default(0),
  /** Ayni urun bazen TRY, bazen USD olarak teklife giriliyor (ornegin sistemde
   * dolar olarak kayitli bir urun bir teklifte liraya cevrilerek satiliyor) -
   * verilmezse Product.currency'den alinir, verilirse manuel ezme sayilir
   * (unitPrice ile ayni desen). */
  currency: CurrencyCodeSchema.optional(),
  /** Ayni urun bazen baska bir marka adiyla satiliyor (ornegin "kola" diye
   * tanimli bir urun bir teklifte "Pepsi" olarak gorunsun) - verilmezse
   * Product.brand'den alinir, verilirse (bos string dahil) manuel ezme
   * sayilir; Product.brand'i kalici olarak degistirmez. */
  brand: z.string().trim().max(120).optional(),
  /** Verilmezse Product.unit'ten alinir, verilirse manuel ezme sayilir. */
  unit: z.string().trim().max(50).optional(),
  /** Ad-hoc "Ürünleri Gruplayarak Ekle" (bkz. Quote.groupItemsByProduct doc comment'i)
   * - bu satirin ait oldugu grubun serbest metin adi. */
  groupName: z.string().trim().max(200).optional(),
});

/** O2: teklif olustururken isaretlenirse otomatik firsat olusturulur. */
const QuoteOpportunityInputSchema = z.object({
  name: z.string().trim().min(2, 'Firsat adi en az 2 karakter olmalidir.'),
  stage: OpportunityStageSchema.optional(),
  // Opportunity.estimatedValue @db.Decimal(14, 2) - DB'nin kabul edebilecegi ust sinir.
  estimatedValue: z
    .number()
    .nonnegative()
    .max(999_999_999_999.99, 'Tahmini deger cok buyuk.')
    .optional(),
});

export const CreateQuoteSchema = z
  .object({
    accountId: z.string().uuid(),
    /** S3'un muhatap kisisi (bkz. docs/VARSAYIMLAR.md V28) - opsiyonel, verilirse
     * accountId'ye ait bir kisi olmalidir. */
    contactId: z.string().uuid().optional(),
    /** Ust sinir 200'du - gruplu Excel ice aktarmada (V86) 17 grup / 314 kalemlik gercek
     * bir pano teklifi bunu asti. 2000 + main.ts'teki 2mb JSON govde siniri birlikte. */
    /** "Teklife dok" (spreadsheetInput dolu) tekliflerde bos gonderilir; aksi halde en az
     * bir satir zorunlu (asagidaki refine). */
    items: z.array(QuoteItemInputSchema).max(MAX_QUOTE_ITEMS).default([]),
    /** "Teklife dok" - E-Tablodan gelen kalem tablosu + sistem ici tutar (bkz.
     * Quote.itemsSpreadsheet doc comment'i). Verilirse items bos olmalidir. */
    spreadsheetInput: QuoteSpreadsheetInputSchema.optional(),
    opportunity: QuoteOpportunityInputSchema.optional(),
    /** Kullanicinin elle girdigi teklif tarihi - quoteNumber'in gun-icinde-sayaci
     * icin kullandigi sistem tarihinden bagimsizdir. */
    quoteDate: z.coerce.date(),
    /** Serbest metin, orn. "3 is gunu", "2 hafta", "2-3 hafta". */
    leadTime: z.string().trim().max(200).optional(),
    /** Serbest metin, orn. "15 gun", "1 ay", "30.11.2026'a kadar" - leadTime ile ayni desen. */
    validityPeriod: z.string().trim().max(200).optional(),
    /** Tenant'in tanimladigi listeye karsi dogrulanir, bkz. QuotesService.assertValidPaymentMethod. */
    paymentMethod: z.string().trim().max(200).optional(),
    title: z.string().trim().max(200).optional(),
    paymentTerms: z.string().trim().max(4000).optional(),
    salesTerms: z.string().trim().max(4000).optional(),
    deliveryTerms: z.string().trim().max(4000).optional(),
    generalTerms: z.string().trim().max(4000).optional(),
    /** Tenant'in crm_iban_options listesinden coklu secilir, teklife snapshot
     * olarak kopyalanir (bkz. QuotesService.resolveIbanSnapshot). ibanOptionGroupIds
     * ile birlikte verilebilir - gruptaki ve tek tek secilen TUM hesaplar
     * birlestirilir (kullanici talebi: birden fazla grup/hesap ayni teklife
     * eklenebilmeli). */
    ibanOptionIds: z.array(z.string().uuid()).max(20).optional(),
    /** Tenant'in crm_iban_option_groups listesinden coklu secilir - secilen her
     * gruptaki TUM hesaplar teklife snapshot olarak kopyalanir (kullanici talebi,
     * bkz. IbanOptionGroup doc comment'i). ibanOptionIds ile birlikte verilebilir. */
    ibanOptionGroupIds: z.array(z.string().uuid()).max(20).optional(),
    /** Kalemler quoteCurrency disinda bir para biriminde iceriyorsa zorunlu -
     * QuotesService.assertExchangeRatesCoverItems dogrular. */
    quoteCurrency: CurrencyCodeSchema.default('TRY'),
    exchangeRates: QuoteExchangeRatesSchema.optional(),
    /** Ad-hoc: markali PDF sablonu (bkz. docs/VARSAYIMLAR.md V41). Verilmezse
     * tenant'in varsayilan sablonu otomatik atanir (varsa) - bkz. QuotesService.create. */
    templateId: z.string().uuid().nullable().optional(),
    /** Teklifin "gonderen"i (PDF'te gosterilen temsilci) - frontend varsayilan
     * olarak isteği yapan kullaniciyi onceden secili gosterir ama degistirilebilir,
     * bu yuzden zorunlu (createdById'den bagimsiz, bkz. Quote.senderId doc comment'i). */
    senderId: z.string().uuid(),
    /** Ad-hoc "Ürünleri Gruplayarak Ekle" checkbox'ı - bkz. Quote.groupItemsByProduct
     * doc comment'i. */
    groupItemsByProduct: z.boolean().optional(),
    /** "Gruba fiyat atamasi yap" - bkz. Quote.groupPricingEnabled doc comment'i. */
    groupPricingEnabled: z.boolean().optional(),
    /** { [groupName]: KDV dahil tutar } - bkz. Quote.groupPrices. */
    groupPrices: z
      .record(z.string().max(200), z.number().nonnegative().max(1e12))
      .nullable()
      .optional(),
    /** { [groupName]: KDV orani (%) } - bkz. Quote.groupVatRates. */
    groupVatRates: z
      .record(z.string().max(200), z.number().min(0).max(100))
      .nullable()
      .optional(),
    /** Eksik taslak: "Taslak Olarak Kaydet" (frontend kaydedilmemis degisiklik modali /
     * taslak butonu) ile gelir - en az bir urun satiri sarti aranmaz. Kalemsiz teklif
     * DRAFT'tan cikarilamaz, PDF'i alinamaz (bkz. quote-draft.util.ts). */
    isDraft: z.boolean().optional(),
  })
  .refine(
    (dto) =>
      dto.isDraft === true ||
      dto.spreadsheetInput !== undefined ||
      dto.items.length > 0,
    {
      message: 'En az bir urun satiri eklenmelidir.',
      path: ['items'],
    },
  )
  .refine(
    (dto) => dto.spreadsheetInput === undefined || dto.items.length === 0,
    {
      message: 'Excel tablolu teklifte urun satiri gonderilemez.',
      path: ['items'],
    },
  );
export type CreateQuoteDto = z.infer<typeof CreateQuoteSchema>;
export type QuoteItemInputDto = z.infer<typeof QuoteItemInputSchema>;

export const UpdateQuoteSchema = z
  .object({
    /** Bos dizi sadece DRAFT durumunda kalan tekliflerde kabul edilir (eksik taslak,
     * bkz. QuotesService.update ve quote-draft.util.ts). */
    items: z.array(QuoteItemInputSchema).max(MAX_QUOTE_ITEMS).optional(),
    /** Sadece zaten Excel tablolu (itemsSpreadsheet dolu) bir teklifte gecerlidir -
     * tabloyu ve sistem ici tutari birlikte degistirir (bkz. QuotesService.update). */
    spreadsheetInput: QuoteSpreadsheetInputSchema.optional(),
    /** /teklifler listesindeki durum dropdown'undan gelen dogrudan durum degisikligi. */
    status: QuoteStatusSchema.optional(),
    /** Status 'APPROVED' ise zorunlu - hangi depodan otomatik dusulecegi (bkz.
     * docs/PLAN_STOK_MALIYET.md Faz 4, QuotesService.ensureStockDecreaseForQuote). */
    warehouseId: z.string().uuid().optional(),
    /** Ad-hoc revizyon takibi: teklif REVIZE durumundayken `items` ile birlikte
     * gonderilirse zorunludur (bkz. QuotesService.update, revisionNote dogrulamasi). */
    revisionNote: z.string().trim().min(1).max(2000).optional(),
    /** null verilirse muhatap kisi kaldirilir, alan hic verilmezse mevcut deger korunur. */
    contactId: z.string().uuid().nullable().optional(),
    quoteDate: z.coerce.date().optional(),
    /** null verilirse alan temizlenir, hic verilmezse mevcut deger korunur. */
    leadTime: z.string().trim().max(200).nullable().optional(),
    validityPeriod: z.string().trim().max(200).nullable().optional(),
    paymentMethod: z.string().trim().max(200).nullable().optional(),
    title: z.string().trim().max(200).nullable().optional(),
    paymentTerms: z.string().trim().max(4000).nullable().optional(),
    salesTerms: z.string().trim().max(4000).nullable().optional(),
    deliveryTerms: z.string().trim().max(4000).nullable().optional(),
    generalTerms: z.string().trim().max(4000).nullable().optional(),
    /** Hic verilmezse (undefined) mevcut IBAN snapshot'i korunur; verilirse
     * (bos array dahil) ibanOptionGroupIds ile birlikte snapshot'i yeniden
     * hesaplar (bkz. QuotesService.resolveIbanSnapshot). ibanOptionGroupIds ile
     * birlikte verilebilir - ikisindeki TUM hesaplar birlestirilir. */
    ibanOptionIds: z.array(z.string().uuid()).max(20).optional(),
    /** Hic verilmezse (undefined) mevcut IBAN snapshot'i korunur; verilirse
     * (bos array dahil) ibanOptionIds ile birlikte snapshot'i yeniden hesaplar -
     * secilen her gruptaki TUM hesaplar dahil edilir (bkz. IbanOptionGroup doc
     * comment'i). */
    ibanOptionGroupIds: z.array(z.string().uuid()).max(20).optional(),
    quoteCurrency: CurrencyCodeSchema.optional(),
    exchangeRates: QuoteExchangeRatesSchema.optional(),
    /** null verilirse sablon kaldirilir (sade export'a doner), hic verilmezse mevcut
     * deger korunur. */
    templateId: z.string().uuid().nullable().optional(),
    /** Verilirse gonderen degistirilir, hic verilmezse mevcut deger korunur. */
    senderId: z.string().uuid().optional(),
    /** Ad-hoc "Ürünleri Gruplayarak Ekle" checkbox'ı - bkz. Quote.groupItemsByProduct
     * doc comment'i. */
    groupItemsByProduct: z.boolean().optional(),
    groupPricingEnabled: z.boolean().optional(),
    groupPrices: z
      .record(z.string().max(200), z.number().nonnegative().max(1e12))
      .nullable()
      .optional(),
    /** { [groupName]: KDV orani (%) } - bkz. Quote.groupVatRates. */
    groupVatRates: z
      .record(z.string().max(200), z.number().min(0).max(100))
      .nullable()
      .optional(),
    /** Status 'REJECTED' ise zorunlu - kullanicinin crm_quote_rejection_reason_options
     * listesinden sectigi red sebebi (bkz. QuotesListPage'deki durum dropdown'u,
     * ApproveQuoteModal ile ayni "once onay, sonra geri bildirim" deseni). */
    rejectionReason: z.string().trim().min(1).optional(),
    /** Opsiyonel ek aciklama - hangi sebep secilirse secilsin girilebilir. */
    rejectionNote: z.string().trim().max(2000).optional(),
  })
  .refine((dto) => dto.status !== 'APPROVED' || dto.warehouseId !== undefined, {
    message: 'Onaylamak icin depo secimi gerekli.',
    path: ['warehouseId'],
  })
  .refine(
    (dto) => dto.status !== 'REJECTED' || dto.rejectionReason !== undefined,
    {
      message: 'Red sebebi secimi gerekli.',
      path: ['rejectionReason'],
    },
  );
export type UpdateQuoteDto = z.infer<typeof UpdateQuoteSchema>;

/** `POST /quotes/:id/approve` - hangi depodan otomatik dusulecegi (bkz.
 * docs/PLAN_STOK_MALIYET.md Faz 4 karar 5: kullanici her onayda depoyu secer). */
export const ApproveQuoteSchema = z.object({
  warehouseId: z.string().uuid('Depo secimi gerekli.'),
});
export type ApproveQuoteDto = z.infer<typeof ApproveQuoteSchema>;

/** `POST /quotes/:id/reject` - ApproveQuoteSchema ile ayni "once onay, sonra geri
 * bildirim modali" deseni: kullanici bir red sebebi secer (tanimli listeden, bkz.
 * QuoteRejectionReasonOption), istege bagli olarak ek aciklama ekleyebilir. */
export const RejectQuoteSchema = z.object({
  reason: z.string().trim().min(1, 'Red sebebi secimi gerekli.'),
  note: z.string().trim().max(2000).optional(),
});
export type RejectQuoteDto = z.infer<typeof RejectQuoteSchema>;

/** `POST /quotes/:id/reopen` - kilitli (APPROVED/REJECTED) bir teklifin durumunu
 * degistirir (patron istegi, bkz. docs/VARSAYIMLAR.md). APPROVE izni ve gerekce
 * (note) zorunlu. APPROVED'dan cikarken stok iadesi + satis siparisi iptali
 * otomatik yapilir (bkz. QuotesService.reopen). Hedef APPROVED ise (sadece
 * REJECTED'dan mumkun) depo, hedef REJECTED ise red sebebi zorunlu. */
export const ReopenQuoteSchema = z
  .object({
    status: QuoteStatusSchema,
    note: z
      .string()
      .trim()
      .min(1, 'Gerekce zorunludur.')
      .max(2000, 'Gerekce en fazla 2000 karakter olabilir.'),
    warehouseId: z.string().uuid().optional(),
    rejectionReason: z.string().trim().min(1).optional(),
  })
  .refine((dto) => dto.status !== 'APPROVED' || dto.warehouseId !== undefined, {
    message: 'Onaylamak icin depo secimi gerekli.',
    path: ['warehouseId'],
  })
  .refine(
    (dto) => dto.status !== 'REJECTED' || dto.rejectionReason !== undefined,
    { message: 'Red sebebi secimi gerekli.', path: ['rejectionReason'] },
  );
export type ReopenQuoteDto = z.infer<typeof ReopenQuoteSchema>;

export const QuoteQuerySchema = ListQuerySchema.extend({
  accountId: z.string().uuid().optional(),
  status: QuoteStatusSchema.optional(),
  /** Kaydi olusturan kullaniciya gore filtre (liste sayfasi filtre penceresi). */
  createdById: z.string().optional(),
  /** Teklif tarihi filtresi (liste sayfasi filtre penceresi) - hem tek tarih ("su
   * tarihten itibaren") hem aralik ("iki tarih arasi") secimi frontend'de bu ayni
   * from/to ciftine cevrilir - bkz. opportunity.dto.ts'teki ayni desen. */
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});
/** `q` (ListQuerySchema'dan miras) - serbest metin arama: baslik, teklif no, firma adi,
 * olusturan kullanici adi (bkz. QuotesService.list). */
export type QuoteQueryDto = z.infer<typeof QuoteQuerySchema>;

/** /teklifler?tab=reports filtre penceresi - KPI kartlari/grafikler icin ayni
 * tek-tarih/aralik deseni (bkz. QuoteQuerySchema.from/to), ama sayfalama/arama yok.
 * createdById: /settings/kullanicilar/:slug sayfasinda "Oluşturduğu Teklifler" karti
 * acilinca ayni grafikleri tek bir kullaniciya daraltmak icin (bkz. UserStatsPage). */
export const QuoteReportsQuerySchema = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  createdById: z.string().optional(),
});
export type QuoteReportsQueryDto = z.infer<typeof QuoteReportsQuerySchema>;

/** /teklifler?tab=reports "Durum Bazlı Toplam Değer" pasta grafigi - QuoteReportsQuerySchema
 * + kullanicinin grafikten degistirebildigi ortak para birimi (varsayilan TRY). */
export const QuoteValueByStatusQuerySchema = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  createdById: z.string().optional(),
  displayCurrency: CurrencyCodeSchema.default('TRY'),
});
export type QuoteValueByStatusQueryDto = z.infer<
  typeof QuoteValueByStatusQuerySchema
>;
