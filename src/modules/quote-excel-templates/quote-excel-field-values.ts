import type { QuoteExcelField } from './dto/quote-excel-template.dto';

/** fieldValuesFromQuote'un ihtiyac duydugu teklif sekli (Prisma include sonucu). */
export interface QuoteForExcel {
  quoteNumber: string;
  quoteDate: Date;
  title: string | null;
  paymentMethod: string | null;
  leadTime: string | null;
  validityPeriod: string | null;
  paymentTerms: string | null;
  salesTerms: string | null;
  deliveryTerms: string | null;
  generalTerms: string | null;
  account: {
    name: string;
    address: string | null;
    phone: string | null;
    email: string | null;
    taxNumber: string | null;
  };
  contact: {
    firstName: string;
    lastName: string;
    phone: string | null;
    email: string | null;
  } | null;
}

const dateFormatter = new Intl.DateTimeFormat('tr-TR', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  timeZone: 'Europe/Istanbul',
});

/** Sablondaki eslenmis hucrelere yazilacak metinler. Bos alanlar null yazilir (hucre
 * temizlenir). senderName: teklifi gonderen/hazirlayan kullanicinin adi. */
export function fieldValuesFromQuote(
  quote: QuoteForExcel,
  senderName: string | null,
): Record<QuoteExcelField, string> {
  const contactName = quote.contact
    ? `${quote.contact.firstName} ${quote.contact.lastName}`.trim()
    : '';
  return {
    'account.name': quote.account.name,
    'account.address': quote.account.address ?? '',
    'account.phone': quote.account.phone ?? '',
    'account.email': quote.account.email ?? '',
    'account.taxNumber': quote.account.taxNumber ?? '',
    'contact.name': contactName,
    'contact.phone': quote.contact?.phone ?? '',
    'contact.email': quote.contact?.email ?? '',
    'quote.number': quote.quoteNumber,
    'quote.date': dateFormatter.format(quote.quoteDate),
    'quote.title': quote.title ?? '',
    'quote.paymentMethod': quote.paymentMethod ?? '',
    'quote.leadTime': quote.leadTime ?? '',
    'quote.validityPeriod': quote.validityPeriod ?? '',
    'quote.paymentTerms': quote.paymentTerms ?? '',
    'quote.salesTerms': quote.salesTerms ?? '',
    'quote.deliveryTerms': quote.deliveryTerms ?? '',
    'quote.generalTerms': quote.generalTerms ?? '',
    'quote.createdBy': senderName ?? '',
  };
}
