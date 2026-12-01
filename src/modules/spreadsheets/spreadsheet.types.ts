export interface SpreadsheetSheetView {
  id: string;
  name: string;
  ordinal: number;
  rowCount: number;
  colCount: number;
  /** { "<col>": px } - tanimsiz sutun varsayilan genislikte. */
  colWidths: Record<string, number>;
  /** Gizli sutunlar (0-based, artan sirada) - tum kullanicilar icin ortak. */
  hiddenCols: number[];
}

export interface SpreadsheetSummaryView {
  id: string;
  name: string;
  originalFileName: string;
  sheetCount: number;
  createdByName: string;
  updatedByName: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface SpreadsheetDetailView extends SpreadsheetSummaryView {
  sheets: SpreadsheetSheetView[];
}

/** [row, col, value, bgColor, fontColor, version] - binlerce hucrede JSON boyutunu
 * kucuk tutmak icin nesne yerine kompakt dizi. */
export type CompactCell = [
  number,
  number,
  string | null,
  string | null,
  string | null,
  number,
];

export interface ExistingCell {
  id: string;
  row: number;
  col: number;
  value: string | null;
  bgColor: string | null;
  fontColor: string | null;
  version: number;
  updatedById: string | null;
}

export interface SpreadsheetConflict {
  row: number;
  col: number;
  cell: string;
  value: string | null;
  bgColor: string | null;
  fontColor: string | null;
  version: number;
  updatedByName: string;
}

export interface SaveSpreadsheetChangesResult {
  savedCount: number;
  cells: CompactCell[];
}

/** Sutun gorunum durumu (genislik + gizleme); iki uc da tamamini dondurur ve yayinlar. */
export interface SpreadsheetColumnsState {
  colWidths: Record<string, number>;
  hiddenCols: number[];
}
