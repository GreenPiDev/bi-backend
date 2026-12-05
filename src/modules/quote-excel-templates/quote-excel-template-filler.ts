import { HttpStatus } from '@nestjs/common';
import * as ExcelJS from 'exceljs';
import { AppException } from '../../core/errors/app.exception';
import type {
  ItemsMapping,
  QuoteExcelField,
  TemplateMapping,
} from './dto/quote-excel-template.dto';
import { MAX_TEMPLATE_ITEM_ROWS } from './dto/quote-excel-template.dto';
import { insertItemRows, unshareFormulas } from './excel-row-insert';
import { loadTemplateWorkbook } from './quote-excel-template-preview';

/** Quote.itemsSpreadsheet'in bu dosyanin ihtiyac duydugu kismi. Satir 0 baslik satiridir
 * (sablonun kalem sutun etiketleri), sonraki satirlar kalemlerdir. */
export interface ItemsSnapshot {
  rowCount: number;
  colCount: number;
  hiddenCols?: number[];
  cells: [number, number, string][];
}

export interface FillTemplateInput {
  mapping: TemplateMapping;
  fieldValues: Partial<Record<QuoteExcelField, string>>;
  items: ItemsSnapshot | null;
}

/** Buyuk/kucuk harf duyarsiz karsilastirma. i/ı/I/İ ayrimi bilerek yok sayilir: basliklar
 * Turkce karaktersiz ("aciklama") ya da Ingilizce ("unit" / "UNIT") yazilmis olabilir. */
const normalizeLabel = (label: string) =>
  label.trim().toLocaleUpperCase('tr-TR').replaceAll('İ', 'I');

/**
 * "12,5" / "1.234,56" (TR) ve "12.5" sayi olarak yazilir ki sablondaki formuller
 * (=N18*O18) hesaplayabilsin; geri kalan her sey metin olarak kalir.
 */
export function parseCellInput(text: string): string | number | null {
  const value = text.trim();
  if (value === '') return null;
  if (
    /^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(value) ||
    /^-?\d+(,\d+)?$/.test(value)
  ) {
    return Number(value.replace(/\./g, '').replace(',', '.'));
  }
  if (/^-?\d+\.\d+$/.test(value)) return Number(value);
  return value;
}

/** Tablo sutunu -> sablon sutunu (0-based). Once baslik etiketiyle, bulunamazsa sirayla
 * eslenir; eslenemeyen ya da teklifte gizlenen sutun -1 doner (yazilmaz/temizlenir). */
export function resolveItemColumns(
  items: ItemsMapping,
  snapshot: ItemsSnapshot,
): number[] {
  const header = new Map<number, string>();
  for (const [row, col, value] of snapshot.cells)
    if (row === 0) header.set(col, value);
  const byLabel = new Map(
    items.columns.map((c) => [normalizeLabel(c.label), c.col]),
  );
  return Array.from({ length: snapshot.colCount }, (_, col) => {
    const label = header.get(col);
    const matched = label ? byLabel.get(normalizeLabel(label)) : undefined;
    return matched ?? items.columns[col]?.col ?? -1;
  });
}

function itemRows(snapshot: ItemsSnapshot): Map<number, Map<number, string>> {
  const rows = new Map<number, Map<number, string>>();
  for (const [row, col, value] of snapshot.cells) {
    if (row === 0 || value.trim() === '') continue;
    if (!rows.has(row)) rows.set(row, new Map());
    rows.get(row)!.set(col, value);
  }
  return rows;
}

function writeItems(
  ws: ExcelJS.Worksheet,
  items: ItemsMapping,
  snapshot: ItemsSnapshot,
): void {
  const rows = itemRows(snapshot);
  const dataRowCount = rows.size === 0 ? 0 : Math.max(...rows.keys());
  const capacity = items.lastRow - items.firstRow + 1;
  if (dataRowCount > MAX_TEMPLATE_ITEM_ROWS) {
    throw new AppException(
      'TEMPLATE_TOO_MANY_ITEMS',
      `Sablona en fazla ${MAX_TEMPLATE_ITEM_ROWS} kalem satiri yazilabilir.`,
      HttpStatus.BAD_REQUEST,
    );
  }
  insertItemRows(ws, {
    firstRow: items.firstRow + 1,
    lastRow: items.lastRow + 1,
    count: dataRowCount - capacity,
  });

  const columns = resolveItemColumns(items, snapshot);
  const hidden = new Set(snapshot.hiddenCols ?? []);
  const writable = new Set(items.columns.map((c) => c.col));
  for (let i = 0; i < Math.max(capacity, dataRowCount); i++) {
    const values = rows.get(i + 1);
    columns.forEach((templateCol, gridCol) => {
      if (templateCol < 0 || !writable.has(templateCol)) return;
      const text = hidden.has(gridCol) ? '' : (values?.get(gridCol) ?? '');
      ws.getCell(items.firstRow + 1 + i, templateCol + 1).value =
        parseCellInput(text);
    });
  }
}

/**
 * Sablonun orijinal dosyasini acar, sadece eslenen hucrelere yazar, geri kalan her seyi
 * (logo, kenarlik, formul, sabit metin, diger sayfalar) oldugu gibi birakir. Formullerin
 * onbellekteki sonuclari eskidigi icin Excel acilista yeniden hesaplar.
 */
export async function fillQuoteExcelTemplate(
  file: Buffer,
  input: FillTemplateInput,
): Promise<Buffer> {
  const workbook = await loadTemplateWorkbook(file);
  const ws = workbook.getWorksheet(input.mapping.sheetName);
  if (!ws) {
    throw new AppException(
      'TEMPLATE_SHEET_MISSING',
      'Sablonda eslenen sayfa bulunamadi.',
      HttpStatus.UNPROCESSABLE_ENTITY,
    );
  }
  unshareFormulas(ws);
  // Alanlar kalem bolgesinin ustunde ya da altinda olabilir; alttakiler eklenen satir
  // kadar kayar, bu yuzden once alanlar yazilir, sonra satirlar eklenir.
  for (const { row, col, field } of input.mapping.fields) {
    ws.getCell(row + 1, col + 1).value =
      input.fieldValues[field]?.trim() || null;
  }
  if (input.mapping.items && input.items)
    writeItems(ws, input.mapping.items, input.items);

  workbook.calcProperties.fullCalcOnLoad = true;
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
