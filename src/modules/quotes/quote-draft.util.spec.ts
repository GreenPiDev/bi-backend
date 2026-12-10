import { describe, expect, it } from 'vitest';
import { CreateQuoteSchema, UpdateQuoteSchema } from './dto/quote.dto';
import { assertQuoteHasContent, quoteHasContent } from './quote-draft.util';

const itemized = { itemsEntryMode: 'ITEMIZED', itemsSpreadsheet: null };

const baseCreate = {
  accountId: '3f1f5c2e-8b7a-4c1d-9e2f-1a2b3c4d5e6f',
  senderId: '7a2d2f73-1d2b-4a8b-8e7b-2a6c9b2f3d4e',
  quoteDate: '2026-12-10',
};

describe('quoteHasContent', () => {
  it('is false for an itemized quote without items', () => {
    expect(quoteHasContent(itemized, 0)).toBe(false);
  });

  it('is true when there is at least one item', () => {
    expect(quoteHasContent(itemized, 1)).toBe(true);
  });

  it('treats spreadsheet and manual-total quotes as having content', () => {
    expect(
      quoteHasContent({ itemsEntryMode: 'ITEMIZED', itemsSpreadsheet: {} }, 0),
    ).toBe(true);
    expect(
      quoteHasContent(
        { itemsEntryMode: 'MANUAL_TOTAL', itemsSpreadsheet: null },
        0,
      ),
    ).toBe(true);
  });
});

describe('assertQuoteHasContent', () => {
  it('throws QUOTE_HAS_NO_ITEMS with the given message', () => {
    expect(() => assertQuoteHasContent(itemized, 0, 'bos')).toThrow('bos');
  });

  it('passes when the quote has items', () => {
    expect(() => assertQuoteHasContent(itemized, 2, 'bos')).not.toThrow();
  });
});

describe('draft quote schemas', () => {
  it('rejects an empty create without isDraft', () => {
    expect(CreateQuoteSchema.safeParse(baseCreate).success).toBe(false);
  });

  it('accepts an empty create with isDraft', () => {
    expect(
      CreateQuoteSchema.safeParse({ ...baseCreate, isDraft: true }).success,
    ).toBe(true);
  });

  it('accepts an empty items array on update (service enforces DRAFT)', () => {
    expect(UpdateQuoteSchema.safeParse({ items: [] }).success).toBe(true);
  });
});
