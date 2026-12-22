import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ModulePage } from '../../core/decorators/module-page.decorator';
import { RequiresPermission } from '../../core/decorators/requires-permission.decorator';
import { ZodValidationPipe } from '../../core/pipes/zod-validation.pipe';
import {
  CreateProductLocationSchema,
  LocationSearchQuerySchema,
  SaveWarehouseLayoutSchema,
  type CreateProductLocationDto,
  type LocationSearchQueryDto,
  type SaveWarehouseLayoutDto,
} from './dto/warehouse-layout.dto';
import {
  WarehouseLayoutsService,
  type WarehouseMapView,
} from './warehouse-layouts.service';
import {
  WarehouseLocationsService,
  type ProductLocationSearchResult,
} from './warehouse-locations.service';

/** Depo krokisi ve urun konumlari (bkz. docs/VARSAYIMLAR.md V96). */
@ModulePage('warehouses')
@Controller()
export class WarehouseLayoutsController {
  constructor(
    private readonly layouts: WarehouseLayoutsService,
    private readonly locations: WarehouseLocationsService,
  ) {}

  @Get('warehouse-locations/search')
  @RequiresPermission('warehouses', 'VIEW')
  search(
    @Query(new ZodValidationPipe(LocationSearchQuerySchema))
    query: LocationSearchQueryDto,
  ): Promise<ProductLocationSearchResult[]> {
    return this.locations.search(query.q);
  }

  @Get('warehouses/:id/layout')
  @RequiresPermission('warehouses', 'VIEW')
  getMap(@Param('id') id: string): Promise<WarehouseMapView> {
    return this.layouts.getMap(id);
  }

  @Put('warehouses/:id/layout')
  @RequiresPermission('warehouses', 'UPDATE')
  save(
    @Param('id') id: string,
    @Body(new ZodValidationPipe(SaveWarehouseLayoutSchema))
    dto: SaveWarehouseLayoutDto,
  ): Promise<WarehouseMapView> {
    return this.layouts.save(id, dto);
  }

  @Delete('warehouses/:id/layout')
  @RequiresPermission('warehouses', 'UPDATE')
  @HttpCode(204)
  remove(@Param('id') id: string): Promise<void> {
    return this.layouts.remove(id);
  }

  @Post('warehouses/:id/locations')
  @RequiresPermission('warehouses', 'UPDATE')
  createLocation(
    @Param('id') id: string,
    @Body(new ZodValidationPipe(CreateProductLocationSchema))
    dto: CreateProductLocationDto,
  ): Promise<{ id: string }> {
    return this.locations.create(id, dto);
  }

  @Delete('warehouses/:id/locations/:locationId')
  @RequiresPermission('warehouses', 'UPDATE')
  @HttpCode(204)
  removeLocation(
    @Param('id') id: string,
    @Param('locationId') locationId: string,
  ): Promise<void> {
    return this.locations.remove(id, locationId);
  }
}
