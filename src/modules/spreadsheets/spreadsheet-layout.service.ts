import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  TENANT_PRISMA,
  type TenantPrismaClient,
} from '../../core/prisma/tenant-prisma.token';
import { RealtimeService } from '../../core/realtime/realtime.service';
import { TenantContext } from '../../core/tenant/tenant-context';
import type {
  UpdateColumnWidthsDto,
  UpdateHiddenColumnsDto,
} from './dto/spreadsheet.dto';
import { parseColWidths } from './spreadsheet-col-widths';
import { SPREADSHEET_COLUMNS_UPDATED_EVENT } from './spreadsheets.constants';
import type { SpreadsheetColumnsState } from './spreadsheet.types';
import { SpreadsheetsService } from './spreadsheets.service';

type SheetColumnsPatch = (current: SpreadsheetColumnsState) => {
  data: Prisma.SpreadsheetSheetUpdateInput;
  next: SpreadsheetColumnsState;
};

/**
 * Sutun genislikleri ve gizli sutunlar gibi gorunum ayarlari. Hucre degisikliklerinden
 * farkli olarak taslak/Kaydet akisina girmez ve denetim kaydina yazilmaz (veri degil,
 * gorunum) - aninda kaydedilir ve websocket ile tablo acik olan herkese yansir. Ayni
 * sutunu iki kisi ayni anda degistirirse son yazan kazanir (bkz. docs/VARSAYIMLAR.md
 * V88 eki).
 */
@Injectable()
export class SpreadsheetLayoutService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly prisma: TenantPrismaClient,
    private readonly spreadsheets: SpreadsheetsService,
    private readonly realtime: RealtimeService,
  ) {}

  updateColumnWidths(
    id: string,
    sheetId: string,
    dto: UpdateColumnWidthsDto,
  ): Promise<SpreadsheetColumnsState> {
    return this.patchColumns(id, sheetId, (current) => {
      const colWidths = { ...current.colWidths };
      for (const { col, width } of dto.widths) {
        if (width === null) delete colWidths[String(col)];
        else colWidths[String(col)] = width;
      }
      return {
        data: { colWidths: colWidths as Prisma.InputJsonValue },
        next: { ...current, colWidths },
      };
    });
  }

  updateHiddenColumns(
    id: string,
    sheetId: string,
    dto: UpdateHiddenColumnsDto,
  ): Promise<SpreadsheetColumnsState> {
    return this.patchColumns(id, sheetId, (current) => {
      const hidden = new Set(current.hiddenCols);
      for (const col of dto.cols) {
        if (dto.hidden) hidden.add(col);
        else hidden.delete(col);
      }
      const hiddenCols = [...hidden].sort((a, b) => a - b);
      return { data: { hiddenCols }, next: { ...current, hiddenCols } };
    });
  }

  private async patchColumns(
    id: string,
    sheetId: string,
    patch: SheetColumnsPatch,
  ): Promise<SpreadsheetColumnsState> {
    await this.spreadsheets.assertSheet(id, sheetId);
    const { tenantId, userId } = TenantContext.getOrThrow();

    const state = await this.prisma.$transaction(async (tx) => {
      const sheet = await tx.spreadsheetSheet.findFirst({
        where: { id: sheetId },
        select: { colWidths: true, hiddenCols: true },
      });
      const { data, next } = patch({
        colWidths: parseColWidths(sheet?.colWidths),
        hiddenCols: sheet?.hiddenCols ?? [],
      });
      await tx.spreadsheetSheet.update({ where: { id: sheetId }, data });
      return next;
    });

    this.realtime.emitToTenant(tenantId, SPREADSHEET_COLUMNS_UPDATED_EVENT, {
      spreadsheetId: id,
      sheetId,
      ...state,
      updatedById: userId,
    });
    return state;
  }
}
