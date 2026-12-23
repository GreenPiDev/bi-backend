import { HttpStatus } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AppException } from '../../core/errors/app.exception';
import type { TenantPrismaClient } from '../../core/prisma/tenant-prisma.token';

type LocationTx = Parameters<
  Parameters<TenantPrismaClient['$transaction']>[0]
>[0];

const MAX_ATTEMPTS = 3;

const format = (value: Prisma.Decimal) =>
  new Intl.NumberFormat('tr-TR', { maximumFractionDigits: 3 }).format(
    value.toNumber(),
  );

/**
 * The slots of one product in one warehouse may hold at most its stock there, in total (V97).
 * `excludeLocationId` leaves out the slot being changed, so its old amount does not count.
 */
export async function assertFitsInStock(
  client: LocationTx,
  input: {
    warehouseId: string;
    productId: string;
    quantity: number;
    unit: string;
    excludeLocationId?: string;
  },
): Promise<void> {
  const { warehouseId, productId, quantity, unit, excludeLocationId } = input;
  const stock = await client.stockItem.findFirst({
    where: { warehouseId, productId },
    select: { quantity: true },
  });
  const { _sum } = await client.warehouseProductLocation.aggregate({
    where: {
      warehouseId,
      productId,
      ...(excludeLocationId ? { id: { not: excludeLocationId } } : {}),
    },
    _sum: { quantity: true },
  });
  const inStock = stock?.quantity ?? new Prisma.Decimal(0);
  const placed = _sum.quantity ?? new Prisma.Decimal(0);
  const available = Prisma.Decimal.max(inStock.minus(placed), 0);
  if (available.gte(quantity)) return;
  throw new AppException(
    'LOCATION_QUANTITY_EXCEEDS_STOCK',
    available.isZero()
      ? `Bu depodaki ${format(inStock)} ${unit} ürünün tamamı başka gözlere yerleştirilmiş.`
      : `Bu göze en fazla ${format(available)} ${unit} koyabilirsiniz: depoda ${format(inStock)} ${unit} var, ${format(placed)} ${unit} başka gözlerde.`,
    HttpStatus.BAD_REQUEST,
    { available: available.toNumber(), inStock: inStock.toNumber() },
  );
}

/**
 * Runs a slot write under Serializable isolation, so two saves racing for the same stock
 * cannot both pass the check; Postgres aborts one (P2034) and it is tried again.
 */
export async function runLocationWrite<T>(
  prisma: TenantPrismaClient,
  fn: (tx: LocationTx) => Promise<T>,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await prisma.$transaction(fn, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      });
    } catch (error) {
      const isConflict =
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2034';
      if (!isConflict) throw error;
      if (attempt === MAX_ATTEMPTS) {
        throw new AppException(
          'LOCATION_CONCURRENT_CHANGE',
          'Bu ürünün yerleri aynı anda değiştirildi. Lütfen tekrar deneyin.',
          HttpStatus.CONFLICT,
        );
      }
    }
  }
}
