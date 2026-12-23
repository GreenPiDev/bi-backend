import { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { drainLocationsToStock } from './stock-location-drain';
import type { StockTx } from './stock-items.service';

function fakeTx(slots: { id: string; quantity: number }[]) {
  // findMany is asked for smallest first; the fake returns them in that order.
  const sorted = [...slots].sort((a, b) => a.quantity - b.quantity);
  const tx = {
    warehouseProductLocation: {
      findMany: vi.fn().mockResolvedValue(
        sorted.map((s) => ({
          id: s.id,
          quantity: new Prisma.Decimal(s.quantity),
        })),
      ),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const run = (stock: number) =>
    drainLocationsToStock(tx as unknown as StockTx, {
      warehouseId: 'w-1',
      productId: 'p-1',
      stock: new Prisma.Decimal(stock),
    });
  type Update = { where: { id: string }; data: { quantity: Prisma.Decimal } };
  const updates = () =>
    (tx.warehouseProductLocation.updateMany.mock.calls as [Update][]).map(
      ([arg]) => [arg.where.id, arg.data.quantity.toNumber()],
    );
  return { run, updates };
}

describe('drainLocationsToStock', () => {
  it('takes a small decrease from the smallest slot only', async () => {
    const { run, updates } = fakeTx([
      { id: 'a', quantity: 3 },
      { id: 'b', quantity: 7 },
    ]);
    await run(9);
    expect(updates()).toEqual([['a', 2]]);
  });

  it('empties one slot and takes the rest from the next', async () => {
    const { run, updates } = fakeTx([
      { id: 'a', quantity: 3 },
      { id: 'b', quantity: 7 },
    ]);
    await run(5);
    expect(updates()).toEqual([
      ['a', 0],
      ['b', 5],
    ]);
  });

  it('leaves slots alone while unplaced stock covers the decrease', async () => {
    const { run, updates } = fakeTx([{ id: 'a', quantity: 3 }]);
    await run(4);
    expect(updates()).toEqual([]);
  });

  it('empties every slot when stock goes to zero or below', async () => {
    const { run, updates } = fakeTx([
      { id: 'a', quantity: 3 },
      { id: 'b', quantity: 7 },
    ]);
    await run(-2);
    expect(updates()).toEqual([
      ['a', 0],
      ['b', 0],
    ]);
  });
});
