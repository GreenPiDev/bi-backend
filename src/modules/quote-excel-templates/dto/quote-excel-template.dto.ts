import { z } from 'zod';
import { ListQuerySchema } from '../../../core/dto/list-query.dto';

/** Yuklenebilir sablon sinirlari - bir teklif formu bundan buyuk olmaz, esleme ekrani da
 * tum sayfayi tek seferde cizer. */
export const MAX_TEMPLATE_ROWS = 300;
export const MAX_TEMPLATE_COLS = 60;
export const MAX_TEMPLATE_UPLOAD_BYTES = 5 * 1024 * 1024;
/** Sablonun kalem bolgesine yazilabilecek en fazla kalem satiri (eklenenler dahil). */
export const MAX_TEMPLATE_ITEM_ROWS = 1000;

/**
 * Sistemden doldurulabilen hucre alanlari. Frontend'de ayni liste tr.ts'te etiketlenir
 * (kasitli tekrar, bkz. CLAUDE.md §3).
 */
export const QUOTE_EXCEL_FIELDS = [
  'account.name',
  'account.address',
  'account.phone',
  'account.email',
  'account.taxNumber',
  'contact.name',
  'contact.phone',
  'contact.email',
  'quote.number',
  'quote.date',
  'quote.title',
  'quote.paymentMethod',
  'quote.leadTime',
  'quote.validityPeriod',
  'quote.paymentTerms',
  'quote.salesTerms',
  'quote.deliveryTerms',
  'quote.generalTerms',
  'quote.createdBy',
] as const;
export type QuoteExcelField = (typeof QUOTE_EXCEL_FIELDS)[number];

const RowSchema = z
  .number()
  .int()
  .min(0)
  .max(MAX_TEMPLATE_ROWS - 1);
const ColSchema = z
  .number()
  .int()
  .min(0)
  .max(MAX_TEMPLATE_COLS - 1);

const FieldMappingSchema = z.object({
  row: RowSchema,
  col: ColSchema,
  field: z.enum(QUOTE_EXCEL_FIELDS),
});

const ItemColumnSchema = z.object({
  col: ColSchema,
  label: z.string().trim().min(1).max(100),
});

export const ItemsMappingSchema = z
  .object({
    headerRow: RowSchema,
    firstRow: RowSchema,
    lastRow: RowSchema,
    columns: z.array(ItemColumnSchema).min(1).max(MAX_TEMPLATE_COLS),
  })
  .refine((items) => items.firstRow > items.headerRow, {
    message: 'Ilk kalem satiri baslik satirinin altinda olmalidir.',
    path: ['firstRow'],
  })
  .refine((items) => items.lastRow >= items.firstRow, {
    message: 'Son kalem satiri ilk kalem satirindan once olamaz.',
    path: ['lastRow'],
  })
  .refine(
    (items) =>
      new Set(items.columns.map((c) => c.col)).size === items.columns.length,
    { message: 'Ayni sutun iki kez secilemez.', path: ['columns'] },
  );
export type ItemsMapping = z.infer<typeof ItemsMappingSchema>;

export const TemplateMappingSchema = z
  .object({
    sheetName: z.string().trim().min(1).max(255),
    fields: z.array(FieldMappingSchema).max(200),
    items: ItemsMappingSchema.nullable(),
  })
  .refine(
    (m) =>
      new Set(m.fields.map((f) => `${f.row}:${f.col}`)).size ===
      m.fields.length,
    { message: 'Bir hucreye tek alan eslenebilir.', path: ['fields'] },
  )
  .refine(
    (m) =>
      !m.items ||
      m.fields.every(
        (f) => f.row < m.items!.headerRow || f.row > m.items!.lastRow,
      ),
    {
      message: 'Kalem tablosunun icindeki hucrelere alan eslenemez.',
      path: ['fields'],
    },
  );
export type TemplateMapping = z.infer<typeof TemplateMappingSchema>;

export const QuoteExcelTemplateNameSchema = z.string().trim().min(1).max(255);

export const UpdateQuoteExcelTemplateSchema = z.object({
  name: QuoteExcelTemplateNameSchema.optional(),
  mapping: TemplateMappingSchema.optional(),
});
export type UpdateQuoteExcelTemplateDto = z.infer<
  typeof UpdateQuoteExcelTemplateSchema
>;

export const QuoteExcelTemplateQuerySchema = ListQuerySchema;
export type QuoteExcelTemplateQueryDto = z.infer<
  typeof QuoteExcelTemplateQuerySchema
>;
