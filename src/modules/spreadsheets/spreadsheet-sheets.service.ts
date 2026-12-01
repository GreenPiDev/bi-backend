import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { AppException } from '../../core/errors/app.exception';
import {
  TENANT_PRISMA,
  type TenantPrismaClient,
} from '../../core/prisma/tenant-prisma.token';
import { RealtimeService } from '../../core/realtime/realtime.service';
import { TenantContext } from '../../core/tenant/tenant-context';
import { AuditService } from '../audit/audit.service';
import type { AddSpreadsheetSheetDto } from './dto/spreadsheet.dto';
import type { SpreadsheetSheetView } from './spreadsheet.types';
import {
  MAX_SHEETS_PER_SPREADSHEET,
  SPREADSHEET_AUDIT_ENTITY,
  SPREADSHEET_SHEETS_UPDATED_EVENT,
} from './spreadsheets.constants';

/** "SayfaN" - mevcut adlarla cakismayan ilk N (sayfa sayisi + 1'den baslar). */
export function nextSheetName(existing: string[]): string {
  const taken = new Set(existing.map((n) => n.toLocaleLowerCase('tr-TR')));
  let n = existing.length + 1;
  while (taken.has(`sayfa${n}`)) n++;
  return `Sayfa${n}`;
}

/** Tabloya sayfa ekleme. Aninda kaydedilir ve tablo acik olan herkese yansir. */
@Injectable()
export class SpreadsheetSheetsService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly prisma: TenantPrismaClient,
    private readonly audit: AuditService,
    private readonly realtime: RealtimeService,
  ) {}

  async addSheet(
    id: string,
    dto: AddSpreadsheetSheetDto,
  ): Promise<SpreadsheetSheetView> {
    // Tenant-scoped findFirst: baska tenant'in tablosu 404.
    const spreadsheet = await this.prisma.spreadsheet.findFirst({
      where: { id },
      include: { sheets: { select: { name: true, ordinal: true } } },
    });
    if (!spreadsheet) {
      throw new AppException(
        'NOT_FOUND',
        'Tablo bulunamadi.',
        HttpStatus.NOT_FOUND,
      );
    }
    const names = spreadsheet.sheets.map((s) => s.name);
    if (names.length >= MAX_SHEETS_PER_SPREADSHEET) {
      throw new AppException(
        'SPREADSHEET_SHEET_LIMIT',
        `Bir tabloda en fazla ${MAX_SHEETS_PER_SPREADSHEET} sayfa olabilir.`,
        HttpStatus.BAD_REQUEST,
      );
    }
    const name = dto.name ?? nextSheetName(names);
    if (
      names.some(
        (n) => n.toLocaleLowerCase('tr-TR') === name.toLocaleLowerCase('tr-TR'),
      )
    ) {
      throw new AppException(
        'SPREADSHEET_SHEET_NAME_TAKEN',
        'Bu adda bir sayfa zaten var.',
        HttpStatus.CONFLICT,
      );
    }
    const ordinal =
      Math.max(-1, ...spreadsheet.sheets.map((s) => s.ordinal)) + 1;
    const { userId, tenantId } = TenantContext.getOrThrow();

    const sheet = await this.prisma.spreadsheetSheet.create({
      data: { spreadsheetId: id, name, ordinal, rowCount: 0, colCount: 0 },
    });
    await this.prisma.spreadsheet.update({
      where: { id },
      data: { updatedById: userId },
    });
    await this.audit.log({
      action: 'SPREADSHEET_SHEET_ADDED',
      entity: SPREADSHEET_AUDIT_ENTITY,
      entityId: id,
      meta: { spreadsheetName: spreadsheet.name, sheetName: name },
    });
    this.realtime.emitToTenant(tenantId, SPREADSHEET_SHEETS_UPDATED_EVENT, {
      spreadsheetId: id,
    });
    return {
      id: sheet.id,
      name: sheet.name,
      ordinal: sheet.ordinal,
      rowCount: 0,
      colCount: 0,
      colWidths: {},
      hiddenCols: [],
    };
  }
}
