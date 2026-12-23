import { Module } from '@nestjs/common';
import { WarehouseLayoutsController } from './warehouse-layouts.controller';
import { WarehouseLayoutsService } from './warehouse-layouts.service';
import { WarehouseLocationsService } from './warehouse-locations.service';
import { WarehouseProductsService } from './warehouse-products.service';
import { WarehousesController } from './warehouses.controller';
import { WarehousesService } from './warehouses.service';

@Module({
  controllers: [WarehousesController, WarehouseLayoutsController],
  providers: [
    WarehousesService,
    WarehouseLayoutsService,
    WarehouseLocationsService,
    WarehouseProductsService,
  ],
  exports: [WarehousesService],
})
export class WarehousesModule {}
