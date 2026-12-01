import { HttpStatus } from '@nestjs/common';
import * as ExcelJS from 'exceljs';
import { AppException } from '../../core/errors/app.exception';
import {
  argbToHex,
  cellValueToDisplay,
} from '../spreadsheets/spreadsheet-file-parser';
import {
  extractPreviewImages,
  type PreviewImage,
} from './quote-excel-template-images';
import {
  MAX_TEMPLATE_COLS,
  MAX_TEMPLATE_ROWS,
} from './dto/quote-excel-template.dto';

/** Hucre bayraklari (bit maskesi) - frontend quote-excel-template-preview ile ayni. */
export const CELL_FLAG = {
  bold: 1,
  formula: 2,
  alignCenter: 4,
  alignRight: 8,
  borderTop: 16,
  borderRight: 32,
  borderBottom: 64,
  borderLeft: 128,
} as const;

/** [row, col, text, flags, bgColor] - row/col 0-based. */
export type PreviewCell = [number, number, string, number, string | null];
/** [top, left, bottom, right] - 0-based, dahil. */
export type PreviewRange = [number, number, number, number];

export interface TemplateSheetPreview {
  name: string;
  rowCount: number;
  colCount: number;
  colWidths: number[];
  rowHeights: number[];
  merges: PreviewRange[];
  images: PreviewRange[];
  /** Gorsellerin gercek icerigi ve px konumu (esleme onizlemesi icin). Eski kayitlarda yok. */
  imageBoxes?: PreviewImage[];
  cells: PreviewCell[];
}

export interface TemplatePreview {
  sheets: TemplateSheetPreview[];
}

const DEFAULT_COL_WIDTH_CHARS = 8.43;
const DEFAULT_ROW_HEIGHT_PT = 15;

/** Excel karakter genisligi -> px (Calibri 11 varsayimi, Excel'in kendi formulu). */
const charsToPx = (chars: number) => Math.round(chars * 7 + 5);
const pointsToPx = (pt: number) => Math.round((pt * 4) / 3);

function cellText(cell: ExcelJS.Cell): string {
  if (cell.type === ExcelJS.ValueType.Formula) return `=${cell.formula}`;
  return cellValueToDisplay(cell.value, cell.numFmt);
}

function cellFlags(cell: ExcelJS.Cell): number {
  let flags = 0;
  if (cell.font?.bold) flags |= CELL_FLAG.bold;
  if (cell.type === ExcelJS.ValueType.Formula) flags |= CELL_FLAG.formula;
  const align = cell.alignment?.horizontal;
  if (align === 'center' || align === 'centerContinuous')
    flags |= CELL_FLAG.alignCenter;
  if (align === 'right') flags |= CELL_FLAG.alignRight;
  const border = cell.border ?? {};
  if (border.top?.style) flags |= CELL_FLAG.borderTop;
  if (border.right?.style) flags |= CELL_FLAG.borderRight;
  if (border.bottom?.style) flags |= CELL_FLAG.borderBottom;
  if (border.left?.style) flags |= CELL_FLAG.borderLeft;
  return flags;
}

function cellBg(cell: ExcelJS.Cell): string | null {
  const fill = cell.fill;
  if (!fill || fill.type !== 'pattern' || fill.pattern !== 'solid') return null;
  return argbToHex(fill.fgColor);
}

function sheetMerges(ws: ExcelJS.Worksheet): PreviewRange[] {
  const merges = (
    ws as unknown as {
      _merges: Record<string, { model: Record<string, number> }>;
    }
  )._merges;
  return Object.values(merges).map(({ model }) => [
    model.top - 1,
    model.left - 1,
    model.bottom - 1,
    model.right - 1,
  ]);
}

/** Birlesik blogun kenarliklari kenar hucrelerinde durur - ana hucrenin bayraklarina
 * toplanir ki frontend blogu tek hucre olarak cizebilsin. */
function mergedFlags(
  ws: ExcelJS.Worksheet,
  [t, l, b, r]: PreviewRange,
): number {
  let flags = cellFlags(ws.getCell(t + 1, l + 1)) & ~0xf0;
  for (let c = l; c <= r; c++) {
    if (cellFlags(ws.getCell(t + 1, c + 1)) & CELL_FLAG.borderTop)
      flags |= CELL_FLAG.borderTop;
    if (cellFlags(ws.getCell(b + 1, c + 1)) & CELL_FLAG.borderBottom)
      flags |= CELL_FLAG.borderBottom;
  }
  for (let row = t; row <= b; row++) {
    if (cellFlags(ws.getCell(row + 1, l + 1)) & CELL_FLAG.borderLeft)
      flags |= CELL_FLAG.borderLeft;
    if (cellFlags(ws.getCell(row + 1, r + 1)) & CELL_FLAG.borderRight)
      flags |= CELL_FLAG.borderRight;
  }
  return flags;
}

function sheetImages(ws: ExcelJS.Worksheet): PreviewRange[] {
  return ws.getImages().map(({ range }) => {
    const br = range.br ?? range.tl;
    return [
      Math.floor(range.tl.nativeRow),
      Math.floor(range.tl.nativeCol),
      Math.floor(br.nativeRow),
      Math.floor(br.nativeCol),
    ];
  });
}

function buildSheetPreview(
  workbook: ExcelJS.Workbook,
  ws: ExcelJS.Worksheet,
): TemplateSheetPreview | null {
  const merges = sheetMerges(ws);
  const images = sheetImages(ws);
  const rowCount = Math.max(
    ws.rowCount,
    ...merges.map((m) => m[2] + 1),
    ...images.map((i) => i[2] + 1),
  );
  const colCount = Math.max(
    ws.columnCount,
    ...merges.map((m) => m[3] + 1),
    ...images.map((i) => i[3] + 1),
  );
  if (rowCount === 0 || colCount === 0) return null;
  if (rowCount > MAX_TEMPLATE_ROWS || colCount > MAX_TEMPLATE_COLS) {
    throw new AppException(
      'TEMPLATE_TOO_LARGE',
      `Sablon cok buyuk. En fazla ${MAX_TEMPLATE_ROWS} satir ve ${MAX_TEMPLATE_COLS} sutun desteklenir.`,
      HttpStatus.BAD_REQUEST,
    );
  }

  const mergeByMaster = new Map(merges.map((m) => [`${m[0]}:${m[1]}`, m]));
  const covered = new Set<string>();
  for (const [t, l, b, r] of merges) {
    for (let row = t; row <= b; row++) {
      for (let c = l; c <= r; c++)
        if (row !== t || c !== l) covered.add(`${row}:${c}`);
    }
  }

  let hasText = false;
  const cells: PreviewCell[] = [];
  for (let row = 0; row < rowCount; row++) {
    for (let col = 0; col < colCount; col++) {
      const key = `${row}:${col}`;
      if (covered.has(key)) continue;
      const cell = ws.getCell(row + 1, col + 1);
      const merge = mergeByMaster.get(key);
      const text = cellText(cell);
      const flags = merge ? mergedFlags(ws, merge) : cellFlags(cell);
      const bg = cellBg(cell);
      if (text) hasText = true;
      if (text || flags || bg) cells.push([row, col, text, flags, bg]);
    }
  }
  if (!hasText && images.length === 0) return null;

  const colWidths = Array.from({ length: colCount }, (_, c) =>
    charsToPx(ws.getColumn(c + 1).width ?? DEFAULT_COL_WIDTH_CHARS),
  );
  const rowHeights = Array.from({ length: rowCount }, (_, r) =>
    pointsToPx(ws.getRow(r + 1).height ?? DEFAULT_ROW_HEIGHT_PT),
  );
  return {
    name: ws.name,
    rowCount,
    colCount,
    colWidths,
    rowHeights,
    merges,
    images,
    imageBoxes: extractPreviewImages(workbook, ws, colWidths, rowHeights),
    cells,
  };
}

/** Yuklenen sablonun esleme ekraninda cizilecek salt-okunur gorunumu. Bos sayfalar
 * atlanir; hic dolu sayfa yoksa hata. */
export function buildTemplatePreview(
  workbook: ExcelJS.Workbook,
): TemplatePreview {
  const sheets = workbook.worksheets
    .filter((ws) => ws.state === 'visible')
    .map((ws) => buildSheetPreview(workbook, ws))
    .filter((sheet): sheet is TemplateSheetPreview => sheet !== null);
  if (sheets.length === 0) {
    throw new AppException(
      'TEMPLATE_EMPTY',
      'Sablon dosyasinda dolu bir sayfa bulunamadi.',
      HttpStatus.BAD_REQUEST,
    );
  }
  return { sheets };
}

/** .xlsx disinda (xls/csv/bozuk dosya) her sey reddedilir - sablon birebir korunacagi
 * icin exceljs'in okuyup yazabildigi tek bicim .xlsx'tir. */
export async function loadTemplateWorkbook(
  buffer: Buffer,
): Promise<ExcelJS.Workbook> {
  const isZip = buffer.length > 4 && buffer.readUInt32LE(0) === 0x04034b50;
  const workbook = new ExcelJS.Workbook();
  try {
    if (!isZip) throw new Error('not a zip');
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch {
    throw new AppException(
      'TEMPLATE_INVALID_FILE',
      'Dosya okunamadi. Sablon olarak yalnizca .xlsx dosyasi yuklenebilir.',
      HttpStatus.BAD_REQUEST,
    );
  }
  return workbook;
}
