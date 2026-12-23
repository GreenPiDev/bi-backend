import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { findIdsByTurkishSearch } from '../../core/db/turkish-search';
import { AppException } from '../../core/errors/app.exception';
import {
  TENANT_PRISMA,
  type TenantPrismaClient,
} from '../../core/prisma/tenant-prisma.token';
import { TenantContext } from '../../core/tenant/tenant-context';
import { AuditService } from '../audit/audit.service';
import type {
  CreateProductLocationDto,
  UpdateProductLocationDto,
  WarehouseLayoutModel,
} from './dto/warehouse-layout.dto';
import {
  assertFitsInStock,
  runLocationWrite,
} from './warehouse-location-capacity';
import {
  slotExists,
  storageElementsById,
  type StorageElement,
} from './warehouse-layout.util';
import { WarehousesService } from './warehouses.service';

const SEARCH_LIMIT = 20;

export interface ProductLocationView {
  elementId: string;
  elementCode: string;
  elementType: StorageElement['type'];
  level: number;
  bay: number;
  /** Bu gozdeki miktar; girilmemisse null. */
  quantity: number | null;
}

export interface ProductLocationSearchResult {
  productId: string;
  productName: string;
  sku: string | null;
  unit: string;
  /** Stogu ya da kayitli yeri olan depolar; yeri girilmemisse `locations` bos. */
  warehouses: {
    warehouseId: string;
    warehouseName: string;
    quantity: number;
    locations: ProductLocationView[];
  }[];
}

@Injectable()
export class WarehouseLocationsService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly prisma: TenantPrismaClient,
    private readonly audit: AuditService,
    private readonly warehouses: WarehousesService,
  ) {}

  async create(
    warehouseId: string,
    dto: CreateProductLocationDto,
  ): Promise<{ id: string }> {
    const warehouse = await this.warehouses.getById(warehouseId);
    const elements = (await this.loadElements([warehouseId])).get(warehouseId);
    if (!elements || !slotExists(elements, dto)) {
      throw new AppException(
        'WAREHOUSE_SLOT_NOT_FOUND',
        'Bu raf, kat veya göz krokide bulunamadı. Kroki değişmiş olabilir, sayfayı yenileyin.',
        HttpStatus.BAD_REQUEST,
      );
    }
    const product = await this.prisma.product.findFirst({
      where: { id: dto.productId },
      select: { id: true, name: true, unit: true },
    });
    if (!product) {
      throw new AppException(
        'NOT_FOUND',
        'Ürün bulunamadı.',
        HttpStatus.NOT_FOUND,
      );
    }
    try {
      const { userId } = TenantContext.getOrThrow();
      const location = await runLocationWrite(this.prisma, async (tx) => {
        if (dto.quantity !== null) {
          await assertFitsInStock(tx, {
            warehouseId,
            productId: product.id,
            quantity: dto.quantity,
            unit: product.unit,
          });
        }
        return tx.warehouseProductLocation.create({
          data: { ...dto, warehouseId, createdById: userId } as never,
        });
      });
      await this.audit.log({
        action: 'CREATE',
        entity: 'WarehouseProductLocation',
        entityId: location.id,
        meta: {
          warehouse: warehouse.name,
          product: product.name,
          shelf: elements.get(dto.elementId)?.code,
          level: dto.level,
          quantity: dto.quantity,
          bay: dto.bay,
        },
      });
      return { id: location.id };
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new AppException(
          'PRODUCT_LOCATION_ALREADY_EXISTS',
          'Bu ürün zaten bu gözde kayıtlı.',
          HttpStatus.CONFLICT,
        );
      }
      throw error;
    }
  }

  /** Changes how much of the product sits in one slot. */
  async update(
    warehouseId: string,
    locationId: string,
    dto: UpdateProductLocationDto,
  ): Promise<void> {
    const before = await runLocationWrite(this.prisma, async (tx) => {
      const location = await tx.warehouseProductLocation.findFirst({
        where: { id: locationId, warehouseId },
        include: { product: { select: { unit: true } } },
      });
      if (!location) {
        throw new AppException(
          'NOT_FOUND',
          'Ürün konumu bulunamadı.',
          HttpStatus.NOT_FOUND,
        );
      }
      if (dto.quantity !== null) {
        await assertFitsInStock(tx, {
          warehouseId,
          productId: location.productId,
          quantity: dto.quantity,
          unit: location.product.unit,
          excludeLocationId: location.id,
        });
      }
      await tx.warehouseProductLocation.updateMany({
        where: { id: location.id },
        data: { quantity: dto.quantity },
      });
      return location.quantity?.toNumber() ?? null;
    });
    await this.audit.log({
      action: 'UPDATE',
      entity: 'WarehouseProductLocation',
      entityId: locationId,
      meta: { quantity: { from: before, to: dto.quantity } },
    });
  }

  async remove(warehouseId: string, locationId: string): Promise<void> {
    const { count } = await this.prisma.warehouseProductLocation.deleteMany({
      where: { id: locationId, warehouseId },
    });
    if (count === 0) {
      throw new AppException(
        'NOT_FOUND',
        'Ürün konumu bulunamadı.',
        HttpStatus.NOT_FOUND,
      );
    }
    await this.audit.log({
      action: 'DELETE',
      entity: 'WarehouseProductLocation',
      entityId: locationId,
    });
  }

  /** "Bu urun nerede?" - tum depolarda, urun adi veya stok koduyla arama. */
  async search(q: string): Promise<ProductLocationSearchResult[]> {
    const ids = await findIdsByTurkishSearch(
      this.prisma,
      'crm_products',
      ['name', 'sku'],
      q,
      { softDelete: true },
    );
    if (ids.length === 0) return [];
    const products = await this.prisma.product.findMany({
      where: { id: { in: ids } },
      orderBy: { name: 'asc' },
      take: SEARCH_LIMIT,
      select: {
        id: true,
        name: true,
        sku: true,
        unit: true,
        stockItems: {
          select: { quantity: true, warehouse: true },
        },
        warehouseLocations: { include: { warehouse: true } },
      },
    });

    const elementsByWarehouse = await this.loadElements([
      ...new Set(
        products.flatMap((p) => p.warehouseLocations.map((l) => l.warehouseId)),
      ),
    ]);

    return products.map((product) => {
      const warehouses = new Map<
        string,
        ProductLocationSearchResult['warehouses'][number]
      >();
      const entryFor = (warehouse: { id: string; name: string }) => {
        const existing = warehouses.get(warehouse.id);
        if (existing) return existing;
        const entry = {
          warehouseId: warehouse.id,
          warehouseName: warehouse.name,
          quantity: 0,
          locations: [],
        };
        warehouses.set(warehouse.id, entry);
        return entry;
      };
      for (const item of product.stockItems) {
        if (item.quantity.isZero()) continue;
        entryFor(item.warehouse).quantity = item.quantity.toNumber();
      }
      for (const location of product.warehouseLocations) {
        const elements = elementsByWarehouse.get(location.warehouseId);
        const element = elements?.get(location.elementId);
        if (!elements || !element || !slotExists(elements, location)) continue;
        entryFor(location.warehouse).locations.push({
          elementId: location.elementId,
          elementCode: element.code,
          elementType: element.type,
          level: location.level,
          bay: location.bay,
          quantity: location.quantity?.toNumber() ?? null,
        });
      }
      return {
        productId: product.id,
        productName: product.name,
        sku: product.sku,
        unit: product.unit,
        warehouses: [...warehouses.values()].sort((a, b) =>
          a.warehouseName.localeCompare(b.warehouseName, 'tr'),
        ),
      };
    });
  }

  private async loadElements(
    warehouseIds: string[],
  ): Promise<Map<string, Map<string, StorageElement>>> {
    if (warehouseIds.length === 0) return new Map();
    const layouts = await this.prisma.warehouseLayout.findMany({
      where: { warehouseId: { in: warehouseIds } },
    });
    return new Map(
      layouts.map((layout) => [
        layout.warehouseId,
        storageElementsById(layout.model as unknown as WarehouseLayoutModel),
      ]),
    );
  }
}
