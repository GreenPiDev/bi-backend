import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AppException } from '../../core/errors/app.exception';
import {
  TENANT_PRISMA,
  type TenantPrismaClient,
} from '../../core/prisma/tenant-prisma.token';
import { TenantContext } from '../../core/tenant/tenant-context';
import { AuditService } from '../audit/audit.service';
import type {
  SaveWarehouseLayoutDto,
  WarehouseLayoutModel,
} from './dto/warehouse-layout.dto';
import { slotExists, storageElementsById } from './warehouse-layout.util';
import { WarehousesService } from './warehouses.service';

export interface MapLocationView {
  id: string;
  productId: string;
  productName: string;
  sku: string | null;
  unit: string;
  /** Bu gozdeki miktar; girilmemisse null (V97). */
  quantity: number | null;
  /** Urunun bu depodaki toplam stogu. */
  stockQuantity: number;
  elementId: string;
  level: number;
  bay: number;
}

export interface WarehouseMapView {
  warehouseId: string;
  warehouseName: string;
  /** Kroki henuz cizilmemisse 0. */
  version: number;
  model: WarehouseLayoutModel | null;
  locations: MapLocationView[];
}

function layoutConflict(): AppException {
  return new AppException(
    'WAREHOUSE_LAYOUT_CONFLICT',
    'Bu kroki siz düzenlerken başka biri tarafından değiştirildi. Sayfayı yenileyip tekrar deneyin.',
    HttpStatus.CONFLICT,
  );
}

@Injectable()
export class WarehouseLayoutsService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly prisma: TenantPrismaClient,
    private readonly audit: AuditService,
    private readonly warehouses: WarehousesService,
  ) {}

  async getMap(warehouseId: string): Promise<WarehouseMapView> {
    const warehouse = await this.warehouses.getById(warehouseId);
    const layout = await this.prisma.warehouseLayout.findFirst({
      where: { warehouseId },
    });
    const model = (layout?.model ?? null) as WarehouseLayoutModel | null;
    return {
      warehouseId,
      warehouseName: warehouse.name,
      version: layout?.version ?? 0,
      model,
      locations: model ? await this.listLocations(warehouseId, model) : [],
    };
  }

  private async listLocations(
    warehouseId: string,
    model: WarehouseLayoutModel,
  ): Promise<MapLocationView[]> {
    const rows = await this.prisma.warehouseProductLocation.findMany({
      where: { warehouseId, product: { deletedAt: null } },
      include: {
        product: {
          select: {
            name: true,
            sku: true,
            unit: true,
            stockItems: { where: { warehouseId }, select: { quantity: true } },
          },
        },
      },
      orderBy: { product: { name: 'asc' } },
    });
    const elements = storageElementsById(model);
    return rows
      .filter((row) => slotExists(elements, row))
      .map((row) => ({
        id: row.id,
        productId: row.productId,
        productName: row.product.name,
        sku: row.product.sku,
        unit: row.product.unit,
        quantity: row.quantity?.toNumber() ?? null,
        stockQuantity: row.product.stockItems[0]?.quantity.toNumber() ?? 0,
        elementId: row.elementId,
        level: row.level,
        bay: row.bay,
      }));
  }

  async save(
    warehouseId: string,
    dto: SaveWarehouseLayoutDto,
  ): Promise<WarehouseMapView> {
    await this.warehouses.getById(warehouseId);
    try {
      await this.prisma.$transaction(async (tx) => {
        const elements = storageElementsById(dto.model);
        const locations = await tx.warehouseProductLocation.findMany({
          where: { warehouseId },
          include: { product: { select: { name: true, deletedAt: true } } },
        });
        const orphans = locations.filter((row) => !slotExists(elements, row));
        const visible = orphans.filter((row) => !row.product.deletedAt);
        if (visible.length > 0 && !dto.force) {
          throw new AppException(
            'WAREHOUSE_LAYOUT_REMOVES_LOCATIONS',
            'Kaldırdığınız raf, kat veya gözlerde kayıtlı ürünler var.',
            HttpStatus.CONFLICT,
            {
              count: visible.length,
              products: [
                ...new Set(visible.map((row) => row.product.name)),
              ].slice(0, 5),
            },
          );
        }

        const { userId } = TenantContext.getOrThrow();
        const model = dto.model as unknown as Prisma.InputJsonValue;
        if (dto.baseVersion === 0) {
          // Es zamanli ilk kayit warehouseId unique kisitina takilir (P2002 -> 409).
          await tx.warehouseLayout.create({
            data: { warehouseId, model, updatedById: userId } as never,
          });
        } else {
          const { count } = await tx.warehouseLayout.updateMany({
            where: { warehouseId, version: dto.baseVersion },
            data: { model, version: { increment: 1 }, updatedById: userId },
          });
          if (count === 0) throw layoutConflict();
        }
        if (orphans.length > 0) {
          await tx.warehouseProductLocation.deleteMany({
            where: { id: { in: orphans.map((row) => row.id) } },
          });
        }
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw layoutConflict();
      }
      throw error;
    }
    await this.audit.log({
      action: 'UPDATE',
      entity: 'WarehouseLayout',
      entityId: warehouseId,
      meta: { elementCount: dto.model.elements.length },
    });
    return this.getMap(warehouseId);
  }

  /** Krokiyi ve ona bagli urun konumlarini siler; stok miktarlarina dokunmaz. */
  async remove(warehouseId: string): Promise<void> {
    const warehouse = await this.warehouses.getById(warehouseId);
    const locationCount = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.warehouseLayout.deleteMany({
        where: { warehouseId },
      });
      if (count === 0) {
        throw new AppException(
          'NOT_FOUND',
          'Bu deponun krokisi bulunamadı.',
          HttpStatus.NOT_FOUND,
        );
      }
      const locations = await tx.warehouseProductLocation.deleteMany({
        where: { warehouseId },
      });
      return locations.count;
    });
    await this.audit.log({
      action: 'DELETE',
      entity: 'WarehouseLayout',
      entityId: warehouseId,
      meta: { warehouse: warehouse.name, locationCount },
    });
  }
}
