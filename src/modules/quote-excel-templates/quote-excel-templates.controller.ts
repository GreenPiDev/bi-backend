import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import {
  CurrentUser,
  type RequestUser,
} from '../../core/decorators/current-user.decorator';
import { ModulePage } from '../../core/decorators/module-page.decorator';
import { RequiresPermission } from '../../core/decorators/requires-permission.decorator';
import type { PagedResult } from '../../core/dto/list-query.dto';
import { AppException } from '../../core/errors/app.exception';
import { ZodValidationPipe } from '../../core/pipes/zod-validation.pipe';
import {
  MAX_TEMPLATE_UPLOAD_BYTES,
  QuoteExcelTemplateNameSchema,
  QuoteExcelTemplateQuerySchema,
  UpdateQuoteExcelTemplateSchema,
  type QuoteExcelTemplateQueryDto,
  type UpdateQuoteExcelTemplateDto,
} from './dto/quote-excel-template.dto';
import { QuoteExcelExportService } from './quote-excel-export.service';
import {
  QuoteExcelTemplatesService,
  type QuoteExcelTemplateDetail,
  type QuoteExcelTemplateSummary,
} from './quote-excel-templates.service';

const XLSX_MIME =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function sendXlsx(res: Response, buffer: Buffer, fileName: string): void {
  res.set({
    'Content-Type': XLSX_MIME,
    'Content-Disposition': `attachment; filename="template.xlsx"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
  });
  res.send(buffer);
}

/** Musteri Excel teklif sablonlari - /teklif-sablonlari ekraninin parcasi, ayni izinler. */
@ModulePage('quote-templates')
@Controller('quote-excel-templates')
export class QuoteExcelTemplatesController {
  constructor(private readonly templates: QuoteExcelTemplatesService) {}

  @Get()
  @RequiresPermission('quote-templates', 'VIEW')
  list(
    @Query(new ZodValidationPipe(QuoteExcelTemplateQuerySchema))
    query: QuoteExcelTemplateQueryDto,
  ): Promise<PagedResult<QuoteExcelTemplateSummary>> {
    return this.templates.list(query);
  }

  @Get(':id')
  @RequiresPermission('quote-templates', 'VIEW')
  getById(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<QuoteExcelTemplateDetail> {
    return this.templates.getById(id);
  }

  @Get(':id/file')
  @RequiresPermission('quote-templates', 'VIEW')
  async download(
    @Param('id', ParseUUIDPipe) id: string,
    @Res() res: Response,
  ): Promise<void> {
    const { buffer, fileName } = await this.templates.downloadOriginal(id);
    sendXlsx(res, buffer, fileName);
  }

  @Post()
  @RequiresPermission('quote-templates', 'CREATE')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_TEMPLATE_UPLOAD_BYTES },
    }),
  )
  create(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body('name') nameRaw: string | undefined,
    @CurrentUser() user: RequestUser,
  ): Promise<QuoteExcelTemplateDetail> {
    if (!file) {
      throw new AppException(
        'FILE_REQUIRED',
        'Dosya yuklenmedi.',
        HttpStatus.BAD_REQUEST,
      );
    }
    const parsedName = QuoteExcelTemplateNameSchema.safeParse(nameRaw ?? '');
    const name = parsedName.success ? parsedName.data : undefined;
    // multer originalname'i latin1 cozer - Turkce karakterli adlar icin UTF-8'e geri cevrilir.
    const originalName = Buffer.from(file.originalname, 'latin1').toString(
      'utf8',
    );
    return this.templates.create(
      { buffer: file.buffer, originalName },
      name,
      user.id,
    );
  }

  @Patch(':id')
  @RequiresPermission('quote-templates', 'UPDATE')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(UpdateQuoteExcelTemplateSchema))
    dto: UpdateQuoteExcelTemplateDto,
  ): Promise<QuoteExcelTemplateDetail> {
    return this.templates.update(id, dto);
  }

  @Delete(':id')
  @RequiresPermission('quote-templates', 'DELETE')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.templates.remove(id);
  }
}

/** Excel sablonlu teklifin doldurulmus .xlsx'i - teklif PDF export'uyla ayni izin. */
@ModulePage('quotes')
@Controller('exports/quote')
export class QuoteExcelExportController {
  constructor(private readonly exporter: QuoteExcelExportService) {}

  @Get(':id/xlsx')
  @RequiresPermission('quotes', 'EXPORT')
  async exportXlsx(
    @Param('id', ParseUUIDPipe) id: string,
    @Res() res: Response,
  ): Promise<void> {
    const { buffer, fileName } = await this.exporter.exportQuote(id);
    sendXlsx(res, buffer, fileName);
  }
}
