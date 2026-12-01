import * as ExcelJS from 'exceljs';

/**
 * Sablonun kalem bolgesine satir ekleme - exceljs'in spliceRows'u hucreleri kaydirir ama
 * birlesik hucreleri, formul referanslarini, gorsel konumlarini ve yazdirma alanini
 * kaydirmaz. Bu dosya Excel'in "araya satir ekle" davranisini elle taklit eder.
 * Tum satir numaralari 1-based (exceljs).
 */

// Ref ya da aralik: opsiyonel sayfa oneki + A1 / $A$1 / A1:B2. Fonksiyon adlari
// (LOG10( gibi) ve tanimli adlar lookbehind/lookahead ile disarida birakilir.
const REF_PATTERN =
  /(?<![A-Za-z0-9_.$])((?:'[^']+'|[A-Za-z0-9_.]+)!)?(\$?[A-Z]{1,3})(\$?)(\d+)(?::(\$?[A-Z]{1,3})(\$?)(\d+))?(?![\d(A-Za-z_])/g;

/** "'Sayfa 1'!" / "Sayfa1!" -> "Sayfa 1" / "Sayfa1". */
function sheetRefName(prefix: string): string {
  const name = prefix.slice(0, -1);
  return name.startsWith("'") ? name.slice(1, -1).replace(/''/g, "'") : name;
}

type RowMapper = (
  row: number,
  isAbsolute: boolean,
  end: 'start' | 'end',
  range: [number, number] | null,
) => number;

/** Formuldeki (string sabitleri haric) bu sayfaya ait referanslarin satirlarini esler. */
export function mapFormulaRows(
  formula: string,
  sheetName: string,
  mapRow: RowMapper,
): string {
  return formula
    .split('"')
    .map((part, index) =>
      index % 2 === 1
        ? part
        : part.replace(
            REF_PATTERN,
            (
              match,
              sheet: string | undefined,
              c1: string,
              a1: string,
              r1: string,
              c2?: string,
              a2?: string,
              r2?: string,
            ) => {
              if (sheet && sheetRefName(sheet) !== sheetName) return match;
              const prefix = sheet ?? '';
              if (c2 === undefined || r2 === undefined) {
                return `${prefix}${c1}${a1}${mapRow(Number(r1), a1 === '$', 'start', null)}`;
              }
              const range: [number, number] = [Number(r1), Number(r2)];
              return `${prefix}${c1}${a1}${mapRow(range[0], a1 === '$', 'start', range)}:${c2}${a2}${mapRow(range[1], a2 === '$', 'end', range)}`;
            },
          ),
    )
    .join('"');
}

/** Paylasilan formul (shared formula) klonlari ana hucreyi isaret eder; ana hucre
 * kayinca bozulurlar. Once hepsi kendi acik formulune cevrilir. */
export function unshareFormulas(ws: ExcelJS.Worksheet): void {
  const formulas: [ExcelJS.Cell, string][] = [];
  ws.eachRow({ includeEmpty: true }, (row) =>
    row.eachCell({ includeEmpty: true }, (cell) => {
      if (cell.type === ExcelJS.ValueType.Formula)
        formulas.push([cell, cell.formula]);
    }),
  );
  for (const [cell, formula] of formulas)
    cell.value = { formula } as ExcelJS.CellFormulaValue;
}

interface InsertPlan {
  firstRow: number;
  lastRow: number;
  count: number;
}

/** Ekleme noktasi (lastRow+1) ve sonrasindaki satirlar `count` kadar kayar; kalem
 * bolgesini kapsayan ve lastRow'da biten araliklar (SUM(P18:P23)) yeni satirlari da
 * kapsayacak sekilde uzar. */
function insertionMapper({ firstRow, lastRow, count }: InsertPlan): RowMapper {
  const insertAt = lastRow + 1;
  return (row, _abs, end, range) => {
    if (
      end === 'end' &&
      range &&
      row === lastRow &&
      range[0] >= firstRow &&
      range[0] <= lastRow
    ) {
      return row + count;
    }
    return row >= insertAt ? row + count : row;
  };
}

function shiftFormulas(ws: ExcelJS.Worksheet, mapRow: RowMapper): void {
  ws.eachRow({ includeEmpty: true }, (row) =>
    row.eachCell({ includeEmpty: true }, (cell) => {
      if (cell.type !== ExcelJS.ValueType.Formula) return;
      cell.value = {
        formula: mapFormulaRows(cell.formula, ws.name, mapRow),
      } as ExcelJS.CellFormulaValue;
    }),
  );
}

interface MergeModel {
  top: number;
  left: number;
  bottom: number;
  right: number;
}

function readMerges(ws: ExcelJS.Worksheet): MergeModel[] {
  const merges = (
    ws as unknown as { _merges: Record<string, { model: MergeModel }> }
  )._merges;
  return Object.values(merges).map(({ model }) => ({ ...model }));
}

/** Son kalem satirinin bicimini (stil, yukseklik, formul, birlesik hucre) yeni satirlara
 * kopyalar. Formuldeki goreli satirlar Excel'deki kopyala-yapistir gibi kayar. */
function copyTemplateRow(
  ws: ExcelJS.Worksheet,
  plan: InsertPlan,
  template: {
    height?: number;
    cells: {
      col: number;
      style: Partial<ExcelJS.Style>;
      formula: string | null;
    }[];
  },
): void {
  for (let i = 0; i < plan.count; i++) {
    const rowNumber = plan.lastRow + 1 + i;
    const row = ws.getRow(rowNumber);
    if (template.height) row.height = template.height;
    const offset = rowNumber - plan.lastRow;
    for (const cell of template.cells) {
      const target = row.getCell(cell.col);
      target.style = structuredClone(cell.style);
      if (cell.formula) {
        target.value = {
          formula: mapFormulaRows(cell.formula, ws.name, (r, abs) =>
            abs ? r : r + offset,
          ),
        } as ExcelJS.CellFormulaValue;
      }
    }
  }
}

function snapshotRow(ws: ExcelJS.Worksheet, rowNumber: number) {
  const row = ws.getRow(rowNumber);
  const cells: {
    col: number;
    style: Partial<ExcelJS.Style>;
    formula: string | null;
  }[] = [];
  row.eachCell({ includeEmpty: true }, (cell, col) => {
    cells.push({
      col,
      style: structuredClone(cell.style),
      formula: cell.type === ExcelJS.ValueType.Formula ? cell.formula : null,
    });
  });
  return { height: row.height, cells };
}

function shiftImages(ws: ExcelJS.Worksheet, plan: InsertPlan): void {
  const insertAtNative = plan.lastRow; // 0-based karsiligi: lastRow+1 (1-based)
  for (const image of ws.getImages()) {
    const { tl, br } = image.range;
    if (tl.nativeRow >= insertAtNative) {
      tl.nativeRow += plan.count;
      if (br) br.nativeRow += plan.count;
    }
  }
}

function shiftPrintArea(ws: ExcelJS.Worksheet, mapRow: RowMapper): void {
  const area = ws.pageSetup.printArea;
  if (area) ws.pageSetup.printArea = mapFormulaRows(area, ws.name, mapRow);
}

/** Kalem bolgesinin (firstRow..lastRow) sonuna `count` satir ekler. */
export function insertItemRows(ws: ExcelJS.Worksheet, plan: InsertPlan): void {
  if (plan.count <= 0) return;
  const mapRow = insertionMapper(plan);
  const template = snapshotRow(ws, plan.lastRow);
  const merges = readMerges(ws);
  for (const m of merges) ws.unMergeCells(m.top, m.left, m.bottom, m.right);

  shiftFormulas(ws, mapRow);
  ws.spliceRows(
    plan.lastRow + 1,
    0,
    ...Array.from({ length: plan.count }, () => []),
  );
  copyTemplateRow(ws, plan, template);

  const shift = (row: number) => (row > plan.lastRow ? row + plan.count : row);
  for (const m of merges) {
    ws.mergeCells(shift(m.top), m.left, shift(m.bottom), m.right);
    if (m.top === plan.lastRow && m.bottom === plan.lastRow) {
      for (let i = 1; i <= plan.count; i++) {
        ws.mergeCells(plan.lastRow + i, m.left, plan.lastRow + i, m.right);
      }
    }
  }
  shiftImages(ws, plan);
  shiftPrintArea(ws, mapRow);
}
