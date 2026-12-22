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

function layout(elements: unknown[] = [shelf()]) {
  return {
    wallHeight: 4,
    outline: [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 6 },
      { x: 0, y: 6 },
    ],
    elements,
  } as WarehouseLayoutModel;
}

function createPrisma(options: { locations?: unknown[]; updated?: number }) {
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
      create: vi.fn().mockResolvedValue({ id: 'l1' }),
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    product: {
      findFirst: vi.fn().mockResolvedValue({ id: PRODUCT_ID, name: 'Kablo' }),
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
      WarehouseLayoutModelSchema.safeParse({ ...layout(), outline: bowTie })
        .success,
    ).toBe(false);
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
    expect(map.locations[0]).toMatchObject({ level: 1, quantity: 7 });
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
  const dto = { productId: PRODUCT_ID, elementId: SHELF_ID, level: 1, bay: 1 };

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

  it('remove: konum bu depoda yoksa 404 verir', async () => {
    const prisma = createPrisma({});
    await expect(
      runInTenant(() => create(prisma).remove('w1', 'yok')),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
