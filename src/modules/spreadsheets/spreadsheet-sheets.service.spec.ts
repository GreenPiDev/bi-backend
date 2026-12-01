import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TenantContext } from '../../core/tenant/tenant-context';
import {
  nextSheetName,
  SpreadsheetSheetsService,
} from './spreadsheet-sheets.service';

const SPREADSHEET_ID = '11111111-1111-4111-8111-111111111111';

function runInTenant<T>(fn: () => Promise<T>): Promise<T> {
  return TenantContext.run(
    { tenantId: 'tenant-1', userId: 'user-1', roleIds: [] },
    fn,
  );
}

function setup(sheets: { name: string; ordinal: number }[] | null) {
  const prisma = {
    spreadsheet: {
      findFirst: vi
        .fn()
        .mockResolvedValue(
          sheets ? { id: SPREADSHEET_ID, name: 'Bütçe', sheets } : null,
        ),
      update: vi.fn().mockResolvedValue({}),
    },
    spreadsheetSheet: {
      create: vi.fn(({ data }: { data: { name: string; ordinal: number } }) =>
        Promise.resolve({ id: 'sheet-new', ...data }),
      ),
    },
  };
  const audit = { log: vi.fn() };
  const realtime = { emitToTenant: vi.fn() };
  const service = new SpreadsheetSheetsService(
    prisma as never,
    audit as never,
    realtime as never,
  );
  return { service, prisma, audit, realtime };
}

describe('nextSheetName', () => {
  it('uses count + 1 and skips taken names', () => {
    expect(nextSheetName(['Sayfa1'])).toBe('Sayfa2');
    expect(nextSheetName(['Sayfa1', 'SAYFA3'])).toBe('Sayfa4');
    expect(nextSheetName([])).toBe('Sayfa1');
  });
});

describe('SpreadsheetSheetsService.addSheet', () => {
  beforeEach(() => vi.clearAllMocks());

  it('adds an empty sheet after the last one, audits and broadcasts', async () => {
    const { service, prisma, audit, realtime } = setup([
      { name: 'Sayfa1', ordinal: 0 },
    ]);
    const sheet = await runInTenant(() => service.addSheet(SPREADSHEET_ID, {}));
    expect(sheet).toMatchObject({ name: 'Sayfa2', ordinal: 1, rowCount: 0 });
    expect(prisma.spreadsheetSheet.create).toHaveBeenCalledWith({
      data: {
        spreadsheetId: SPREADSHEET_ID,
        name: 'Sayfa2',
        ordinal: 1,
        rowCount: 0,
        colCount: 0,
      },
    });
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'SPREADSHEET_SHEET_ADDED' }),
    );
    expect(realtime.emitToTenant).toHaveBeenCalledWith(
      'tenant-1',
      'spreadsheets.sheets.updated',
      { spreadsheetId: SPREADSHEET_ID },
    );
  });

  it('rejects a duplicate name case-insensitively', async () => {
    const { service } = setup([{ name: 'Özet', ordinal: 0 }]);
    await expect(
      runInTenant(() => service.addSheet(SPREADSHEET_ID, { name: 'özet' })),
    ).rejects.toMatchObject({ code: 'SPREADSHEET_SHEET_NAME_TAKEN' });
  });

  it('404s for a spreadsheet not visible to this tenant', async () => {
    const { service } = setup(null);
    await expect(
      runInTenant(() => service.addSheet(SPREADSHEET_ID, {})),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
