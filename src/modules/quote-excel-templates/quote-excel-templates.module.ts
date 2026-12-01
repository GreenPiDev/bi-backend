import { Module } from '@nestjs/common';
import { QuoteExcelExportService } from './quote-excel-export.service';
import {
  QuoteExcelExportController,
  QuoteExcelTemplatesController,
} from './quote-excel-templates.controller';
import { QuoteExcelTemplatesService } from './quote-excel-templates.service';

@Module({
  controllers: [QuoteExcelTemplatesController, QuoteExcelExportController],
  providers: [QuoteExcelTemplatesService, QuoteExcelExportService],
  exports: [QuoteExcelTemplatesService],
})
export class QuoteExcelTemplatesModule {}
