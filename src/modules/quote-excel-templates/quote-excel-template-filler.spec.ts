import * as ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { TemplateMappingSchema } from './dto/quote-excel-template.dto';
import { mapFormulaRows } from './excel-row-insert';
import {
  fillQuoteExcelTemplate,
  parseCellInput,
  resolveItemColumns,
  type ItemsSnapshot,
} from './quote-excel-template-filler';
import { buildTemplatePreview } from './quote-excel-template-preview';

/** Kucuk bir teklif formu: A1 firma etiketi/B1 deger, satir 3 baslik, 4-5 kalem
 * (C = A*B formulu, B4:B5 birlesik degil), 6 toplam, 7 not; A4:A5'in yaninda D4:E4
 * birlesik hucre. */
async function buildTemplate(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Form');
  ws.getCell('A1').value = 'FIRMA';
  ws.getCell('A3').value = 'ADET';
  ws.getCell('B3').value = 'FIYAT';
  ws.getCell('C3').value = 'TUTAR';
  ws.getCell('D3').value = 'ACIKLAMA';
  ws.mergeCells('D3:E3');
  for (const row of [4, 5]) {
    ws.getCell(`C${row}`).value = {
      formula: `A${row}*B${row}`,
    } as ExcelJS.CellFormulaValue;
    ws.getCell(`A${row}`).border = { left: { style: 'thin' } };
    ws.mergeCells(`D${row}:E${row}`);
  }
  ws.getCell('C6').value = {
    formula: 'SUM(C4:C5)',
  } as ExcelJS.CellFormulaValue;
  ws.getCell('C7').value = { formula: 'C6*1.2' } as ExcelJS.CellFormulaValue;
  ws.getCell('A8').value = 'NOT';
  return Buffer.from(await wb.xlsx.writeBuffer());
}

const mapping = TemplateMappingSchema.parse({
  sheetName: 'Form',
  fields: [{ row: 0, col: 1, field: 'account.name' }],
  items: {
    headerRow: 2,
    firstRow: 3,
    lastRow: 4,
    columns: [
      { col: 0, label: 'ADET' },
      { col: 1, label: 'FIYAT' },
      { col: 3, label: 'ACIKLAMA' },
    ],
  },
});

function snapshot(rows: string[][]): ItemsSnapshot {
  const header = ['ADET', 'FIYAT', 'ACIKLAMA'];
  const cells: [number, number, string][] = header.map((label, col) => [
    0,
    col,
    label,
  ]);
  rows.forEach((values, i) =>
    values.forEach((value, col) => value && cells.push([i + 1, col, value])),
  );
  return { rowCount: rows.length + 1, colCount: 3, hiddenCols: [], cells };
}

async function fill(rows: string[][], hiddenCols: number[] = []) {
  const buffer = await fillQuoteExcelTemplate(await buildTemplate(), {
    mapping,
    fieldValues: { 'account.name': 'ACME' },
    items: { ...snapshot(rows), hiddenCols },
  });
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  return wb.getWorksheet('Form')!;
}

describe('parseCellInput', () => {
  it('TR ve nokta ondalikli sayilari sayiya cevirir, digerlerini metin birakir', () => {
    expect(parseCellInput('12,5')).toBe(12.5);
    expect(parseCellInput('1.250,75')).toBe(1250.75);
    expect(parseCellInput('1.250')).toBe(1250);
    expect(parseCellInput('3.5')).toBe(3.5);
    expect(parseCellInput('42')).toBe(42);
    expect(parseCellInput('  ')).toBeNull();
    expect(parseCellInput('Mermer 2 cm')).toBe('Mermer 2 cm');
    expect(parseCellInput('%20')).toBe('%20');
  });
});

describe('mapFormulaRows', () => {
  it('string sabitlerine, fonksiyon adlarina ve baska sayfa referanslarina dokunmaz', () => {
    const shifted = mapFormulaRows(
      'IF(A5>0,"A5",LOG10(B6))+Diger!A9+\'Form\'!A9',
      'Form',
      (row) => row + 10,
    );
    expect(shifted).toBe('IF(A15>0,"A5",LOG10(B16))+Diger!A9+\'Form\'!A19');
  });
});

describe('resolveItemColumns', () => {
  it('once baslik etiketiyle (Turkce buyuk harf duyarsiz), sonra sirayla esler', () => {
    const snap = snapshot([]);
    snap.cells[0] = [0, 0, 'aciklama'];
    expect(resolveItemColumns(mapping.items!, snap)).toEqual([3, 1, 3]);
  });
});

describe('fillQuoteExcelTemplate', () => {
  it('kapasite icinde: alanlari ve kalemleri yazar, formul/toplamlari korur', async () => {
    const ws = await fill([['2', '10,5', 'Mutfak']]);
    expect(ws.getCell('B1').value).toBe('ACME');
    expect(ws.getCell('A4').value).toBe(2);
    expect(ws.getCell('B4').value).toBe(10.5);
    expect(ws.getCell('D4').value).toBe('Mutfak');
    expect(ws.getCell('A5').value).toBeNull();
    expect(ws.getCell('C6').formula).toBe('SUM(C4:C5)');
    expect(ws.getCell('A8').value).toBe('NOT');
  });

  it('kapasiteyi asinca satir ekler; formul, birlesik hucre, stil ve toplam araligi kayar', async () => {
    const ws = await fill([
      ['1', '1', 'a'],
      ['2', '2', 'b'],
      ['3', '3', 'c'],
      ['4', '4', 'd'],
    ]);
    expect(ws.getCell('A7').value).toBe(4);
    expect(ws.getCell('C6').formula).toBe('A6*B6');
    expect(ws.getCell('C7').formula).toBe('A7*B7');
    expect(ws.getCell('C8').formula).toBe('SUM(C4:C7)');
    expect(ws.getCell('C9').formula).toBe('C8*1.2');
    expect(ws.getCell('A10').value).toBe('NOT');
    expect(ws.getCell('A7').border?.left?.style).toBe('thin');
    expect(ws.getCell('D7').isMerged).toBe(true);
    expect(ws.getCell('E7').master.address).toBe('D7');
  });

  it('teklifte gizlenen sutunu sablona yazmaz (temizler)', async () => {
    const ws = await fill([['2', '10', 'Gizli not']], [2]);
    expect(ws.getCell('D4').value).toBeNull();
    expect(ws.getCell('A4').value).toBe(2);
  });
});

describe('buildTemplatePreview', () => {
  it('birlesik hucreleri tek hucre olarak, formulleri isaretli dondurur', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await buildTemplate()) as unknown as ArrayBuffer);
    const [sheet] = buildTemplatePreview(wb).sheets;
    expect(sheet.name).toBe('Form');
    expect(sheet.merges).toContainEqual([2, 3, 2, 4]);
    const formulaCell = sheet.cells.find(([r, c]) => r === 3 && c === 2);
    expect(formulaCell?.[2]).toBe('=A4*B4');
    expect(sheet.cells.some(([r, c]) => r === 2 && c === 4)).toBe(false);
  });
});
