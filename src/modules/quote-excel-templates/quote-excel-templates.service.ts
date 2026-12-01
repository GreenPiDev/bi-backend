import { randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Prisma, QuoteExcelTemplate } from '@prisma/client';
import { findIdsByTurkishSearch } from '../../core/db/turkish-search';
import { parseSort, type PagedResult } from '../../core/dto/list-query.dto';
import { AppException } from '../../core/errors/app.exception';
import {
  TENANT_PRISMA,
  type TenantPrismaClient,
} from '../../core/prisma/tenant-prisma.token';
import {
  R2StorageService,
  type DownloadedFile,
} from '../../core/storage/r2-storage.service';
import { TenantContext } from '../../core/tenant/tenant-context';
import { AuditService } from '../audit/audit.service';
import type {
  QuoteExcelTemplateQueryDto,
  TemplateMapping,
  UpdateQuoteExcelTemplateDto,
} from './dto/quote-excel-template.dto';
import {
  buildTemplatePreview,
  loadTemplateWorkbook,
  type TemplatePreview,
} from './quote-excel-template-preview';
import { assertMappingFitsPreview } from './quote-excel-template-mapping';

const SORTABLE_FIELDS = ['name', 'createdAt'] as const;
const XLSX_MIME =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export type QuoteExcelTemplateSummary = Omit<
  QuoteExcelTemplate,
  'preview' | 'mapping' | 'fileKey' | 'tenantId' | 'deletedAt'
> & { hasItems: boolean };

export interface QuoteExcelTemplateDetail extends QuoteExcelTemplateSummary {
  preview: TemplatePreview;
  mapping: TemplateMapping;
}

function toSummary(template: QuoteExcelTemplate): QuoteExcelTemplateSummary {
  const { id, name, originalFileName, createdById, createdAt, updatedAt } =
    template;
  const mapping = template.mapping as unknown as TemplateMapping;
  return {
    id,
    name,
    originalFileName,
    createdById,
    createdAt,
    updatedAt,
    hasItems: mapping.items !== null,
  };
}

function toDetail(template: QuoteExcelTemplate): QuoteExcelTemplateDetail {
  return {
    ...toSummary(template),
    preview: template.preview as unknown as TemplatePreview,
    mapping: template.mapping as unknown as TemplateMapping,
  };
}

/** Musteri Excel teklif sablonlari (bkz. schema.prisma QuoteExcelTemplate, V92). */
@Injectable()
export class QuoteExcelTemplatesService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly prisma: TenantPrismaClient,
    private readonly storage: R2StorageService,
    private readonly audit: AuditService,
  ) {}

  async list(
    query: QuoteExcelTemplateQueryDto,
  ): Promise<PagedResult<QuoteExcelTemplateSummary>> {
    const { page, pageSize, q } = query;
    const { field, direction } = parseSort(query.sort, SORTABLE_FIELDS, {
      field: 'name',
      direction: 'asc',
    });
    const matchingIds = q
      ? await findIdsByTurkishSearch(
          this.prisma,
          'crm_quote_excel_templates',
          ['name'],
          q,
        )
      : null;
    const where = matchingIds ? { id: { in: matchingIds } } : {};
    const [data, total] = await Promise.all([
      this.prisma.quoteExcelTemplate.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        orderBy: { [field]: direction },
      }),
      this.prisma.quoteExcelTemplate.count({ where }),
    ]);
    return {
      data: data.map(toSummary),
      meta: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) },
    };
  }

  async getById(id: string): Promise<QuoteExcelTemplateDetail> {
    return toDetail(await this.findOrThrow(id));
  }

  async findOrThrow(id: string): Promise<QuoteExcelTemplate> {
    const template = await this.prisma.quoteExcelTemplate.findFirst({
      where: { id },
    });
    if (!template) {
      throw new AppException(
        'QUOTE_EXCEL_TEMPLATE_NOT_FOUND',
        'Excel sablonu bulunamadi.',
        HttpStatus.NOT_FOUND,
      );
    }
    return template;
  }

  /** Dosya hic degistirilmeden R2'ye yazilir; esleme bos baslar (esleme ekraninda yapilir). */
  async create(
    file: { buffer: Buffer; originalName: string },
    name: string | undefined,
    userId: string,
  ): Promise<QuoteExcelTemplateDetail> {
    const { tenantId } = TenantContext.getOrThrow();
    const preview = buildTemplatePreview(
      await loadTemplateWorkbook(file.buffer),
    );
    const id = randomUUID();
    const env =
      process.env.NODE_ENV === 'production' ? 'production' : 'development';
    const fileKey = `PILENS/${env}/${tenantId}/quote-excel-templates/${id}.xlsx`;
    await this.storage.upload(fileKey, file.buffer, XLSX_MIME);

    const mapping: TemplateMapping = {
      sheetName: preview.sheets[0].name,
      fields: [],
      items: null,
    };
    const template = await this.prisma.quoteExcelTemplate.create({
      data: {
        id,
        tenantId,
        name: name ?? file.originalName.replace(/\.xlsx$/i, ''),
        originalFileName: file.originalName,
        fileKey,
        preview: preview as unknown as Prisma.InputJsonValue,
        mapping: mapping as unknown as Prisma.InputJsonValue,
        createdById: userId,
      },
    });
    await this.audit.log({
      action: 'CREATE',
      entity: 'QuoteExcelTemplate',
      entityId: id,
      meta: { name: template.name },
    });
    return toDetail(template);
  }

  async update(
    id: string,
    dto: UpdateQuoteExcelTemplateDto,
  ): Promise<QuoteExcelTemplateDetail> {
    const existing = await this.findOrThrow(id);
    if (dto.mapping) {
      assertMappingFitsPreview(
        dto.mapping,
        existing.preview as unknown as TemplatePreview,
      );
    }
    const updated = await this.prisma.quoteExcelTemplate.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        ...(dto.mapping
          ? { mapping: dto.mapping as unknown as Prisma.InputJsonValue }
          : {}),
      },
    });
    await this.audit.log({
      action: 'UPDATE',
      entity: 'QuoteExcelTemplate',
      entityId: id,
      meta: {
        nameChanged: dto.name !== undefined,
        mappingChanged: dto.mapping !== undefined,
      },
    });
    return toDetail(updated);
  }

  /** Soft-delete: dosya R2'de kalir, bu sablonla olusmus teklifler indirilmeye devam eder. */
  async remove(id: string): Promise<void> {
    await this.findOrThrow(id);
    await this.prisma.quoteExcelTemplate.delete({ where: { id } });
    await this.audit.log({
      action: 'DELETE',
      entity: 'QuoteExcelTemplate',
      entityId: id,
      meta: {},
    });
  }

  async downloadOriginal(
    id: string,
  ): Promise<{ buffer: Buffer; fileName: string }> {
    const template = await this.findOrThrow(id);
    const file = await this.storage.download(template.fileKey);
    return {
      buffer: await streamToBuffer(file),
      fileName: template.originalFileName,
    };
  }
}

/** R2StorageService.download'in dondurdugu govdeyi Buffer'a toplar. */
export async function streamToBuffer(file: DownloadedFile): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of file.body)
    chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks);
}
