import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { AppException } from '../../core/errors/app.exception';
import {
  TENANT_PRISMA,
  type TenantPrismaClient,
} from '../../core/prisma/tenant-prisma.token';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { buildQuotePdfFilename } from '../exports/quote-pdf-filename';
import type { TemplateMapping } from './dto/quote-excel-template.dto';
import { fieldValuesFromQuote } from './quote-excel-field-values';
import {
  fillQuoteExcelTemplate,
  type ItemsSnapshot,
} from './quote-excel-template-filler';
import { streamToBuffer } from './quote-excel-templates.service';

/** Excel sablonlu bir teklifin, sablonun orijinal dosyasi doldurularak indirilmesi. */
@Injectable()
export class QuoteExcelExportService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly prisma: TenantPrismaClient,
    private readonly storage: R2StorageService,
  ) {}

  async exportQuote(
    quoteId: string,
  ): Promise<{ buffer: Buffer; fileName: string }> {
    const quote = await this.prisma.quote.findFirst({
      where: { id: quoteId },
      include: { account: true, contact: true, excelTemplate: true },
    });
    if (!quote) {
      throw new AppException(
        'QUOTE_NOT_FOUND',
        'Teklif bulunamadi.',
        HttpStatus.NOT_FOUND,
      );
    }
    // Sablon sonradan silinmis (soft-delete) olsa bile include onu getirir - bu
    // teklifler indirilmeye devam eder.
    const template = quote.excelTemplate;
    if (!template) {
      throw new AppException(
        'QUOTE_HAS_NO_EXCEL_TEMPLATE',
        'Bu teklif bir Excel sablonuyla olusturulmadi.',
        HttpStatus.BAD_REQUEST,
      );
    }

    const senderId = quote.senderId ?? quote.createdById;
    const sender = await this.prisma.user.findFirst({
      where: { id: senderId },
      select: { name: true },
    });
    const file = await streamToBuffer(
      await this.storage.download(template.fileKey),
    );
    const buffer = await fillQuoteExcelTemplate(file, {
      mapping: template.mapping as unknown as TemplateMapping,
      fieldValues: fieldValuesFromQuote(quote, sender?.name ?? null),
      items:
        (quote.itemsSpreadsheet as unknown as ItemsSnapshot | null) ?? null,
    });
    return {
      buffer,
      fileName: `${buildQuotePdfFilename(quote.quoteNumber, quote.account.name)}.xlsx`,
    };
  }
}
