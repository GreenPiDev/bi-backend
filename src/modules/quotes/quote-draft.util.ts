import { HttpStatus } from '@nestjs/common';
import { AppException } from '../../core/errors/app.exception';

/**
 * Eksik taslak teklif (bkz. CreateQuoteSchema.isDraft): kalemsiz bir teklif sadece
 * DRAFT durumunda var olabilir. Bu yardimcilar o degismezi korur - kalemsiz teklif
 * DRAFT'tan cikarilamaz, PDF'i/paylasim linki uretilemez. Onay/red/siparis akislari
 * zaten DRAFT disi durum gerektirdigi icin dolayli olarak korunur.
 */
interface QuoteContentShape {
  itemsEntryMode: string;
  itemsSpreadsheet: unknown;
}

/** Teklifin bir icerigi (urun kalemi, Excel tablosu veya ice aktarmadan gelen elle
 * toplam) var mi. `itemCount`, update sirasinda kaydedilecek NIHAI kalem sayisidir. */
export function quoteHasContent(
  quote: QuoteContentShape,
  itemCount: number,
): boolean {
  return (
    itemCount > 0 ||
    quote.itemsSpreadsheet != null ||
    quote.itemsEntryMode === 'MANUAL_TOTAL'
  );
}

export function assertQuoteHasContent(
  quote: QuoteContentShape,
  itemCount: number,
  message: string,
): void {
  if (!quoteHasContent(quote, itemCount)) {
    throw new AppException(
      'QUOTE_HAS_NO_ITEMS',
      message,
      HttpStatus.BAD_REQUEST,
    );
  }
}

export const QUOTE_EMPTY_STATUS_MESSAGE =
  'Bu taslak teklifte henuz urun kalemi yok. Durumunu degistirmeden once teklifi duzenleyip en az bir urun ekleyin.';
export const QUOTE_EMPTY_ITEMS_MESSAGE = 'En az bir urun satiri eklenmelidir.';
export const QUOTE_EMPTY_PDF_MESSAGE =
  'Bu taslak teklifte henuz urun kalemi yok. PDF almadan once teklifi duzenleyip en az bir urun ekleyin.';
