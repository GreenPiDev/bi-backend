import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ListQuerySchema,
  type ListQueryDto,
  type PagedResult,
} from '../../core/dto/list-query.dto';
import { ModulePage } from '../../core/decorators/module-page.decorator';
import { RequiresPermission } from '../../core/decorators/requires-permission.decorator';
import { ZodValidationPipe } from '../../core/pipes/zod-validation.pipe';
import {
  CreateProductLocationSchema,
  LocationSearchQuerySchema,
  UpdateProductLocationSchema,
  SaveWarehouseLayoutSchema,
  type CreateProductLocationDto,
  type LocationSearchQueryDto,
  type UpdateProductLocationDto,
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
import {
  WarehouseProductsService,
  type WarehouseProductRow,
} from './warehouse-products.service';

/** Depo krokisi ve urun konumlari (bkz. docs/VARSAYIMLAR.md V96). */
@ModulePage('warehouses')
@Controller()
export class WarehouseLayoutsController {
  constructor(
    private readonly layouts: WarehouseLayoutsService,
    private readonly locations: WarehouseLocationsService,
    private readonly products: WarehouseProductsService,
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

  @Get('warehouses/:id/products')
  @RequiresPermission('warehouses', 'VIEW')
  listProducts(
    @Param('id') id: string,
    @Query(new ZodValidationPipe(ListQuerySchema)) query: ListQueryDto,
  ): Promise<PagedResult<WarehouseProductRow>> {
    return this.products.list(id, query);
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

  @Patch('warehouses/:id/locations/:locationId')
  @RequiresPermission('warehouses', 'UPDATE')
  @HttpCode(204)
  updateLocation(
    @Param('id') id: string,
    @Param('locationId') locationId: string,
    @Body(new ZodValidationPipe(UpdateProductLocationSchema))
    dto: UpdateProductLocationDto,
  ): Promise<void> {
    return this.locations.update(id, locationId, dto);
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
