import { Prisma } from '@prisma/client';
import type { StockTx } from './stock-items.service';

/**
 * After a product's stock in a warehouse goes down, takes the difference out of its shelf
 * slots so their total never exceeds the stock there (V100). Only the excess is drained:
 * stock that was never placed in a slot is used up first. Slots are emptied smallest
 * first, so one slot reaches zero before the next is touched. Slots with no quantity
 * (null) are left alone; emptied slots stay at 0 so the product's place is kept.
 */
export async function drainLocationsToStock(
  tx: StockTx,
  params: { warehouseId: string; productId: string; stock: Prisma.Decimal },
): Promise<void> {
  const slots = await tx.warehouseProductLocation.findMany({
    where: {
      warehouseId: params.warehouseId,
      productId: params.productId,
      quantity: { gt: 0 },
    },
    orderBy: [{ quantity: 'asc' }, { createdAt: 'asc' }],
    select: { id: true, quantity: true },
  });
  const placed = slots.reduce(
    (sum, slot) => sum.add(slot.quantity ?? 0),
    new Prisma.Decimal(0),
  );
  let excess = placed.sub(Prisma.Decimal.max(params.stock, 0));
  for (const slot of slots) {
    if (excess.lte(0)) return;
    const current = slot.quantity ?? new Prisma.Decimal(0);
    const taken = Prisma.Decimal.min(current, excess);
    await tx.warehouseProductLocation.updateMany({
      where: { id: slot.id },
      data: { quantity: current.sub(taken) },
    });
    excess = excess.sub(taken);
  }
}
