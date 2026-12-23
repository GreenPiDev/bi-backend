import { Inject, Injectable } from '@nestjs/common';
import type { ListQueryDto, PagedResult } from '../../core/dto/list-query.dto';
import { findIdsByTurkishSearch } from '../../core/db/turkish-search';
import {
  TENANT_PRISMA,
  type TenantPrismaClient,
} from '../../core/prisma/tenant-prisma.token';
import type { WarehouseLayoutModel } from './dto/warehouse-layout.dto';
import { slotExists, storageElementsById } from './warehouse-layout.util';
import { WarehousesService } from './warehouses.service';

export interface WarehouseProductRow {
  productId: string;
  productName: string;
  sku: string | null;
  unit: string;
  /** Bu depodaki stok; stok kaydi yoksa null. */
  stockQuantity: number | null;
  /** Krokide hala var olan gozler; yeri girilmemisse bos. */
  locations: {
    id: string;
    elementId: string;
    level: number;
    bay: number;
    quantity: number | null;
  }[];
}

/**
 * Kroki sayfasinin altindaki tablo: depoda stogu olan VEYA bir goze yerlestirilmis her
 * urun, ne kadar oldugu ve nerede durdugu ile (V98).
 */
@Injectable()
export class WarehouseProductsService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly prisma: TenantPrismaClient,
    private readonly warehouses: WarehousesService,
  ) {}

  async list(
    warehouseId: string,
    query: ListQueryDto,
  ): Promise<PagedResult<WarehouseProductRow>> {
    await this.warehouses.getById(warehouseId);
    const { page, pageSize, q } = query;
    const ids = q
      ? await findIdsByTurkishSearch(
          this.prisma,
          'crm_products',
          ['name', 'sku'],
          q,
          { softDelete: true },
        )
      : null;
    const productFilter = {
      deletedAt: null,
      ...(ids ? { id: { in: ids } } : {}),
    };
    const [stockItems, locations, layout] = await Promise.all([
      this.prisma.stockItem.findMany({
        where: { warehouseId, quantity: { not: 0 }, product: productFilter },
        include: { product: true },
      }),
      this.prisma.warehouseProductLocation.findMany({
        where: { warehouseId, product: productFilter },
        include: { product: true },
        orderBy: [{ elementId: 'asc' }, { level: 'asc' }, { bay: 'asc' }],
      }),
      this.prisma.warehouseLayout.findFirst({ where: { warehouseId } }),
    ]);
    const elements = layout
      ? storageElementsById(layout.model as unknown as WarehouseLayoutModel)
      : new Map();

    const rows = new Map<string, WarehouseProductRow>();
    const rowFor = (product: {
      id: string;
      name: string;
      sku: string | null;
      unit: string;
    }) => {
      const existing = rows.get(product.id);
      if (existing) return existing;
      const row: WarehouseProductRow = {
        productId: product.id,
        productName: product.name,
        sku: product.sku,
        unit: product.unit,
        stockQuantity: null,
        locations: [],
      };
      rows.set(product.id, row);
      return row;
    };
    for (const item of stockItems) {
      rowFor(item.product).stockQuantity = item.quantity.toNumber();
    }
    for (const location of locations) {
      if (!slotExists(elements, location)) continue;
      rowFor(location.product).locations.push({
        id: location.id,
        elementId: location.elementId,
        level: location.level,
        bay: location.bay,
        quantity: location.quantity?.toNumber() ?? null,
      });
    }

    const sorted = [...rows.values()].sort((a, b) =>
      a.productName.localeCompare(b.productName, 'tr'),
    );
    return {
      data: sorted.slice((page - 1) * pageSize, page * pageSize),
      meta: {
        page,
        pageSize,
        total: sorted.length,
        totalPages: Math.ceil(sorted.length / pageSize),
      },
    };
  }
}
