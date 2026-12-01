import { HttpStatus } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { AppException } from '../../core/errors/app.exception';
import type { QuoteSpreadsheetInputDto } from './dto/quote-spreadsheet.dto';

/**
 * "Teklife dok" (bkz. Quote.itemsSpreadsheet doc comment'i): E-Tablodan gelen teklifin
 * Quote satirina yazilacak alanlari. Mevcut MANUAL_TOTAL modu yeniden kullanilir - liste,
 * istatistik, siralama, stok/siparis akislari bu teklifleri zaten kalemsiz teklif olarak
 * tanir; urun gruplama bu modda anlamsiz oldugu icin kapatilir.
 */
export function spreadsheetQuoteData(input: QuoteSpreadsheetInputDto) {
  return {
    itemsEntryMode: 'MANUAL_TOTAL' as const,
    itemsSpreadsheet: input.spreadsheet as unknown as Prisma.InputJsonValue,
    manualSubtotal: input.totals.manualSubtotal,
    manualVatAmount: input.totals.manualVatAmount,
    manualCurrency: input.totals.manualCurrency,
    groupItemsByProduct: false,
    groupPricingEnabled: false,
    ...(input.excelTemplateId !== undefined
      ? { excelTemplateId: input.excelTemplateId }
      : {}),
  };
}

interface ExcelTemplateLookup {
  quoteExcelTemplate: {
    findFirst(args: { where: { id: string } }): Promise<unknown>;
  };
}

/** Secilen Excel sablonu bu tenant'ta var olmali (tenant-scoped findFirst, silinmisler
 * haric) - baska tenant'in sablon id'si 400 doner. */
export async function assertExcelTemplateUsable(
  prisma: ExcelTemplateLookup,
  input: QuoteSpreadsheetInputDto | undefined,
): Promise<void> {
  const id = input?.excelTemplateId;
  if (!id) return;
  const template = await prisma.quoteExcelTemplate.findFirst({ where: { id } });
  if (!template) {
    throw new AppException(
      'QUOTE_EXCEL_TEMPLATE_NOT_FOUND',
      'Secilen Excel sablonu bulunamadi.',
      HttpStatus.BAD_REQUEST,
    );
  }
}

interface ExistingQuoteShape {
  itemsSpreadsheet: unknown;
}

/** Urun satirli bir teklif Excel tablolu teklife (ya da tersi) guncelleme ile
 * cevrilemez - iki mod farkli veri tasir, karisirsa PDF/istatistik tutarsizlasir. */
export function assertSpreadsheetUpdateAllowed(
  existing: ExistingQuoteShape,
  dto: { items?: unknown[]; spreadsheetInput?: unknown },
): void {
  const isSpreadsheetQuote = existing.itemsSpreadsheet != null;
  if (dto.spreadsheetInput !== undefined && !isSpreadsheetQuote) {
    throw new AppException(
      'QUOTE_NOT_SPREADSHEET',
      'Bu teklif urun satirlariyla olusturuldu, Excel tablosu eklenemez.',
      HttpStatus.BAD_REQUEST,
    );
  }
  if (dto.items !== undefined && isSpreadsheetQuote) {
    throw new AppException(
      'QUOTE_IS_SPREADSHEET',
      'Bu teklif Excel tablosuyla olusturuldu, urun satiri eklenemez.',
      HttpStatus.BAD_REQUEST,
    );
  }
}

interface ManualTotalsShape {
  manualSubtotal: unknown;
  manualVatAmount: unknown;
  manualCurrency: string | null;
  quoteCurrency: string;
}

/** Revizyon snapshot'inda Excel tablolu teklifin eski tutari tek bir sanal satir olarak
 * saklanir - frontend'in mevcut quote-totals hesaplayicisi eski toplami dogru gosterir. */
export function spreadsheetRevisionItems(quote: ManualTotalsShape) {
  const subtotal = Number(quote.manualSubtotal ?? 0);
  const vat = Number(quote.manualVatAmount ?? 0);
  return [
    {
      productName: 'Excel tablosu',
      quantity: 1,
      unitPrice: subtotal,
      currency: quote.manualCurrency ?? quote.quoteCurrency,
      discountPct: 0,
      vatPct: subtotal > 0 ? (vat / subtotal) * 100 : 0,
    },
  ];
}
