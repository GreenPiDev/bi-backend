import { HttpStatus } from '@nestjs/common';
import { AppException } from '../../core/errors/app.exception';
import type { TemplateMapping } from './dto/quote-excel-template.dto';
import type { TemplatePreview } from './quote-excel-template-preview';

function invalid(message: string): AppException {
  return new AppException(
    'QUOTE_EXCEL_MAPPING_INVALID',
    message,
    HttpStatus.BAD_REQUEST,
  );
}

/** Esleme, sablonun gercekten var olan sayfa/hucrelerine isaret etmeli - Zod semasi
 * sadece sekli dogrular, sablonun boyutunu bilmez. */
export function assertMappingFitsPreview(
  mapping: TemplateMapping,
  preview: TemplatePreview,
): void {
  const sheet = preview.sheets.find((s) => s.name === mapping.sheetName);
  if (!sheet) throw invalid('Secilen sayfa sablonda bulunamadi.');

  const inside = (row: number, col: number) =>
    row < sheet.rowCount && col < sheet.colCount;
  if (!mapping.fields.every((f) => inside(f.row, f.col))) {
    throw invalid('Eslenen hucrelerden biri sablonun disinda.');
  }
  const items = mapping.items;
  if (items) {
    if (
      !inside(items.lastRow, 0) ||
      !items.columns.every((c) => inside(items.firstRow, c.col))
    ) {
      throw invalid('Kalem tablosu sablonun disinda.');
    }
  }
}
