import { describe, expect, it } from 'vitest';
import { CreateQuoteSchema } from './dto/quote.dto';
import { QuoteSpreadsheetSchema } from './dto/quote-spreadsheet.dto';
import {
  assertSpreadsheetUpdateAllowed,
  spreadsheetQuoteData,
  spreadsheetRevisionItems,
} from './quote-spreadsheet.util';

const sheet = {
  sourceName: 'Fiyatlar',
  sheetName: 'Sayfa1',
  rowCount: 2,
  colCount: 2,
  colWidths: [120, 80],
  hiddenCols: [] as number[],
  cells: [
    [0, 0, 'Urun'],
    [1, 1, '10'],
  ] as [number, number, string][],
};
const totals = {
  manualSubtotal: 100,
  manualVatAmount: 20,
  manualCurrency: 'TRY' as const,
};

const baseCreate = {
  accountId: '6f1c1f62-0c1a-4f7a-9d6a-1f5b8a1e2c3d',
  senderId: '7a2d2f73-1d2b-4a8b-8e7b-2a6c9b2f3d4e',
  quoteDate: '2026-12-01',
};

describe('QuoteSpreadsheetSchema', () => {
  it('accepts a valid sheet', () => {
    expect(QuoteSpreadsheetSchema.safeParse(sheet).success).toBe(true);
  });

  it('rejects hiding every column', () => {
    expect(
      QuoteSpreadsheetSchema.safeParse({ ...sheet, hiddenCols: [0, 1] })
        .success,
    ).toBe(false);
  });

  it('rejects cells outside the bounds and mismatched widths', () => {
    expect(
      QuoteSpreadsheetSchema.safeParse({ ...sheet, cells: [[5, 0, 'x']] })
        .success,
    ).toBe(false);
    expect(
      QuoteSpreadsheetSchema.safeParse({ ...sheet, colWidths: [120] }).success,
    ).toBe(false);
  });
});

describe('CreateQuoteSchema spreadsheet mode', () => {
  it('accepts a spreadsheet quote without items', () => {
    const result = CreateQuoteSchema.safeParse({
      ...baseCreate,
      spreadsheetInput: { spreadsheet: sheet, totals },
    });
    expect(result.success).toBe(true);
  });

  it('still requires items when no spreadsheet is given', () => {
    expect(CreateQuoteSchema.safeParse(baseCreate).success).toBe(false);
  });
});

describe('quote spreadsheet helpers', () => {
  it('maps the input onto MANUAL_TOTAL fields', () => {
    const data = spreadsheetQuoteData({ spreadsheet: sheet, totals });
    expect(data.itemsEntryMode).toBe('MANUAL_TOTAL');
    expect(data.manualSubtotal).toBe(100);
    expect(data.groupItemsByProduct).toBe(false);
  });

  it('rejects switching modes on update', () => {
    expect(() =>
      assertSpreadsheetUpdateAllowed(
        { itemsSpreadsheet: null },
        { spreadsheetInput: {} },
      ),
    ).toThrow();
    expect(() =>
      assertSpreadsheetUpdateAllowed(
        { itemsSpreadsheet: sheet },
        { items: [] },
      ),
    ).toThrow();
    expect(() =>
      assertSpreadsheetUpdateAllowed(
        { itemsSpreadsheet: sheet },
        { spreadsheetInput: {} },
      ),
    ).not.toThrow();
  });

  it('stores the old total as a single virtual revision line', () => {
    const [line] = spreadsheetRevisionItems({
      manualSubtotal: 100,
      manualVatAmount: 20,
      manualCurrency: 'TRY',
      quoteCurrency: 'TRY',
    });
    expect(line.unitPrice).toBe(100);
    expect(line.vatPct).toBe(20);
  });
});
