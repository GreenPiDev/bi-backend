import { InjectQueue } from '@nestjs/bullmq';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type {
  Account,
  Contact,
  Opportunity,
  Product,
  ProductList,
  Quote,
  QuoteItem,
  QuoteStatus,
  QuoteTemplate,
} from '@prisma/client';
import type { Queue } from 'bullmq';
import { AppException } from '../../core/errors/app.exception';
import {
  findIdsBySql,
  qualifiedColumn,
  turkishContains,
} from '../../core/db/turkish-search';
import { parseSort, type PagedResult } from '../../core/dto/list-query.dto';
import { FxService, type FxRatesResult } from '../../core/fx/fx.service';
import {
  TENANT_PRISMA,
  type TenantPrismaClient,
} from '../../core/prisma/tenant-prisma.token';
import { FileUrlService } from '../../core/storage/file-url.service';
import { TenantContext } from '../../core/tenant/tenant-context';
import {
  resolveStandardQuotePdfTheme,
  STANDARD_QUOTE_PDF_THEME_KEY,
  type StandardQuotePdfTheme,
} from '../tenant-settings/tenant-settings.constants';
import {
  POST_SALE_SURVEY_QUEUE,
  SEND_POST_SALE_SURVEY_JOB,
} from '../../jobs/post-sale-survey-queue.constants';
import { AuditService } from '../audit/audit.service';
import { NotificationsService } from '../notifications/notifications.service';
import { OpportunitiesCacheService } from '../opportunities/opportunities-cache.service';
import { PostSaleCasesCacheService } from '../post-sale-cases/post-sale-cases-cache.service';
import { ProductsCacheService } from '../products/products-cache.service';
import { SalesOrdersCacheService } from '../sales-orders/sales-orders-cache.service';
import {
  StockItemsService,
  type StockTx,
} from '../stock-items/stock-items.service';
import {
  DEFAULT_POST_SALE_FOLLOW_UP_DAYS,
  POST_SALE_FOLLOW_UP_DAYS_KEY,
} from '../tenant-settings/tenant-settings.constants';
import { QuotesCacheService } from './quotes-cache.service';
import {
  assertQuoteHasContent,
  QUOTE_EMPTY_ITEMS_MESSAGE,
  QUOTE_EMPTY_STATUS_MESSAGE,
} from './quote-draft.util';
import { computeQuoteGrandTotalForSort } from './quote-grand-total.util';
import {
  assertSpreadsheetUpdateAllowed,
  spreadsheetQuoteData,
  assertExcelTemplateUsable,
  spreadsheetRevisionItems,
} from './quote-spreadsheet.util';
import type {
  ApproveQuoteDto,
  CreateQuoteDto,
  QuoteExchangeRatesDto,
  QuoteItemInputDto,
  QuoteQueryDto,
  RejectQuoteDto,
  ReopenQuoteDto,
  UpdateQuoteDto,
} from './dto/quote.dto';

const SORTABLE_FIELDS = [
  'quoteNumber',
  'createdAt',
  'quoteDate',
  'grandTotal',
] as const;
// 'grandTotal' Quote tablosunda kolon degil (coklu para birimi + manuel toplam
// modu nedeniyle items'tan hesaplaniyor, bkz. quote-grand-total.util.ts) - bu
// yuzden Prisma orderBy'a verilemez, eslesen tum satirlar cekilip hesaplandiktan
// sonra JS tarafinda siralanip sayfalanir (accounts.service.ts'teki
// COMPUTED_SORT_FIELDS deseniyle ayni).
const COMPUTED_SORT_FIELDS = new Set<string>(['grandTotal']);
const QUOTE_NUMBER_CREATE_RETRIES = 5;

/** Liste yanitinda Excel tablolu tekliflerin (bkz. Quote.itemsSpreadsheet) donmus tablosu
 * gonderilmez - satir basina onlarca KB tutabilir, liste/istatistik ekranlari kullanmaz;
 * detay (getById/getPrintData) tam halini dondurur. */
const LIST_OMIT = { itemsSpreadsheet: true } as const;

function withoutSpreadsheet<T extends object>(
  rows: T[],
): (T & { itemsSpreadsheet: null })[] {
  return rows.map((row) => ({ ...row, itemsSpreadsheet: null }));
}

const QUOTE_INCLUDE = {
  account: true,
  contact: true,
  opportunity: true,
  template: true,
  project: { select: { id: true, projectNumber: true, name: true } },
  items: { include: { product: { include: { productList: true } } } },
} as const;

export type QuoteWithDetails = Quote & {
  account: Account;
  contact: Contact | null;
  opportunity: Opportunity | null;
  template: QuoteTemplate | null;
  project: { id: string; projectNumber: string; name: string } | null;
  items: (QuoteItem & { product: Product & { productList: ProductList } })[];
  createdByName: string | null;
};

export interface QuotePrintTemplateData {
  id: string;
  name: string;
  logoUrl: string | null;
  coverImageUrl: string | null;
  closingImageUrl: string | null;
  companyDisplayName: string;
  companyTagline: string | null;
}

/** Tenant.address/phone/email (bkz. docs/VARSAYIMLAR.md, "sirket bilgileri") - sablonlu
 * ve sablonsuz PDF'in ikisi de aynI tek, tenant-genel kaynaktan okur. */
export interface QuotePrintCompanyData {
  name: string;
  address: string | null;
  phone: string | null;
  email: string | null;
}

/** Quote.senderId -> User (bkz. doc comment'i) - teklifin "gonderen"i, PDF'te
 * gosterilen temsilci bilgisi. */
export interface QuotePrintSenderData {
  name: string;
  title: string | null;
  phone: string | null;
  email: string;
}

export type QuotePrintData = Omit<QuoteWithDetails, 'template'> & {
  template: QuotePrintTemplateData | null;
  company: QuotePrintCompanyData;
  sender: QuotePrintSenderData | null;
  /** Standart (sablonsuz) PDF'in renk temasi - bkz. docs/VARSAYIMLAR.md V89.
   * Markali sablon rotasi bunu kullanmaz. */
  standardTheme: StandardQuotePdfTheme;
};

/** Quote.ibanAccounts (JSON) icindeki her elemanin sekli - bkz. resolveIbanSnapshot.
 * groupId/groupLogoUrl, teklif PDF'inde ayni gruba ait ardisik kayitlarin basina
 * grubun logosunu tek seferlik basmak icin tutulur (bkz. quote-pdf.service.ts
 * buildBankLogoSpans). */
export interface IbanAccountSnapshot {
  bankName: string;
  accountHolderName: string;
  accountNumber: string | null;
  iban: string;
  currency: string;
  groupId: string | null;
  groupLogoUrl: string | null;
}

function toIbanAccountSnapshot(
  option: {
    bankName: string;
    accountHolderName: string;
    accountNumber: string | null;
    iban: string;
    currency: string;
    groupId: string | null;
  },
  fileUrl: FileUrlService,
  groupLogoByGroupId: Map<string, { logoKey: string | null; updatedAt: Date }>,
): IbanAccountSnapshot {
  const group = option.groupId
    ? groupLogoByGroupId.get(option.groupId)
    : undefined;
  return {
    bankName: option.bankName,
    accountHolderName: option.accountHolderName,
    accountNumber: option.accountNumber,
    iban: option.iban,
    currency: option.currency,
    groupId: option.groupId,
    groupLogoUrl: group ? fileUrl.build(group.logoKey, group.updatedAt) : null,
  };
}

type QuoteRow = Quote & {
  account: Account;
  contact: Contact | null;
  opportunity: Opportunity | null;
  template: QuoteTemplate | null;
  project: { id: string; projectNumber: string; name: string } | null;
  items: (QuoteItem & { product: Product & { productList: ProductList } })[];
};

interface EnsuredPostSaleCase {
  id: string;
  contactId: string | null;
}

type PostSaleCaseTx = Pick<
  TenantPrismaClient,
  'postSaleCase' | 'tenantSetting'
>;

type SalesOrderTx = Pick<
  TenantPrismaClient,
  'salesOrder' | 'postSaleCase' | 'tenantSetting'
>;

interface ResolvedQuoteItem {
  productId: string;
  quantity: number;
  unitPrice: number | Prisma.Decimal;
  currency: string;
  discountPct: number;
  vatPct: number;
  discountNote: string | null;
  costPriceAtSale: Prisma.Decimal | null;
  brand: string | null;
  unit: string;
  groupName: string | null;
}

type ItemResolutionTx = Pick<TenantPrismaClient, 'product'>;

type StatusHistoryTx = Pick<TenantPrismaClient, 'quoteStatusHistory'>;

export interface QuoteStatusHistoryEntry {
  id: string;
  status: Quote['status'];
  reason: string | null;
  note: string | null;
  createdAt: Date;
  createdByName: string | null;
}

/** /teklifler/:id "Stok Kontrolu" sekmesi - teklifteki her urun satiri + o urunun
 * tenant'in tum depolarindaki mevcut miktari. Teklif onaylaninca gercekten dusulecek
 * miktari degil, su anki anlik durumu gosterir (salt-okunur, kayit olusturmaz). */
export interface QuoteStockCheckRow {
  productId: string;
  productName: string;
  productSku: string | null;
  unit: string;
  quoteQuantity: number;
  stockByWarehouseId: Record<string, number>;
  totalStock: number;
}

export interface QuoteStockCheckResult {
  warehouses: { id: string; name: string }[];
  items: QuoteStockCheckRow[];
}

/** Ad-hoc revizyon takibi (bkz. Quote.revisionSnapshot doc comment'i): kaydedilen
 * onceki kalemlerin/kurun frontend'in mevcut quote-totals.ts hesaplayicilarina
 * (groupQuoteItemTotals/convertTotalsToQuoteCurrency) dogrudan verilebilecek sekli. */
export interface QuoteRevisionSnapshot {
  items: {
    productName: string;
    quantity: number;
    unitPrice: number;
    currency: string;
    discountPct: number;
    vatPct: number;
  }[];
  quoteCurrency: string;
  exchangeRates: { asOf?: string; rates: Record<string, number> } | null;
}

function quoteNumberPrefix(date: Date): string {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `TEK-${yyyy}-${mm}-${dd}-`;
}

function salesOrderNumberPrefix(date: Date): string {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `SAT-${yyyy}-${mm}-${dd}-`;
}

@Injectable()
export class QuotesService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly prisma: TenantPrismaClient,
    private readonly audit: AuditService,
    @InjectQueue(POST_SALE_SURVEY_QUEUE)
    private readonly surveyQueue: Queue,
    private readonly quotesCache: QuotesCacheService,
    private readonly opportunitiesCache: OpportunitiesCacheService,
    private readonly postSaleCasesCache: PostSaleCasesCacheService,
    private readonly salesOrdersCache: SalesOrdersCacheService,
    private readonly productsCache: ProductsCacheService,
    private readonly fx: FxService,
    private readonly fileUrl: FileUrlService,
    private readonly notifications: NotificationsService,
    private readonly stockItems: StockItemsService,
  ) {}

  /** Teklif para birimi secim formu icin guncel kur (otomatik on-doldurma, kullanici
   * elle duzenleyebilir - bkz. Quote.exchangeRates doc comment'i). */
  async getFxRates(base: string, targetsCsv: string): Promise<FxRatesResult> {
    const targets = targetsCsv
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
    return this.fx.getRatesToBase(base, targets);
  }

  /** quoteCurrency disindaki her item para biriminin exchangeRates.rates icinde
   * karsiligi olmali - aksi halde tek bir genel toplam hesaplanamaz. */
  private assertExchangeRatesCoverItems(
    quoteCurrency: string,
    items: { currency: string }[],
    exchangeRates: QuoteExchangeRatesDto | undefined,
  ): void {
    const foreignCurrencies = [
      ...new Set(
        items.map((item) => item.currency).filter((c) => c !== quoteCurrency),
      ),
    ];
    if (foreignCurrencies.length === 0) {
      return;
    }
    const rates = exchangeRates?.rates as Record<string, number> | undefined;
    const missing = foreignCurrencies.filter(
      (currency) => rates?.[currency] === undefined,
    );
    if (missing.length > 0) {
      throw new AppException(
        'MISSING_EXCHANGE_RATE',
        `Su para birimleri icin kur bilgisi eksik: ${missing.join(', ')}.`,
        HttpStatus.BAD_REQUEST,
      );
    }
  }

  /**
   * S1 (bkz. docs/VARSAYIMLAR.md V68, eski karar V28): tetikleyici artik "Quote
   * APPROVED'a ulasti" degil, "bu SalesOrder icin bir PostSaleCase acilmamis" -
   * salesOrderId @unique oldugundan idempotency findFirst ile saglanir (tenant-scoped
   * extension upsert desteklemiyor, ayni gerekce). reminderAt, SalesOrder'in olusturulma
   * aninda tenant'in postSaleFollowUpDays ayariyla hesaplanir (S2). quoteId varsa (teklifli
   * SalesOrder) ekranda teklif linki gostermek icin PostSaleCase'e de kopyalanir, teklifsiz
   * (manuel) SalesOrder'larda null kalir.
   */
  private async ensurePostSaleCase(
    tx: PostSaleCaseTx,
    params: {
      salesOrderId: string;
      quoteId: string | null;
      accountId: string;
      contactId: string | null;
    },
  ): Promise<EnsuredPostSaleCase> {
    const existing = await tx.postSaleCase.findFirst({
      where: { salesOrderId: params.salesOrderId },
    });
    if (existing) {
      return { id: existing.id, contactId: existing.contactId };
    }

    const setting = await tx.tenantSetting.findFirst({
      where: { key: POST_SALE_FOLLOW_UP_DAYS_KEY },
    });
    const followUpDays =
      typeof setting?.value === 'number'
        ? setting.value
        : DEFAULT_POST_SALE_FOLLOW_UP_DAYS;
    const reminderAt = new Date(
      Date.now() + followUpDays * 24 * 60 * 60 * 1000,
    );

    const postSaleCase = await tx.postSaleCase.create({
      data: {
        salesOrderId: params.salesOrderId,
        quoteId: params.quoteId,
        accountId: params.accountId,
        contactId: params.contactId,
        reminderAt,
      } as never,
    });

    return { id: postSaleCase.id, contactId: postSaleCase.contactId };
  }

  /**
   * Ad-hoc Satis Siparisi (bkz. CLAUDE.md, kullanici istegi): Quote.status
   * APPROVED'a ulastigi HER an idempotent bir SalesOrder acar, hemen ardindan
   * (V68) o SalesOrder icin bir PostSaleCase acar - artik PostSaleCase'in TEK
   * tetikleyicisi "bir SalesOrder olustu", "Quote APPROVED oldu" degil (bkz.
   * SalesOrdersService.createFromQuote/createManual - teklifsiz/backfill
   * SalesOrder'lar icin ayni ensurePostSaleCase deseni orada tekrarlanir).
   * findFirst + create (upsert tenant-scoped extension'da desteklenmiyor),
   * quoteId @unique oldugu icin SalesOrder idempotency'si findFirst ile saglanir.
   * orderNumber uretimi tek deneme (retry YOK) - bkz. SalesOrder model doc
   * comment'i, ayni tx icinde retry 25P02'ye carpar.
   */
  private async ensureSalesOrder(
    tx: SalesOrderTx,
    params: {
      quoteId: string;
      accountId: string;
      contactId: string | null;
      createdById: string;
    },
  ): Promise<EnsuredPostSaleCase> {
    const existing = await tx.salesOrder.findFirst({
      where: { quoteId: params.quoteId },
    });

    let salesOrderId: string;
    if (existing) {
      salesOrderId = existing.id;
      // Teklif onaydan cikarilinca (reopen) siparis CANCELLED yapilir; tekrar
      // onaylanirsa ayni siparis (quoteId @unique) yeniden acilir.
      if (existing.status === 'CANCELLED') {
        await tx.salesOrder.update({
          where: { id: existing.id },
          data: { status: 'PENDING' },
        });
      }
    } else {
      const prefix = salesOrderNumberPrefix(new Date());
      const countToday = await tx.salesOrder.count({
        where: { orderNumber: { startsWith: prefix } },
      });
      const orderNumber = `${prefix}${String(countToday + 1).padStart(3, '0')}`;

      const created = await tx.salesOrder.create({
        data: {
          quoteId: params.quoteId,
          accountId: params.accountId,
          contactId: params.contactId,
          orderNumber,
          createdById: params.createdById,
        } as never,
      });
      salesOrderId = created.id;
    }

    return this.ensurePostSaleCase(tx, {
      salesOrderId,
      quoteId: params.quoteId,
      accountId: params.accountId,
      contactId: params.contactId,
    });
  }

  /**
   * Faz 4 (bkz. docs/PLAN_STOK_MALIYET.md): Quote.status APPROVED'a ulastigi HER an
   * (update/approve - ensurePostSaleCase ile ayni iki nokta) teklif kalemlerindeki
   * urunleri secilen depodan otomatik duser. Idempotent: bu teklife ait QUOTE_SALE
   * hareketi zaten varsa (ayni teklifin iki ayri yoldan APPROVED'a "gecmeye"
   * calisilmasi - ensurePostSaleCase'deki findFirst idempotency'siyle ayni risk)
   * tekrar dusmez. Maliyeti (Product.avgCost) DEGISTIRMEZ (karar 4), yetersiz stokta
   * negatife dusmeye izin verilir (karar 6) - onay hic engellenmez.
   */
  private async ensureStockDecreaseForQuote(
    tx: StockTx,
    params: {
      quoteId: string;
      quoteNumber: string;
      warehouseId: string;
      items: { productId: string; quantity: Prisma.Decimal | number }[];
    },
  ): Promise<void> {
    // "Aktif" = henuz QUOTE_SALE_REVERSAL ile iade edilmemis satis. Teklif onaydan
    // cikarilip (reopen) tekrar onaylanirsa iade edilmis eski satislar dusumu
    // engellememeli.
    const activeSales = await this.stockItems.findActiveQuoteSalesTx(
      tx,
      params.quoteId,
    );
    if (activeSales.length > 0) {
      return;
    }
    for (const item of params.items) {
      // Miktari 0 olan satir stoktan dusmez (sifir hareketli ledger kaydi uretme).
      if (Number(item.quantity) <= 0) {
        continue;
      }
      await this.stockItems.decreaseStockTx(tx, {
        productId: item.productId,
        warehouseId: params.warehouseId,
        quantity: Number(item.quantity),
        type: 'QUOTE_SALE',
        quoteId: params.quoteId,
        note: `Teklif ${params.quoteNumber} onayi`,
      });
    }
  }

  /** Odeme yontemi, tenant'in tanimladigi listeye karsi dogrulanir - sektor
   * alaniyla ayni desen (bkz. AccountsService.assertValidSector). Tenant henuz
   * hic odeme yontemi tanimlamadiysa serbest metin kabul edilir. */
  private async assertValidPaymentMethod(
    paymentMethod: string | undefined,
  ): Promise<void> {
    if (!paymentMethod) {
      return;
    }
    const options = await this.prisma.paymentMethodOption.findMany();
    if (options.length === 0) {
      return;
    }
    if (!options.some((option) => option.label === paymentMethod)) {
      throw new AppException(
        'INVALID_PAYMENT_METHOD',
        'Belirtilen odeme yontemi tanimli degil.',
        HttpStatus.BAD_REQUEST,
      );
    }
  }

  /** Secilen IbanOption('lar)in/grup(lar)in alanlarini teklife kopyalanacak
   * sekilde doner - FK degil, QuoteItem.unitPrice ile ayni "olusturma anindaki
   * degeri koru" deseni (bkz. IbanOption doc comment'i). ibanOptionGroupIds
   * verilirse secilen HER gruptaki TUM hesaplar (kullanici talebi - bkz.
   * IbanOptionGroup doc comment'i), ibanOptionIds verilirse o tekil hesaplar da
   * eklenir - ikisi birlikte verilebilir, sonuc birlestirilip tekillestirilir.
   * Ikisi de bos/verilmezse null doner. */
  private async resolveIbanSnapshot(
    ibanOptionIds: string[] | null | undefined,
    ibanOptionGroupIds: string[] | null | undefined,
  ): Promise<{ ibanAccounts: IbanAccountSnapshot[] | null }> {
    const optionIds = ibanOptionIds ?? [];
    const groupIds = ibanOptionGroupIds ?? [];
    if (optionIds.length === 0 && groupIds.length === 0) {
      return { ibanAccounts: null };
    }

    const groupOptions =
      groupIds.length > 0
        ? await this.prisma.ibanOption.findMany({
            where: { groupId: { in: groupIds } },
            orderBy: { createdAt: 'asc' },
          })
        : [];
    const foundGroupIds = new Set(groupOptions.map((option) => option.groupId));
    const missingGroupId = groupIds.find((id) => !foundGroupIds.has(id));
    if (missingGroupId) {
      throw new AppException(
        'IBAN_GROUP_NOT_FOUND',
        'Secilen hesap grubu tanimli degil veya bos.',
        HttpStatus.BAD_REQUEST,
      );
    }

    const singleOptions =
      optionIds.length > 0
        ? await this.prisma.ibanOption.findMany({
            where: { id: { in: optionIds } },
          })
        : [];
    if (singleOptions.length !== optionIds.length) {
      throw new AppException(
        'IBAN_NOT_FOUND',
        'Secilen IBAN tanimli degil.',
        HttpStatus.BAD_REQUEST,
      );
    }

    // groupOptions sorgusu tum secili gruplarin hesaplarini createdAt'e gore
    // (gruplar arasi karisik) dondurur - teklif PDF'inde ayni gruba ait kayitlarin
    // ardisik olmasi (logo span'i icin, bkz. IbanAccountSnapshot doc comment'i)
    // gerektiginden, once secilen grup sirasina gore stabil sekilde yeniden sirala.
    const groupIdOrder = new Map(groupIds.map((id, index) => [id, index]));
    const sortedGroupOptions = [...groupOptions].sort(
      (a, b) =>
        (groupIdOrder.get(a.groupId ?? '') ?? 0) -
        (groupIdOrder.get(b.groupId ?? '') ?? 0),
    );

    const seenIds = new Set<string>();
    const combined = [...sortedGroupOptions, ...singleOptions].filter(
      (option) => {
        if (seenIds.has(option.id)) {
          return false;
        }
        seenIds.add(option.id);
        return true;
      },
    );

    const combinedGroupIds = [
      ...new Set(
        combined
          .map((option) => option.groupId)
          .filter((id): id is string => id !== null),
      ),
    ];
    const groups =
      combinedGroupIds.length > 0
        ? await this.prisma.ibanOptionGroup.findMany({
            where: { id: { in: combinedGroupIds } },
          })
        : [];
    const groupLogoByGroupId = new Map(
      groups.map((group) => [
        group.id,
        { logoKey: group.logoKey, updatedAt: group.updatedAt },
      ]),
    );

    return {
      ibanAccounts: combined.map((option) =>
        toIbanAccountSnapshot(option, this.fileUrl, groupLogoByGroupId),
      ),
    };
  }

  /** Ad-hoc: markali PDF sablonu (bkz. docs/VARSAYIMLAR.md V41). `templateId`
   * verilmezse (undefined) tenant'in varsayilan sablonu otomatik atanir (yoksa null);
   * `null` verilirse sablon acikca kaldirilir; bir id verilirse tenant'a ait olmasi
   * dogrulanir. */
  private async resolveTemplateId(
    tx: Pick<TenantPrismaClient, 'quoteTemplate'>,
    templateId: string | null | undefined,
  ): Promise<string | null> {
    if (templateId === undefined) {
      const defaultTemplate = await tx.quoteTemplate.findFirst({
        where: { isDefault: true },
      });
      return defaultTemplate?.id ?? null;
    }
    if (templateId === null) {
      return null;
    }
    const template = await tx.quoteTemplate.findFirst({
      where: { id: templateId },
    });
    if (!template) {
      throw new AppException(
        'QUOTE_TEMPLATE_NOT_FOUND',
        'Secilen teklif sablonu bulunamadi.',
        HttpStatus.BAD_REQUEST,
      );
    }
    return template.id;
  }

  /**
   * Q3/Q4/Q5/Q7: satir basina birim fiyati (Product.price ya da manuel ezme) ve
   * iskonto notunu belirler, ayrica ProductDiscountPolicy (Product.maxDiscountPct)
   * asimi olup olmadigini doner - bkz. docs/VARSAYIMLAR.md V27/V37.
   */
  private async resolveItems(
    tx: ItemResolutionTx,
    items: QuoteItemInputDto[],
  ): Promise<{ items: ResolvedQuoteItem[]; requiresApproval: boolean }> {
    const productIds = [...new Set(items.map((item) => item.productId))];
    const products = await tx.product.findMany({
      where: { id: { in: productIds } },
    });
    const productById = new Map(products.map((p) => [p.id, p]));

    const missingItem = items.find((item) => !productById.has(item.productId));
    if (missingItem) {
      throw new AppException(
        'PRODUCT_NOT_FOUND',
        'Secilen urunlerden biri bulunamadi.',
        HttpStatus.BAD_REQUEST,
      );
    }

    let requiresApproval = false;
    const resolved = items.map((item): ResolvedQuoteItem => {
      const product = productById.get(item.productId)!;
      const unitPrice = item.unitPrice ?? product.price ?? undefined;
      if (unitPrice === undefined) {
        throw new AppException(
          'PRICE_NOT_FOUND',
          `"${product.name}" urununde tanimli bir fiyat yok, lutfen birim fiyat girin.`,
          HttpStatus.BAD_REQUEST,
        );
      }
      const maxDiscountPct = product.maxDiscountPct
        ? Number(product.maxDiscountPct)
        : null;
      if (maxDiscountPct !== null && item.discountPct > maxDiscountPct) {
        requiresApproval = true;
      }
      return {
        productId: item.productId,
        quantity: item.quantity,
        unitPrice,
        currency: item.currency ?? product.currency,
        discountPct: item.discountPct,
        vatPct: item.vatPct,
        discountNote:
          item.discountPct > 0
            ? `Iskonto uygulandi: %${item.discountPct}`
            : null,
        costPriceAtSale: product.avgCost,
        brand: item.brand !== undefined ? item.brand || null : product.brand,
        unit: item.unit || product.unit,
        groupName: item.groupName || null,
      };
    });

    return { items: resolved, requiresApproval };
  }

  /** Ad-hoc revizyon takibi: kaydedilmeden ONCE `existing`in kalemlerini/kurunu
   * frontend'in mevcut quote-totals.ts hesaplayicilarina dogrudan verilebilecek
   * sekilde donduruen snapshot (bkz. Quote.revisionSnapshot doc comment'i). */
  private buildRevisionSnapshot(
    quote: QuoteWithDetails,
  ): QuoteRevisionSnapshot {
    if (quote.itemsSpreadsheet != null) {
      return {
        items: spreadsheetRevisionItems(quote),
        quoteCurrency: quote.quoteCurrency,
        exchangeRates: null,
      };
    }
    return {
      items: quote.items.map((item) => ({
        productName: item.product.name,
        quantity: Number(item.quantity),
        unitPrice: Number(item.unitPrice),
        currency: item.currency,
        discountPct: Number(item.discountPct),
        vatPct: Number(item.vatPct),
      })),
      quoteCurrency: quote.quoteCurrency,
      exchangeRates: quote.exchangeRates as {
        asOf?: string;
        rates: Record<string, number>;
      } | null,
    };
  }

  /** /teklifler/:id "Durum" sekmesi icin append-only gecmis satiri (bkz.
   * QuoteStatusHistory doc comment'i) - her gercek durum degisiminde cagrilir. */
  private async recordStatusHistory(
    tx: StatusHistoryTx,
    params: {
      quoteId: string;
      status: Quote['status'];
      createdById: string;
      reason?: string | null;
      note?: string | null;
    },
  ): Promise<void> {
    await tx.quoteStatusHistory.create({
      data: {
        quoteId: params.quoteId,
        status: params.status,
        reason: params.reason ?? null,
        note: params.note ?? null,
        createdById: params.createdById,
      } as never,
    });
  }

  /** /teklifler/:id "Durum" sekmesi: bu teklife ait tum durum gecmisi, en eskiden en
   * yeniye sirali, kullanici adlari coz ulmus halde. Ozellik eklenmeden once
   * olusturulmus tekliflerin gecmisi yoktur - bu durumda frontend Quote.createdAt'ten
   * tek bir "Olusturuldu" satiri sentezler, bu metod bos dizi doner. */
  async getStatusHistory(id: string): Promise<QuoteStatusHistoryEntry[]> {
    await this.getById(id);
    const rows = await this.prisma.quoteStatusHistory.findMany({
      where: { quoteId: id },
      orderBy: { createdAt: 'asc' },
    });
    const userIds = [...new Set(rows.map((row) => row.createdById))];
    const users = await this.prisma.user.findMany({
      where: { id: { in: userIds } },
      select: { id: true, name: true },
    });
    const nameById = new Map(users.map((user) => [user.id, user.name]));
    return rows.map((row) => ({
      id: row.id,
      status: row.status,
      reason: row.reason,
      note: row.note,
      createdAt: row.createdAt,
      createdByName: nameById.get(row.createdById) ?? null,
    }));
  }

  /** /teklifler?tab=reports "Reddedilme Sebepleri" pasta grafigi: tenant'ta REJECTED
   * durumundaki her teklif, en son REJECTED durum gecmisi satirinin secilen sebebine
   * (bkz. QuoteStatusHistory.reason, reject()/update() akislarinda artik zorunlu secim)
   * gruplanir. Sebebi olmayan (bu alan eklenmeden once reddedilmis) tekliflerin sayisi
   * `reason: null` ile tek bir grupta doner, frontend bunu "Belirtilmemiş" olarak gosterir. */
  async getRejectionReasonsSummary(
    from?: Date,
    to?: Date,
    createdById?: string,
  ): Promise<{ reason: string | null; count: number }[]> {
    const rejectedQuotes = await this.prisma.quote.findMany({
      where: {
        status: 'REJECTED',
        ...(createdById ? { createdById } : {}),
        ...(from || to
          ? {
              quoteDate: {
                ...(from ? { gte: from } : {}),
                ...(to ? { lte: to } : {}),
              },
            }
          : {}),
      },
      select: { id: true },
    });
    if (rejectedQuotes.length === 0) {
      return [];
    }
    const quoteIds = rejectedQuotes.map((quote) => quote.id);
    const historyRows = await this.prisma.quoteStatusHistory.findMany({
      where: { quoteId: { in: quoteIds }, status: 'REJECTED' },
      orderBy: { createdAt: 'asc' },
    });
    const latestReasonByQuoteId = new Map<string, string | null>();
    for (const row of historyRows) {
      latestReasonByQuoteId.set(row.quoteId, row.reason);
    }
    const countByReason = new Map<string | null, number>();
    for (const quoteId of quoteIds) {
      const reason = latestReasonByQuoteId.get(quoteId) ?? null;
      countByReason.set(reason, (countByReason.get(reason) ?? 0) + 1);
    }
    return [...countByReason.entries()]
      .map(([reason, count]) => ({ reason, count }))
      .sort((a, b) => b.count - a.count);
  }

  /** /teklifler?tab=reports "Durum Bazlı Toplam Değer" pasta grafigi: aralikdaki her
   * teklifin genel toplami (MANUAL_TOTAL modunda manualSubtotal+manualVatAmount,
   * ITEMIZED modunda satir bazli hesap - bkz. bi-frontend lib/quote-totals.ts
   * groupQuoteItemTotals ile ayni formul, backend'de bagimsiz bir kopyasi, CLAUDE.md
   * SS3'teki "tip repolar arasi kasitli tekrarlanir" ilkesiyle tutarli) kendi para
   * biriminde hesaplanir, sonra TEK bir `displayCurrency`'ye FxService (guncel ECB
   * kuru) ile cevrilip durum bazinda toplanir. Kullanicinin teklife elle girdigi
   * Quote.exchangeRates kasitli olarak KULLANILMAZ - bu bir rapor/istatistik, guncel
   * piyasa kuru ile tutarli olmasi, her teklifin kendi (bazen eski/manuel) kuruna
   * bagimli olmamasi tercih edildi. */
  async getValueByStatus(
    displayCurrency: string,
    from?: Date,
    to?: Date,
    createdById?: string,
  ): Promise<{
    displayCurrency: string;
    asOf: string;
    totals: { status: QuoteStatus; amount: number }[];
    missingRateCurrencies: string[];
  }> {
    const quotes = await this.prisma.quote.findMany({
      where: {
        ...(createdById ? { createdById } : {}),
        ...(from || to
          ? {
              quoteDate: {
                ...(from ? { gte: from } : {}),
                ...(to ? { lte: to } : {}),
              },
            }
          : {}),
      },
      select: {
        status: true,
        itemsEntryMode: true,
        manualSubtotal: true,
        manualVatAmount: true,
        manualCurrency: true,
        items: {
          select: {
            quantity: true,
            unitPrice: true,
            discountPct: true,
            vatPct: true,
            currency: true,
          },
        },
      },
    });

    // status -> currency -> ham tutar (henuz displayCurrency'ye cevrilmemis)
    const amountsByStatusAndCurrency = new Map<
      QuoteStatus,
      Map<string, number>
    >();
    const addAmount = (
      status: QuoteStatus,
      currency: string,
      amount: number,
    ) => {
      const byCurrency =
        amountsByStatusAndCurrency.get(status) ?? new Map<string, number>();
      byCurrency.set(currency, (byCurrency.get(currency) ?? 0) + amount);
      amountsByStatusAndCurrency.set(status, byCurrency);
    };

    for (const quote of quotes) {
      if (quote.itemsEntryMode === 'MANUAL_TOTAL') {
        const amount =
          Number(quote.manualSubtotal ?? 0) +
          Number(quote.manualVatAmount ?? 0);
        addAmount(quote.status, quote.manualCurrency || 'TRY', amount);
        continue;
      }
      for (const item of quote.items) {
        const quantity = Number(item.quantity);
        const unitPrice = Number(item.unitPrice);
        const discountPct = Number(item.discountPct);
        const vatPct = Number(item.vatPct);
        const lineSubtotal = quantity * unitPrice * (1 - discountPct / 100);
        const lineTotal = lineSubtotal * (1 + vatPct / 100);
        addAmount(quote.status, item.currency || 'TRY', lineTotal);
      }
    }

    const distinctCurrencies = [
      ...new Set(
        [...amountsByStatusAndCurrency.values()].flatMap((byCurrency) => [
          ...byCurrency.keys(),
        ]),
      ),
    ].filter((currency) => currency !== displayCurrency);
    const fxResult = await this.fx.getRatesToBase(
      displayCurrency,
      distinctCurrencies,
    );

    const missingRateCurrencies = new Set<string>();
    const totals: { status: QuoteStatus; amount: number }[] = [];
    for (const [status, byCurrency] of amountsByStatusAndCurrency) {
      let total = 0;
      for (const [currency, amount] of byCurrency) {
        if (currency === displayCurrency) {
          total += amount;
          continue;
        }
        const rate = fxResult.rates[currency];
        if (rate === undefined) {
          missingRateCurrencies.add(currency);
          continue;
        }
        total += amount * rate;
      }
      if (total > 0) totals.push({ status, amount: total });
    }

    return {
      displayCurrency,
      asOf: fxResult.asOf,
      totals: totals.sort((a, b) => b.amount - a.amount),
      missingRateCurrencies: [...missingRateCurrencies],
    };
  }

  /** /teklifler?tab=reports "Reddedilme Notları" collapsible tablosu: her reddedilen
   * teklifin numarasi/firmasi + en son REJECTED durum gecmisi satirinin sebebi/notu.
   * getRejectionReasonsSummary() ile ayni veriyi okur, ama gruplamak yerine satir
   * bazinda (en yeni reddedilen ustte) dondurur. */
  async getRejectedQuotesWithReasons(
    from?: Date,
    to?: Date,
  ): Promise<
    {
      id: string;
      quoteNumber: string;
      accountName: string;
      rejectedAt: Date | null;
      reason: string | null;
      note: string | null;
    }[]
  > {
    const rejectedQuotes = await this.prisma.quote.findMany({
      where: {
        status: 'REJECTED',
        ...(from || to
          ? {
              quoteDate: {
                ...(from ? { gte: from } : {}),
                ...(to ? { lte: to } : {}),
              },
            }
          : {}),
      },
      select: {
        id: true,
        quoteNumber: true,
        account: { select: { name: true } },
      },
    });
    if (rejectedQuotes.length === 0) {
      return [];
    }
    const quoteIds = rejectedQuotes.map((quote) => quote.id);
    const historyRows = await this.prisma.quoteStatusHistory.findMany({
      where: { quoteId: { in: quoteIds }, status: 'REJECTED' },
      orderBy: { createdAt: 'asc' },
    });
    const latestByQuoteId = new Map<
      string,
      { reason: string | null; note: string | null; createdAt: Date }
    >();
    for (const row of historyRows) {
      latestByQuoteId.set(row.quoteId, {
        reason: row.reason,
        note: row.note,
        createdAt: row.createdAt,
      });
    }
    return rejectedQuotes
      .map((quote) => {
        const latest = latestByQuoteId.get(quote.id);
        return {
          id: quote.id,
          quoteNumber: quote.quoteNumber,
          accountName: quote.account.name,
          rejectedAt: latest?.createdAt ?? null,
          reason: latest?.reason ?? null,
          note: latest?.note ?? null,
        };
      })
      .sort((a, b) => {
        const aTime = a.rejectedAt ? a.rejectedAt.getTime() : 0;
        const bTime = b.rejectedAt ? b.rejectedAt.getTime() : 0;
        return bTime - aTime;
      });
  }

  /** /teklifler/:id "Stok Kontrolu" sekmesi: teklifteki her urun icin tenant'in tum
   * depolarindaki mevcut miktar. MANUAL_TOTAL modundaki tekliflerde (bkz. itemsEntryMode)
   * items bos oldugundan dolu bir sonuc donmez - bu beklenen bir durum, hata degil. */
  async getStockCheck(id: string): Promise<QuoteStockCheckResult> {
    const quote = await this.getById(id);
    const warehouses = await this.prisma.warehouse.findMany({
      orderBy: { name: 'asc' },
    });
    const productIds = [...new Set(quote.items.map((item) => item.productId))];
    const stockByProduct =
      await this.stockItems.getStockByProductIds(productIds);
    const items: QuoteStockCheckRow[] = quote.items.map((item) => {
      const breakdown = stockByProduct.get(item.productId) ?? [];
      const stockByWarehouseId: Record<string, number> = {};
      for (const entry of breakdown) {
        stockByWarehouseId[entry.warehouseId] = entry.quantity.toNumber();
      }
      const totalStock = breakdown.reduce(
        (sum, entry) => sum + entry.quantity.toNumber(),
        0,
      );
      return {
        productId: item.productId,
        productName: item.product.name,
        productSku: item.product.sku,
        unit: item.product.unit,
        quoteQuantity: item.quantity.toNumber(),
        stockByWarehouseId,
        totalStock,
      };
    });
    return {
      warehouses: warehouses.map((w) => ({ id: w.id, name: w.name })),
      items,
    };
  }

  /** /teklifler/yeni'deki firma bazli uyari icin ("Bu firma daha once N kere
   * revize istedi") - bir firmanin tum tekliflerindeki revisionCount toplami. */
  async getRevisionSummaryForAccount(
    accountId: string,
  ): Promise<{ count: number }> {
    const result = await this.prisma.quote.aggregate({
      where: { accountId },
      _sum: { revisionCount: true },
    });
    return { count: result._sum.revisionCount ?? 0 };
  }

  /** createdById iliskisel bir FK degil (bkz. schema); isim gostermek icin
   * User tablosundan toplu cozumleniyor (interactions.service.ts'teki ayni desen). */
  private async attachCreatedByNames(
    rows: QuoteRow[],
  ): Promise<QuoteWithDetails[]> {
    const ids = [...new Set(rows.map((row) => row.createdById))];
    const users = await this.prisma.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true },
    });
    const nameById = new Map(users.map((user) => [user.id, user.name]));
    return rows.map((row) => ({
      ...row,
      createdByName: nameById.get(row.createdById) ?? null,
    }));
  }

  async list(query: QuoteQueryDto): Promise<PagedResult<QuoteWithDetails>> {
    const cached = await this.quotesCache.get(query);
    if (cached) {
      return cached;
    }

    const { page, pageSize, accountId, status, createdById, q, from, to } =
      query;
    const { field, direction } = parseSort(query.sort, SORTABLE_FIELDS, {
      field: 'createdAt',
      direction: 'desc',
    });

    // Postgres'in bu projede LC_CTYPE=C olmasi yuzunden `contains`/`mode: 'insensitive'`
    // Turkce aksanli karakterlerde (Ü, Ö, Ş, Ç, İ/ı) yanlis sonuc veriyor - bkz.
    // core/db/turkish-search.ts. createdById iliskisel bir FK degil, bu yuzden
    // "olusturan" adina gore arama icin users'a createdById uzerinden JOIN yapiliyor.
    const matchingIds = q
      ? await findIdsBySql(
          this.prisma,
          Prisma.sql`
            SELECT qt."id" FROM "crm_quotes" qt
            LEFT JOIN "crm_accounts" a ON a."id" = qt."accountId"
            LEFT JOIN "users" u ON u."id" = qt."createdById"
            WHERE qt."tenantId" = ${TenantContext.getOrThrow().tenantId}
              AND qt."deletedAt" IS NULL
              AND (
                ${turkishContains(qualifiedColumn('qt', 'title'), q)}
                OR ${turkishContains(qualifiedColumn('qt', 'quoteNumber'), q)}
                OR ${turkishContains(qualifiedColumn('a', 'name'), q)}
                OR ${turkishContains(qualifiedColumn('u', 'name'), q)}
              )
          `,
        )
      : null;

    const where = {
      ...(matchingIds ? { id: { in: matchingIds } } : {}),
      ...(accountId ? { accountId } : {}),
      ...(status ? { status } : {}),
      ...(createdById ? { createdById } : {}),
      ...(from || to
        ? {
            quoteDate: {
              ...(from ? { gte: from } : {}),
              ...(to ? { lte: to } : {}),
            },
          }
        : {}),
    };

    if (COMPUTED_SORT_FIELDS.has(field)) {
      const all = await this.prisma.quote.findMany({
        where,
        include: QUOTE_INCLUDE,
        omit: LIST_OMIT,
      });
      all.sort((a, b) => {
        const diff =
          computeQuoteGrandTotalForSort(a) - computeQuoteGrandTotalForSort(b);
        return direction === 'asc' ? diff : -diff;
      });
      const total = all.length;
      const pageRows = all.slice(
        (page - 1) * pageSize,
        (page - 1) * pageSize + pageSize,
      );
      const result = {
        data: await this.attachCreatedByNames(withoutSpreadsheet(pageRows)),
        meta: {
          page,
          pageSize,
          total,
          totalPages: Math.ceil(total / pageSize),
        },
      };
      await this.quotesCache.set(query, result);
      return result;
    }

    const [data, total] = await Promise.all([
      this.prisma.quote.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        orderBy: { [field]: direction },
        include: QUOTE_INCLUDE,
        omit: LIST_OMIT,
      }),
      this.prisma.quote.count({ where }),
    ]);

    const result = {
      data: await this.attachCreatedByNames(withoutSpreadsheet(data)),
      meta: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) },
    };
    await this.quotesCache.set(query, result);
    return result;
  }

  /** ibanAccounts.groupLogoUrl'i KAYDEDILMIS halinden degil, guncel
   * IbanOptionGroup.logoKey'den her okumada taze uretir - logo snapshot'lanirsa
   * (grup sonradan logo degistirir/silerse) eski tekliflerde kirik/bayat gorsel
   * kalirdi (kullanici talebi - bkz. docs/VARSAYIMLAR.md). groupId (hangi gruba
   * ait oldugu) yine de snapshot'ta kalir, sadece gorsel URL'i canli cozulur. */
  private async refreshIbanLogoUrls(
    ibanAccounts: unknown,
  ): Promise<IbanAccountSnapshot[] | null> {
    const accounts = ibanAccounts as IbanAccountSnapshot[] | null;
    if (!accounts || accounts.length === 0) {
      return accounts;
    }
    const groupIds = [
      ...new Set(
        accounts
          .map((account) => account.groupId)
          .filter((id): id is string => id !== null),
      ),
    ];
    if (groupIds.length === 0) {
      return accounts;
    }
    const groups = await this.prisma.ibanOptionGroup.findMany({
      where: { id: { in: groupIds } },
    });
    const groupById = new Map(groups.map((group) => [group.id, group]));
    return accounts.map((account) => {
      if (!account.groupId) {
        return account;
      }
      const group = groupById.get(account.groupId);
      return {
        ...account,
        groupLogoUrl: group
          ? this.fileUrl.build(group.logoKey, group.updatedAt)
          : null,
      };
    });
  }

  async getById(id: string): Promise<QuoteWithDetails> {
    const quote = await this.prisma.quote.findFirst({
      where: { id },
      include: QUOTE_INCLUDE,
    });
    if (!quote) {
      throw new AppException(
        'NOT_FOUND',
        'Teklif bulunamadi.',
        HttpStatus.NOT_FOUND,
      );
    }
    const [withName] = await this.attachCreatedByNames([quote]);
    return {
      ...withName,
      ibanAccounts: (await this.refreshIbanLogoUrls(
        withName.ibanAccounts,
      )) as QuoteWithDetails['ibanAccounts'],
    };
  }

  /** Ad-hoc: markali PDF yazdirma sayfasinin (quote-template-print-page.tsx) tek
   * seferde ihtiyac duydugu tum veri - sablonun gorsel URL'leri dahil (bkz.
   * docs/VARSAYIMLAR.md V41). Banka hesabi/kosul metni sablon duzeyinde
   * TUTULMAZ - bunlar zaten teklifin kendi alanlaridir (Quote.ibanAccounts,
   * Quote.salesTerms, Quote.deliveryTerms), QUOTE_INCLUDE ile gelen
   * `quote.template` uzerinde ek sorguya gerek yok. templateId yoksa
   * `template: null` doner. */
  /** Standart (sablonsuz) teklif PDF'inin renk temasi - hem yazdirma sayfasi
   * (getPrintData) hem backend'in Playwright header/footer'i (ExportsService)
   * buradan okur. Kayit yoksa/bozuksa eski sabit renkler doner. */
  async getStandardPdfTheme(): Promise<StandardQuotePdfTheme> {
    const row = await this.prisma.tenantSetting.findFirst({
      where: { key: STANDARD_QUOTE_PDF_THEME_KEY },
    });
    return resolveStandardQuotePdfTheme(row?.value);
  }

  async getPrintData(id: string): Promise<QuotePrintData> {
    const quote = await this.getById(id);
    const { tenantId } = TenantContext.getOrThrow();
    const [tenant, sender, standardTheme] = await Promise.all([
      this.prisma.tenant.findUniqueOrThrow({
        where: { id: tenantId },
        select: { name: true, address: true, phone: true, email: true },
      }),
      this.prisma.user.findFirst({
        where: { id: quote.senderId ?? quote.createdById },
        select: { name: true, title: true, phone: true, email: true },
      }),
      this.getStandardPdfTheme(),
    ]);
    const company: QuotePrintCompanyData = {
      name: tenant.name,
      address: tenant.address,
      phone: tenant.phone,
      email: tenant.email,
    };
    const template = quote.template;
    if (!template) {
      return { ...quote, template: null, company, sender, standardTheme };
    }
    return {
      ...quote,
      company,
      sender,
      standardTheme,
      template: {
        id: template.id,
        name: template.name,
        logoUrl: this.fileUrl.build(template.logoKey, template.updatedAt),
        coverImageUrl: this.fileUrl.build(
          template.coverImageKey,
          template.updatedAt,
        ),
        closingImageUrl: this.fileUrl.build(
          template.closingImageKey,
          template.updatedAt,
        ),
        companyDisplayName: template.companyDisplayName,
        companyTagline: template.companyTagline,
      },
    };
  }

  /**
   * /teklifler/yeni ve /teklifler/duzenle/:id'deki "Gonderen" secicisi icin
   * secilebilir kullanici listesi - ProjectsService.listAssignableUsers ile
   * ayni filtre (aktif, platform admin olmayan kullanicilar), ama PDF'te
   * gosterilecek unvan/telefon/eposta de dahil.
   */
  async listAssignableUsers(): Promise<
    {
      id: string;
      name: string;
      title: string | null;
      phone: string | null;
      email: string;
    }[]
  > {
    return this.prisma.user.findMany({
      where: { isActive: true, isPlatformAdmin: false },
      select: { id: true, name: true, title: true, phone: true, email: true },
      orderBy: { name: 'asc' },
    });
  }

  /**
   * Gunluk sira sayacinin taban sorgusu. `tx.quote.count()` yerine ham SQL
   * kullaniyor: tenant-scoped extension SOFT_DELETE_MODELS icin okuma
   * sorgularina otomatik `deletedAt: null` ekliyor, ama `quoteNumber` unique
   * kisiti (`@@unique([tenantId, quoteNumber])`) soft-delete'li satirlari da
   * kapsiyor. Silinmis bir teklif ayni gun-ici numarayi hala isgal ediyorken
   * sayac onu gormezden gelip ayni numarayi tekrar uretirse `P2002` olusur -
   * bu yuzden burada silinmisler dahil TUM satirlar sayilmali (bkz. sohbet
   * gecmisi: kullanici tum teklifleri sildikten sonra bu hatayla karsilasti).
   */
  private async countQuoteNumbersForPrefix(
    tx: Pick<TenantPrismaClient, '$queryRaw'>,
    prefix: string,
  ): Promise<number> {
    const { tenantId } = TenantContext.getOrThrow();
    const rows = await tx.$queryRaw<{ count: bigint }[]>`
      SELECT COUNT(*) as count
      FROM crm_quotes
      WHERE "tenantId" = ${tenantId}
        AND "quoteNumber" LIKE ${prefix + '%'}
    `;
    return Number(rows[0]?.count ?? 0);
  }

  async create(
    createdById: string,
    dto: CreateQuoteDto,
  ): Promise<QuoteWithDetails> {
    await this.assertValidPaymentMethod(dto.paymentMethod);
    const ibanSnapshot = await this.resolveIbanSnapshot(
      dto.ibanOptionIds,
      dto.ibanOptionGroupIds,
    );
    const sender = await this.prisma.user.findFirst({
      where: { id: dto.senderId },
    });
    if (!sender) {
      throw new AppException(
        'SENDER_NOT_FOUND',
        'Secilen gonderen bulunamadi.',
        HttpStatus.BAD_REQUEST,
      );
    }

    /**
     * `P2002` (quoteNumber cakismasi) gercek bir Postgres hatasidir; ayni
     * transaction icinde tekrar denemek `25P02 current transaction is
     * aborted` ile sonuclanir (Postgres, SAVEPOINT olmadan hatali bir
     * statement'tan sonraki komutlari transaction rollback edilene kadar
     * reddeder). Bu yuzden her deneme kendi TAZE transaction'inda yapilir.
     */
    let quoteId: string | undefined;
    for (let attempt = 0; attempt < QUOTE_NUMBER_CREATE_RETRIES; attempt += 1) {
      try {
        quoteId = await this.prisma.$transaction(async (tx) => {
          const account = await tx.account.findFirst({
            where: { id: dto.accountId },
          });
          if (!account) {
            throw new AppException(
              'ACCOUNT_NOT_FOUND',
              'Secilen firma bulunamadi.',
              HttpStatus.BAD_REQUEST,
            );
          }

          if (dto.contactId) {
            const contact = await tx.contact.findFirst({
              where: { id: dto.contactId },
            });
            if (!contact || contact.accountId !== dto.accountId) {
              throw new AppException(
                'CONTACT_ACCOUNT_MISMATCH',
                'Secilen kisi bu firmaya ait degil.',
                HttpStatus.BAD_REQUEST,
              );
            }
          }

          await assertExcelTemplateUsable(tx, dto.spreadsheetInput);
          const items = dto.spreadsheetInput
            ? []
            : (await this.resolveItems(tx, dto.items)).items;
          this.assertExchangeRatesCoverItems(
            dto.quoteCurrency,
            items,
            dto.exchangeRates,
          );
          const templateId = await this.resolveTemplateId(tx, dto.templateId);

          const prefix = quoteNumberPrefix(new Date());
          const countToday = await this.countQuoteNumbersForPrefix(tx, prefix);
          const quoteNumber = `${prefix}${String(countToday + 1).padStart(3, '0')}`;

          const created = await tx.quote.create({
            data: {
              accountId: dto.accountId,
              contactId: dto.contactId ?? null,
              quoteNumber,
              quoteDate: dto.quoteDate,
              leadTime: dto.leadTime ?? null,
              validityPeriod: dto.validityPeriod ?? null,
              paymentMethod: dto.paymentMethod ?? null,
              title: dto.title ?? null,
              paymentTerms: dto.paymentTerms ?? null,
              salesTerms: dto.salesTerms ?? null,
              deliveryTerms: dto.deliveryTerms ?? null,
              generalTerms: dto.generalTerms ?? null,
              ...ibanSnapshot,
              templateId,
              status: 'DRAFT',
              senderId: dto.senderId,
              groupItemsByProduct: dto.groupItemsByProduct ?? false,
              groupPricingEnabled:
                (dto.groupItemsByProduct ?? false) &&
                (dto.groupPricingEnabled ?? false),
              groupPrices:
                (dto.groupItemsByProduct ?? false) &&
                (dto.groupPricingEnabled ?? false) &&
                dto.groupPrices
                  ? dto.groupPrices
                  : Prisma.JsonNull,
              groupVatRates:
                (dto.groupItemsByProduct ?? false) &&
                (dto.groupPricingEnabled ?? false) &&
                dto.groupVatRates
                  ? dto.groupVatRates
                  : Prisma.JsonNull,
              createdById,
              quoteCurrency: dto.quoteCurrency,
              exchangeRates: dto.exchangeRates ?? undefined,
              ...(dto.spreadsheetInput
                ? spreadsheetQuoteData(dto.spreadsheetInput)
                : {}),
              items: { create: items },
            } as never,
          });

          if (dto.opportunity) {
            await tx.opportunity.create({
              data: {
                accountId: dto.accountId,
                quoteId: created.id,
                name: dto.opportunity.name,
                stage: dto.opportunity.stage,
                estimatedValue: dto.opportunity.estimatedValue,
                createdById,
              } as never,
            });
          }

          await this.recordStatusHistory(tx, {
            quoteId: created.id,
            status: 'DRAFT',
            createdById,
          });

          return created.id;
        });
        break;
      } catch (error) {
        const isDuplicateNumber =
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002';
        if (!isDuplicateNumber) {
          throw error;
        }
      }
    }
    if (!quoteId) {
      throw new AppException(
        'QUOTE_NUMBER_CONFLICT',
        'Teklif numarasi olusturulamadi, lutfen tekrar deneyin.',
        HttpStatus.CONFLICT,
      );
    }

    await this.audit.log({
      action: 'CREATE',
      entity: 'Quote',
      entityId: quoteId,
    });
    await this.quotesCache.invalidate();
    if (dto.opportunity) {
      await this.opportunitiesCache.invalidate();
    }
    return this.getById(quoteId);
  }

  /**
   * Bir teklif REVIZE durumuna cekildiginde (durum dropdown'u /teklifler'de veya
   * /teklifler/:id detayinda) tenant'taki TUM aktif kullanicilara bildirim gider -
   * CheckContactInactivityProcessor.notify ile ayni "tenant genelinde yayin"
   * deseni (bkz. NotificationType.QUOTE_REVISION_REQUESTED doc comment'i).
   */
  private async notifyQuoteRevision(
    quote: QuoteWithDetails,
    actingUserId: string,
  ): Promise<void> {
    const { tenantId } = TenantContext.getOrThrow();
    const [actingUser, recipients] = await Promise.all([
      this.prisma.user.findFirst({ where: { id: actingUserId } }),
      this.prisma.user.findMany({
        where: { isActive: true },
        select: { id: true },
      }),
    ]);
    const actorName = actingUser?.name ?? 'Bir kullanici';
    const title = `${actorName}, "${quote.quoteNumber}" numarali teklifi (${quote.account.name}) revize moduna aldi.`;

    await Promise.all(
      recipients.map((recipient) =>
        this.notifications.create(tenantId, {
          recipientUserId: recipient.id,
          type: 'QUOTE_REVISION_REQUESTED',
          title,
          relatedEntityType: 'Quote',
          relatedEntityId: quote.id,
          createdById: actingUserId,
        }),
      ),
    );
  }

  /**
   * `dto.status` verilirse /teklifler listesindeki durum dropdown'undan gelen
   * dogrudan durum degisikligi uygulanir (APPROVED'a gecis S1/ensurePostSaleCase'i
   * tetikler, dedicated approve() ucuyla ayni davranis).
   */
  async update(
    id: string,
    dto: UpdateQuoteDto,
    actingUserId: string,
  ): Promise<QuoteWithDetails> {
    const existing = await this.getById(id);
    if (existing.status === 'APPROVED' || existing.status === 'REJECTED') {
      throw new AppException(
        'QUOTE_NOT_EDITABLE',
        'Onaylanmis veya reddedilmis teklifler duzenlenemez.',
        HttpStatus.CONFLICT,
      );
    }
    /**
     * Ad-hoc revizyon takibi: teklif REVIZE durumundayken kalemler kaydedilirse
     * (fiyat revizyonu) revizyon notu zorunludur - eski kalemler/kur, kaydetmeden
     * ONCE `existing`ten (henuz degismemis haliyle) snapshot'lanir.
     */
    assertSpreadsheetUpdateAllowed(existing, dto);
    this.assertDraftContentRules(existing, dto);
    await assertExcelTemplateUsable(this.prisma, dto.spreadsheetInput);
    const isRevisionSave =
      existing.status === 'REVIZE' &&
      (dto.items !== undefined || dto.spreadsheetInput !== undefined);
    /** Teklif bu update ile ilk kez REVIZE durumuna cekiliyorsa (durum
     * dropdown'undan, isRevisionSave'den ayri - o zaten REVIZE'deyken kalem
     * kaydini konu alir), tum aktif kullanicilara bildirim gider. */
    const enteredRevision =
      dto.status === 'REVIZE' && existing.status !== 'REVIZE';
    if (isRevisionSave && !dto.revisionNote) {
      throw new AppException(
        'REVISION_NOTE_REQUIRED',
        'Revize notu zorunludur.',
        HttpStatus.BAD_REQUEST,
      );
    }
    await this.assertValidPaymentMethod(dto.paymentMethod ?? undefined);
    if (dto.senderId !== undefined) {
      const sender = await this.prisma.user.findFirst({
        where: { id: dto.senderId },
      });
      if (!sender) {
        throw new AppException(
          'SENDER_NOT_FOUND',
          'Secilen gonderen bulunamadi.',
          HttpStatus.BAD_REQUEST,
        );
      }
    }
    const ibanSelectionProvided =
      dto.ibanOptionIds !== undefined || dto.ibanOptionGroupIds !== undefined;
    const ibanSnapshot = ibanSelectionProvided
      ? await this.resolveIbanSnapshot(
          dto.ibanOptionIds,
          dto.ibanOptionGroupIds,
        )
      : null;

    const contactIdProvided = dto.contactId !== undefined;
    const contactUpdateData = {
      ...(contactIdProvided ? { contactId: dto.contactId ?? null } : {}),
      ...(dto.quoteDate !== undefined ? { quoteDate: dto.quoteDate } : {}),
      ...(dto.leadTime !== undefined ? { leadTime: dto.leadTime ?? null } : {}),
      ...(dto.validityPeriod !== undefined
        ? { validityPeriod: dto.validityPeriod ?? null }
        : {}),
      ...(dto.paymentMethod !== undefined
        ? { paymentMethod: dto.paymentMethod ?? null }
        : {}),
      ...(dto.title !== undefined ? { title: dto.title ?? null } : {}),
      ...(dto.paymentTerms !== undefined
        ? { paymentTerms: dto.paymentTerms ?? null }
        : {}),
      ...(dto.salesTerms !== undefined
        ? { salesTerms: dto.salesTerms ?? null }
        : {}),
      ...(dto.deliveryTerms !== undefined
        ? { deliveryTerms: dto.deliveryTerms ?? null }
        : {}),
      ...(dto.generalTerms !== undefined
        ? { generalTerms: dto.generalTerms ?? null }
        : {}),
      ...(ibanSnapshot ?? {}),
      ...(dto.quoteCurrency !== undefined
        ? { quoteCurrency: dto.quoteCurrency }
        : {}),
      ...(dto.exchangeRates !== undefined
        ? { exchangeRates: dto.exchangeRates }
        : {}),
      ...(dto.senderId !== undefined ? { senderId: dto.senderId } : {}),
      ...(dto.groupItemsByProduct !== undefined && !existing.itemsSpreadsheet
        ? { groupItemsByProduct: dto.groupItemsByProduct }
        : {}),
      ...(dto.groupPricingEnabled !== undefined
        ? { groupPricingEnabled: dto.groupPricingEnabled }
        : {}),
      ...(dto.groupPrices !== undefined
        ? { groupPrices: dto.groupPrices ?? Prisma.JsonNull }
        : {}),
      ...(dto.groupVatRates !== undefined
        ? { groupVatRates: dto.groupVatRates ?? Prisma.JsonNull }
        : {}),
      ...(dto.spreadsheetInput
        ? spreadsheetQuoteData(dto.spreadsheetInput)
        : {}),
      ...(isRevisionSave
        ? {
            revisionNote: dto.revisionNote,
            revisionSnapshot: this.buildRevisionSnapshot(
              existing,
            ) as unknown as Prisma.InputJsonValue,
            revisionCount: existing.revisionCount + 1,
            lastRevisedAt: new Date(),
          }
        : {}),
    };
    const templateIdProvided = dto.templateId !== undefined;
    const hasFieldUpdates =
      Object.keys(contactUpdateData).length > 0 || templateIdProvided;

    const postSaleCase = await this.prisma.$transaction(async (tx) => {
      if (contactIdProvided && dto.contactId) {
        const contact = await tx.contact.findFirst({
          where: { id: dto.contactId },
        });
        if (!contact || contact.accountId !== existing.accountId) {
          throw new AppException(
            'CONTACT_ACCOUNT_MISMATCH',
            'Secilen kisi bu firmaya ait degil.',
            HttpStatus.BAD_REQUEST,
          );
        }
      }

      if (templateIdProvided) {
        const templateId = await this.resolveTemplateId(tx, dto.templateId);
        (contactUpdateData as Record<string, unknown>).templateId = templateId;
      }

      const finalQuoteCurrency = dto.quoteCurrency ?? existing.quoteCurrency;
      if (dto.items) {
        const { items } = await this.resolveItems(tx, dto.items);
        this.assertExchangeRatesCoverItems(
          finalQuoteCurrency,
          items,
          dto.exchangeRates,
        );
        await tx.quoteItem.deleteMany({ where: { quoteId: id } });
        await tx.quoteItem.createMany({
          data: items.map((item) => ({ ...item, quoteId: id })),
        });
      } else if (dto.quoteCurrency !== undefined) {
        this.assertExchangeRatesCoverItems(
          finalQuoteCurrency,
          existing.items,
          dto.exchangeRates ??
            (existing.exchangeRates as unknown as QuoteExchangeRatesDto | null) ??
            undefined,
        );
      }

      const nextStatus = dto.status ?? existing.status;
      if (nextStatus === existing.status) {
        if (hasFieldUpdates) {
          await tx.quote.update({
            where: { id },
            data: contactUpdateData as never,
          });
        }
        if (isRevisionSave) {
          // Durum zaten REVIZE'de kaliyor (dto.status gonderilmedi), ama bu kayit
          // asil revizyon notunu tasiyor - "Durum" sekmesinde gorunmesi icin ayrica
          // bir status history satiri acilmali, aksi halde not sadece
          // Quote.revisionNote'ta kalip "Durum" sekmesine hic yazilmaz.
          await this.recordStatusHistory(tx, {
            quoteId: id,
            status: 'REVIZE',
            createdById: actingUserId,
            note: dto.revisionNote ?? null,
          });
        }
        return null;
      }

      if (nextStatus === 'APPROVED') {
        const approvedAt = new Date();
        await tx.quote.update({
          where: { id },
          data: {
            status: 'APPROVED',
            approvedAt,
            approvedById: actingUserId,
            ...contactUpdateData,
          } as never,
        });
        // dto.warehouseId burada kesinlikle dolu: UpdateQuoteSchema.refine
        // status==='APPROVED' oldugunda bunu zorunlu kilar.
        await this.ensureStockDecreaseForQuote(tx, {
          quoteId: id,
          quoteNumber: existing.quoteNumber,
          warehouseId: dto.warehouseId as string,
          items: existing.items.map((item) => ({
            productId: item.productId,
            quantity: item.quantity,
          })),
        });
        await this.recordStatusHistory(tx, {
          quoteId: id,
          status: 'APPROVED',
          createdById: actingUserId,
        });
        const resolvedContactId = contactIdProvided
          ? (dto.contactId ?? null)
          : existing.contactId;
        return this.ensureSalesOrder(tx, {
          quoteId: id,
          accountId: existing.accountId,
          contactId: resolvedContactId,
          createdById: actingUserId,
        });
      }

      if (nextStatus === 'REJECTED') {
        await tx.quote.update({
          where: { id },
          data: {
            status: 'REJECTED',
            approvedAt: new Date(),
            approvedById: actingUserId,
            ...contactUpdateData,
          } as never,
        });
        await this.recordStatusHistory(tx, {
          quoteId: id,
          status: 'REJECTED',
          createdById: actingUserId,
          // dto.rejectionReason burada kesinlikle dolu: UpdateQuoteSchema.refine
          // status==='REJECTED' oldugunda bunu zorunlu kilar (bkz. ApproveQuoteSchema/
          // warehouseId ile ayni desen).
          reason: dto.rejectionReason as string,
          note: dto.rejectionNote ?? null,
        });
        return null;
      }

      await tx.quote.update({
        where: { id },
        data: { status: nextStatus, ...contactUpdateData } as never,
      });
      await this.recordStatusHistory(tx, {
        quoteId: id,
        status: nextStatus,
        createdById: actingUserId,
        note: nextStatus === 'REVIZE' ? (dto.revisionNote ?? null) : null,
      });
      return null;
    });

    await this.audit.log({ action: 'UPDATE', entity: 'Quote', entityId: id });
    await this.quotesCache.invalidate();
    if (postSaleCase) {
      await this.postSaleCasesCache.invalidate();
      await this.salesOrdersCache.invalidate();
      await this.productsCache.invalidate();
    }
    if (postSaleCase?.contactId) {
      await this.surveyQueue.add(SEND_POST_SALE_SURVEY_JOB, {
        postSaleCaseId: postSaleCase.id,
      });
    }
    if (enteredRevision) {
      await this.notifyQuoteRevision(existing, actingUserId);
    }
    return this.getById(id);
  }

  async remove(id: string): Promise<void> {
    await this.getById(id);
    await this.prisma.quote.delete({ where: { id } });
    await this.audit.log({ action: 'DELETE', entity: 'Quote', entityId: id });
    await this.quotesCache.invalidate();
  }

  /** Q7: sadece onay bekleyen teklifler onaylanabilir/reddedilebilir. */
  /**
   * Eksik taslak degismezi (bkz. quote-draft.util.ts): kalemleri bosaltmak sadece
   * DRAFT'ta kalan teklifte serbest; kalemsiz kalacak bir teklif DRAFT disina
   * cikarilamaz.
   */
  private assertDraftContentRules(
    existing: QuoteWithDetails,
    dto: UpdateQuoteDto,
  ): void {
    const nextStatus = dto.status ?? existing.status;
    const finalItemCount = dto.items?.length ?? existing.items.length;
    if (nextStatus === 'DRAFT') return;
    assertQuoteHasContent(
      existing,
      finalItemCount,
      existing.status === 'DRAFT'
        ? QUOTE_EMPTY_STATUS_MESSAGE
        : QUOTE_EMPTY_ITEMS_MESSAGE,
    );
  }

  private async assertPendingApproval(id: string): Promise<QuoteWithDetails> {
    const quote = await this.getById(id);
    if (quote.status !== 'PENDING_APPROVAL') {
      throw new AppException(
        'QUOTE_NOT_PENDING',
        'Sadece onay bekleyen teklifler bu islemi yapabilir.',
        HttpStatus.CONFLICT,
      );
    }
    return quote;
  }

  async approve(
    id: string,
    approvedById: string,
    dto: ApproveQuoteDto,
  ): Promise<QuoteWithDetails> {
    const existing = await this.assertPendingApproval(id);
    const approvedAt = new Date();
    const postSaleCase = await this.prisma.$transaction(async (tx) => {
      await tx.quote.update({
        where: { id },
        data: { status: 'APPROVED', approvedAt, approvedById },
      });
      await this.ensureStockDecreaseForQuote(tx, {
        quoteId: id,
        quoteNumber: existing.quoteNumber,
        warehouseId: dto.warehouseId,
        items: existing.items.map((item) => ({
          productId: item.productId,
          quantity: item.quantity,
        })),
      });
      await this.recordStatusHistory(tx, {
        quoteId: id,
        status: 'APPROVED',
        createdById: approvedById,
      });
      return this.ensureSalesOrder(tx, {
        quoteId: id,
        accountId: existing.accountId,
        contactId: existing.contactId,
        createdById: approvedById,
      });
    });
    await this.audit.log({ action: 'APPROVE', entity: 'Quote', entityId: id });
    await this.quotesCache.invalidate();
    await this.postSaleCasesCache.invalidate();
    await this.salesOrdersCache.invalidate();
    await this.productsCache.invalidate();
    if (postSaleCase.contactId) {
      await this.surveyQueue.add(SEND_POST_SALE_SURVEY_JOB, {
        postSaleCaseId: postSaleCase.id,
      });
    }
    return this.getById(id);
  }

  async reject(
    id: string,
    approvedById: string,
    dto: RejectQuoteDto,
  ): Promise<QuoteWithDetails> {
    await this.assertPendingApproval(id);
    await this.prisma.quote.update({
      where: { id },
      data: { status: 'REJECTED', approvedAt: new Date(), approvedById },
    });
    await this.recordStatusHistory(this.prisma, {
      quoteId: id,
      status: 'REJECTED',
      createdById: approvedById,
      reason: dto.reason,
      note: dto.note ?? null,
    });
    await this.audit.log({ action: 'REJECT', entity: 'Quote', entityId: id });
    await this.quotesCache.invalidate();
    return this.getById(id);
  }

  /**
   * Kilitli (APPROVED/REJECTED) bir teklifin durumunu degistirir - patron istegi
   * (bkz. docs/VARSAYIMLAR.md "Onaylanmis teklifin durumunu degistirme"). Ayri uc
   * (APPROVE izni) cunku update() UPDATE izniyle calisir ve kilitli teklifleri
   * reddeder. APPROVED'dan cikarken: (1) teklifin aktif QUOTE_SALE hareketleri ayni
   * depoya iade edilir (QUOTE_SALE_REVERSAL), (2) bagli SalesOrder hangi asamada
   * olursa olsun CANCELLED yapilir (kullanici karari - sevk edilmis siparisler de
   * dahil). PostSaleCase/FeedbackSurvey/PurchaseOrder kayitlarina dokunulmaz;
   * iptal edilmis siparisin PostSaleCase'i icin S2 hatirlatmasi gonderilmez (bkz.
   * CheckPostSaleFollowupProcessor). Hedef APPROVED ise normal onay akisi (stok
   * dusumu + siparisin yeniden acilmasi) calisir.
   */
  async reopen(
    id: string,
    dto: ReopenQuoteDto,
    actingUserId: string,
  ): Promise<QuoteWithDetails> {
    const existing = await this.getById(id);
    if (existing.status !== 'APPROVED' && existing.status !== 'REJECTED') {
      throw new AppException(
        'QUOTE_NOT_LOCKED',
        'Sadece onaylanmis veya reddedilmis tekliflerin durumu bu islemle degistirilebilir.',
        HttpStatus.CONFLICT,
      );
    }
    if (dto.status === existing.status) {
      throw new AppException(
        'QUOTE_STATUS_UNCHANGED',
        'Teklif zaten bu durumda.',
        HttpStatus.BAD_REQUEST,
      );
    }
    const leavingApproval = existing.status === 'APPROVED';

    const postSaleCase = await this.prisma.$transaction(async (tx) => {
      if (leavingApproval) {
        await this.stockItems.reverseQuoteSalesTx(tx, {
          quoteId: id,
          note: `Teklif ${existing.quoteNumber} onaydan cikarildi`,
        });
        const salesOrder = await tx.salesOrder.findFirst({
          where: { quoteId: id },
        });
        if (salesOrder && salesOrder.status !== 'CANCELLED') {
          await tx.salesOrder.update({
            where: { id: salesOrder.id },
            data: { status: 'CANCELLED' },
          });
        }
      }

      const isDecision = dto.status === 'APPROVED' || dto.status === 'REJECTED';
      await tx.quote.update({
        where: { id },
        data: {
          status: dto.status,
          approvedAt: isDecision ? new Date() : null,
          approvedById: isDecision ? actingUserId : null,
        },
      });
      await this.recordStatusHistory(tx, {
        quoteId: id,
        status: dto.status,
        createdById: actingUserId,
        reason: dto.status === 'REJECTED' ? dto.rejectionReason : null,
        note: dto.note,
      });

      if (dto.status !== 'APPROVED') {
        return null;
      }
      // dto.warehouseId burada dolu: ReopenQuoteSchema.refine bunu zorunlu kilar.
      await this.ensureStockDecreaseForQuote(tx, {
        quoteId: id,
        quoteNumber: existing.quoteNumber,
        warehouseId: dto.warehouseId as string,
        items: existing.items.map((item) => ({
          productId: item.productId,
          quantity: item.quantity,
        })),
      });
      // Daha once onaylanip satis sonrasi kaydi acilmis bir teklif tekrar
      // onaylaniyorsa anket yeniden kuyruga atilmaz (musteriye mukerrer e-posta).
      const hadPostSaleCase = await tx.postSaleCase.findFirst({
        where: { quoteId: id },
      });
      const ensured = await this.ensureSalesOrder(tx, {
        quoteId: id,
        accountId: existing.accountId,
        contactId: existing.contactId,
        createdById: actingUserId,
      });
      return hadPostSaleCase ? null : ensured;
    });

    if (postSaleCase?.contactId) {
      await this.surveyQueue.add(SEND_POST_SALE_SURVEY_JOB, {
        postSaleCaseId: postSaleCase.id,
      });
    }
    await this.audit.log({
      action: 'UPDATE',
      entity: 'Quote',
      entityId: id,
      meta: { reopenedFrom: existing.status, status: dto.status },
    });
    await this.quotesCache.invalidate();
    if (leavingApproval || dto.status === 'APPROVED') {
      await this.postSaleCasesCache.invalidate();
      await this.salesOrdersCache.invalidate();
      await this.productsCache.invalidate();
    }
    return this.getById(id);
  }
}
