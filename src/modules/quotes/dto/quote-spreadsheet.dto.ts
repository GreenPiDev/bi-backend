import { z } from 'zod';
import { CurrencyCodeSchema } from '../../opportunities/dto/opportunity.dto';

/** "Teklife dok" tablosunun sinirlari - main.ts'teki 2mb JSON govde siniriyla uyumlu. */
export const MAX_QUOTE_SPREADSHEET_ROWS = 2000;
export const MAX_QUOTE_SPREADSHEET_COLS = 60;
export const MAX_QUOTE_SPREADSHEET_CELLS = 40_000;
const MAX_CELL_VALUE_LENGTH = 2000;

const CellSchema = z.tuple([
  z
    .number()
    .int()
    .min(0)
    .max(MAX_QUOTE_SPREADSHEET_ROWS - 1),
  z
    .number()
    .int()
    .min(0)
    .max(MAX_QUOTE_SPREADSHEET_COLS - 1),
  z.string().max(MAX_CELL_VALUE_LENGTH),
]);

/**
 * Quote.itemsSpreadsheet - E-Tablonun secilen sayfasinin gizli sutunlari cikarilmis,
 * donmus kopyasi (bkz. schema.prisma doc comment'i). Hucreler sadece dolu olanlar.
 */
export const QuoteSpreadsheetSchema = z
  .object({
    sourceSpreadsheetId: z.string().uuid().optional(),
    sourceName: z.string().trim().max(255),
    sheetName: z.string().trim().max(255),
    rowCount: z.number().int().min(1).max(MAX_QUOTE_SPREADSHEET_ROWS),
    colCount: z.number().int().min(1).max(MAX_QUOTE_SPREADSHEET_COLS),
    colWidths: z
      .array(z.number().int().min(20).max(1000))
      .max(MAX_QUOTE_SPREADSHEET_COLS),
    /** Teklif ekraninda gizlenen sutunlar - veride durur, detay/PDF'te gosterilmez. */
    hiddenCols: z
      .array(
        z
          .number()
          .int()
          .min(0)
          .max(MAX_QUOTE_SPREADSHEET_COLS - 1),
      )
      .max(MAX_QUOTE_SPREADSHEET_COLS)
      .default([]),
    cells: z
      .array(CellSchema)
      .min(1, 'Teklife dokulecek tabloda en az bir dolu hucre olmalidir.')
      .max(MAX_QUOTE_SPREADSHEET_CELLS),
  })
  .refine((sheet) => sheet.colWidths.length === sheet.colCount, {
    message: 'Sutun genislikleri sutun sayisiyla eslesmiyor.',
    path: ['colWidths'],
  })
  .refine(
    (sheet) =>
      sheet.cells.every(
        ([row, col]) => row < sheet.rowCount && col < sheet.colCount,
      ),
    { message: 'Hucre tablo sinirlarinin disinda.', path: ['cells'] },
  )
  .refine(
    (sheet) =>
      sheet.hiddenCols.every((col) => col < sheet.colCount) &&
      new Set(sheet.hiddenCols).size < sheet.colCount,
    {
      message: 'Teklif tablosunda en az bir sutun gorunur olmalidir.',
      path: ['hiddenCols'],
    },
  );
export type QuoteSpreadsheetDto = z.infer<typeof QuoteSpreadsheetSchema>;

// Quote.manualSubtotal/manualVatAmount @db.Decimal(14, 2).
const ManualAmountSchema = z.number().nonnegative().max(999_999_999_999.99);

/** Teklife dokulen bir teklifin sistem ici (liste/istatistik) tutari - PDF'te gorunmez,
 * PDF'teki toplam Excel'de nasil yazildiysa o haliyle tablonun icindedir. */
export const QuoteManualTotalsSchema = z.object({
  manualSubtotal: ManualAmountSchema,
  manualVatAmount: ManualAmountSchema.default(0),
  manualCurrency: CurrencyCodeSchema,
});
export type QuoteManualTotalsDto = z.infer<typeof QuoteManualTotalsSchema>;

/** Create/Update govdesindeki opsiyonel "teklife dok" alanlari. */
export const QuoteSpreadsheetInputSchema = z.object({
  spreadsheet: QuoteSpreadsheetSchema,
  totals: QuoteManualTotalsSchema,
  /** Musteri Excel sablonu (V92) - tablo sablonun kalem sutunlariyla uretildiyse. */
  excelTemplateId: z.string().uuid().nullable().optional(),
});
export type QuoteSpreadsheetInputDto = z.infer<
  typeof QuoteSpreadsheetInputSchema
>;
