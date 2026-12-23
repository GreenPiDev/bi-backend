import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { TenantContext } from '../../core/tenant/tenant-context';
import {
  WarehouseLayoutModelSchema,
  type WarehouseLayoutModel,
} from './dto/warehouse-layout.dto';
import { isSimplePolygon, slotExists } from './warehouse-layout.util';
import { WarehouseLayoutsService } from './warehouse-layouts.service';
import { WarehouseLocationsService } from './warehouse-locations.service';
import { WarehouseProductsService } from './warehouse-products.service';

const SHELF_ID = randomUUID();
const PRODUCT_ID = randomUUID();
const audit = { log: vi.fn() };
const warehouses = {
  getById: vi.fn().mockResolvedValue({ id: 'w1', name: 'Ana Depo' }),
};

function shelf(overrides: Record<string, unknown> = {}) {
  return {
    id: SHELF_ID,
    type: 'SHELF',
    code: 'A1',
    x: 2,
    y: 2,
    width: 2,
    depth: 0.6,
    height: 2,
    rotation: 0,
    levels: 4,
    bays: 2,
    ...overrides,
  };
}

const rect = (x: number, y: number, w: number, h: number) => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
];

function layout(elements: unknown[] = [shelf()]) {
  return {
    wallHeight: 4,
    spaces: [{ name: 'Ana bina', outline: rect(0, 0, 10, 6) }],
    elements,
  } as WarehouseLayoutModel;
}

function createPrisma(options: {
  locations?: unknown[];
  updated?: number;
  stock?: number;
  placed?: number;
}) {
  const prisma = {
    warehouseLayout: {
      findFirst: vi.fn().mockResolvedValue({ model: layout(), version: 2 }),
      findMany: vi
        .fn()
        .mockResolvedValue([{ warehouseId: 'w1', model: layout() }]),
      create: vi.fn().mockResolvedValue({}),
      updateMany: vi.fn().mockResolvedValue({ count: options.updated ?? 1 }),
      deleteMany: vi.fn().mockResolvedValue({ count: options.updated ?? 1 }),
    },
    warehouseProductLocation: {
      findMany: vi.fn().mockResolvedValue(options.locations ?? []),
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: 'l1' }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      aggregate: vi.fn().mockResolvedValue({
        _sum: {
          quantity:
            options.placed === undefined
              ? null
              : new Prisma.Decimal(options.placed),
        },
      }),
    },
    stockItem: {
      findFirst: vi
        .fn()
        .mockResolvedValue(
          options.stock === undefined
            ? null
            : { quantity: new Prisma.Decimal(options.stock) },
        ),
    },
    product: {
      findFirst: vi
        .fn()
        .mockResolvedValue({ id: PRODUCT_ID, name: 'Kablo', unit: 'adet' }),
    },
    $transaction: vi.fn((fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  return prisma;
}

const runInTenant = <T>(fn: () => Promise<T>) =>
  TenantContext.run({ tenantId: 't1', userId: 'u1', roleIds: [] }, fn);

const locationRow = (level: number) => ({
  id: 'l1',
  productId: PRODUCT_ID,
  elementId: SHELF_ID,
  level,
  bay: 1,
  quantity: new Prisma.Decimal(3),
  product: {
    name: 'Kablo',
    sku: null,
    unit: 'adet',
    deletedAt: null,
    stockItems: [{ quantity: new Prisma.Decimal(7) }],
  },
});

describe('WarehouseLayoutModelSchema', () => {
  it('gecerli krokiyi kabul eder', () => {
    expect(WarehouseLayoutModelSchema.safeParse(layout()).success).toBe(true);
  });

  it('ayni kodu (buyuk/kucuk harf farkiyla da) iki rafa vermez', () => {
    const result = WarehouseLayoutModelSchema.safeParse(
      layout([shelf(), shelf({ id: randomUUID(), code: 'a1' })]),
    );
    expect(result.success).toBe(false);
  });

  it('kendini kesen duvarlari reddeder', () => {
    const bowTie = [
      { x: 0, y: 0 },
      { x: 4, y: 4 },
      { x: 4, y: 0 },
      { x: 0, y: 4 },
    ];
    expect(isSimplePolygon(bowTie)).toBe(false);
    expect(
      WarehouseLayoutModelSchema.safeParse({
        ...layout(),
        spaces: [{ name: '', outline: bowTie }],
      }).success,
    ).toBe(false);
  });

  it('ayri ve bitisik mekanlari kabul eder, ust uste bineni reddeder', () => {
    const withSecond = (outline: { x: number; y: number }[]) =>
      WarehouseLayoutModelSchema.safeParse({
        ...layout(),
        spaces: [...layout().spaces, { name: 'Yan bina', outline }],
      }).success;
    expect(withSecond(rect(14, 0, 5, 5))).toBe(true);
    expect(withSecond(rect(10, 0, 4, 6))).toBe(true);
    expect(withSecond(rect(8, 2, 5, 2))).toBe(false);
    expect(withSecond(rect(2, 2, 2, 2))).toBe(false);
    expect(withSecond(rect(0, 0, 10, 6))).toBe(false);
  });
});

describe('slotExists', () => {
  const elements = new Map([[SHELF_ID, shelf() as never]]);
  it('kat/goz sinirlarini kontrol eder', () => {
    const slot = { elementId: SHELF_ID, level: 4, bay: 2 };
    expect(slotExists(elements, slot)).toBe(true);
    expect(slotExists(elements, { ...slot, level: 5 })).toBe(false);
    expect(slotExists(elements, { ...slot, bay: 3 })).toBe(false);
    expect(slotExists(elements, { ...slot, elementId: 'yok' })).toBe(false);
  });
});

describe('WarehouseLayoutsService', () => {
  const create = (prisma: unknown) =>
    new WarehouseLayoutsService(
      prisma as never,
      audit as never,
      warehouses as never,
    );

  it('getMap: krokide artik olmayan gozdeki konumu gostermez', async () => {
    const prisma = createPrisma({
      locations: [locationRow(1), locationRow(9)],
    });
    const map = await runInTenant(() => create(prisma).getMap('w1'));
    expect(map.locations).toHaveLength(1);
    expect(map.locations[0]).toMatchObject({
      level: 1,
      quantity: 3,
      stockQuantity: 7,
    });
  });

  it('save: urun kaydi olan raf kaldirilirsa onay ister, force ile siler', async () => {
    const prisma = createPrisma({ locations: [locationRow(1)] });
    const dto = { baseVersion: 2, model: layout([]), force: false };
    await expect(
      runInTenant(() => create(prisma).save('w1', dto)),
    ).rejects.toMatchObject({ code: 'WAREHOUSE_LAYOUT_REMOVES_LOCATIONS' });
    expect(prisma.warehouseLayout.updateMany).not.toHaveBeenCalled();

    await runInTenant(() => create(prisma).save('w1', { ...dto, force: true }));
    expect(prisma.warehouseProductLocation.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['l1'] } },
    });
  });

  it('save: surum eskiyse 409 verir', async () => {
    const prisma = createPrisma({ updated: 0 });
    await expect(
      runInTenant(() =>
        create(prisma).save('w1', {
          baseVersion: 1,
          model: layout(),
          force: false,
        }),
      ),
    ).rejects.toMatchObject({ code: 'WAREHOUSE_LAYOUT_CONFLICT' });
  });
});

describe('WarehouseLayoutsService.remove', () => {
  const create = (prisma: unknown) =>
    new WarehouseLayoutsService(
      prisma as never,
      audit as never,
      warehouses as never,
    );

  it('krokiyi urun konumlariyla birlikte siler', async () => {
    const prisma = createPrisma({});
    await runInTenant(() => create(prisma).remove('w1'));
    const where = { where: { warehouseId: 'w1' } };
    expect(prisma.warehouseLayout.deleteMany).toHaveBeenCalledWith(where);
    expect(prisma.warehouseProductLocation.deleteMany).toHaveBeenCalledWith(
      where,
    );
  });

  it('kroki yoksa 404 verir', async () => {
    const prisma = createPrisma({ updated: 0 });
    await expect(
      runInTenant(() => create(prisma).remove('w1')),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('WarehouseLocationsService', () => {
  const create = (prisma: unknown) =>
    new WarehouseLocationsService(
      prisma as never,
      audit as never,
      warehouses as never,
    );
  const dto = {
    productId: PRODUCT_ID,
    elementId: SHELF_ID,
    level: 1,
    bay: 1,
    quantity: 50,
  };

  it('create: krokide olmayan goze urun koydurmaz', async () => {
    const prisma = createPrisma({});
    await expect(
      runInTenant(() => create(prisma).create('w1', { ...dto, level: 9 })),
    ).rejects.toMatchObject({ code: 'WAREHOUSE_SLOT_NOT_FOUND' });
    expect(prisma.warehouseProductLocation.create).not.toHaveBeenCalled();
  });

  it('create: baska kiracinin urunu icin 404 verir', async () => {
    const prisma = createPrisma({});
    prisma.product.findFirst.mockResolvedValue(null);
    await expect(
      runInTenant(() => create(prisma).create('w1', dto)),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('create: gozlere dagitilan toplam stogu asamaz', async () => {
    const prisma = createPrisma({ stock: 150, placed: 120 });
    await expect(
      runInTenant(() => create(prisma).create('w1', dto)),
    ).rejects.toMatchObject({
      code: 'LOCATION_QUANTITY_EXCEEDS_STOCK',
      details: { available: 30, inStock: 150 },
    });
    expect(prisma.warehouseProductLocation.create).not.toHaveBeenCalled();
  });

  it('create: kalan stok kadar koydurur', async () => {
    const prisma = createPrisma({ stock: 150, placed: 100 });
    await runInTenant(() => create(prisma).create('w1', dto));
    expect(prisma.warehouseProductLocation.create).toHaveBeenCalled();
  });

  it('create: stogu olmayan urunu koydurmaz', async () => {
    const prisma = createPrisma({});
    await expect(
      runInTenant(() => create(prisma).create('w1', dto)),
    ).rejects.toMatchObject({ code: 'LOCATION_QUANTITY_EXCEEDS_STOCK' });
  });

  it('update: gozun kendi eski miktarini saymaz', async () => {
    const prisma = createPrisma({ stock: 150, placed: 100 });
    prisma.warehouseProductLocation.findFirst.mockResolvedValue({
      id: 'l1',
      productId: PRODUCT_ID,
      quantity: new Prisma.Decimal(20),
      product: { unit: 'adet' },
    });
    await runInTenant(() =>
      create(prisma).update('w1', 'l1', { quantity: 50 }),
    );
    expect(prisma.warehouseProductLocation.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: { not: 'l1' } }),
      }),
    );
    expect(prisma.warehouseProductLocation.updateMany).toHaveBeenCalledWith({
      where: { id: 'l1' },
      data: { quantity: 50 },
    });
  });

  it('create: miktar girilmezse stok kontrolu yapmaz', async () => {
    const prisma = createPrisma({});
    await runInTenant(() =>
      create(prisma).create('w1', { ...dto, quantity: null }),
    );
    expect(prisma.stockItem.findFirst).not.toHaveBeenCalled();
    expect(prisma.warehouseProductLocation.create).toHaveBeenCalled();
  });

  it('update: konum bu depoda yoksa 404 verir', async () => {
    const prisma = createPrisma({ stock: 150 });
    await expect(
      runInTenant(() => create(prisma).update('w1', 'yok', { quantity: 1 })),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('remove: konum bu depoda yoksa 404 verir', async () => {
    const prisma = createPrisma({});
    await expect(
      runInTenant(() => create(prisma).remove('w1', 'yok')),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('WarehouseProductsService', () => {
  const product = (id: string, name: string) => ({
    id,
    name,
    sku: null,
    unit: 'adet',
  });

  it('stoklu ve yerlestirilmis urunleri birlestirir, gecersiz gozu atlar', async () => {
    const prisma = {
      stockItem: {
        findMany: vi.fn().mockResolvedValue([
          {
            quantity: new Prisma.Decimal(150),
            product: product(PRODUCT_ID, 'Kablo'),
          },
          {
            quantity: new Prisma.Decimal(5),
            product: product('p2', 'Anahtar'),
          },
        ]),
      },
      warehouseProductLocation: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'l1',
            elementId: SHELF_ID,
            level: 1,
            bay: 1,
            quantity: new Prisma.Decimal(20),
            product: product(PRODUCT_ID, 'Kablo'),
          },
          {
            id: 'l2',
            elementId: SHELF_ID,
            level: 9,
            bay: 1,
            quantity: null,
            product: product(PRODUCT_ID, 'Kablo'),
          },
          {
            id: 'l3',
            elementId: SHELF_ID,
            level: 2,
            bay: 2,
            quantity: null,
            product: product('p3', 'Zil'),
          },
        ]),
      },
      warehouseLayout: {
        findFirst: vi.fn().mockResolvedValue({ model: layout() }),
      },
    };
    const service = new WarehouseProductsService(
      prisma as never,
      warehouses as never,
    );
    const result = await runInTenant(() =>
      service.list('w1', { page: 1, pageSize: 25 }),
    );
    expect(result.meta.total).toBe(3);
    expect(result.data.map((row) => row.productName)).toEqual([
      'Anahtar',
      'Kablo',
      'Zil',
    ]);
    expect(result.data[1]).toMatchObject({
      stockQuantity: 150,
      locations: [{ id: 'l1', quantity: 20 }],
    });
    expect(result.data[2]).toMatchObject({ stockQuantity: null });
  });
});
