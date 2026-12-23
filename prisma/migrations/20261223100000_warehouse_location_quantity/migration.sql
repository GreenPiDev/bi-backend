-- Each product location now records how much of the product sits in that slot.
ALTER TABLE "crm_warehouse_product_locations" ADD COLUMN "quantity" DECIMAL(14,3) NOT NULL DEFAULT 0;

-- Existing rows: split the product's stock in that warehouse evenly over its slots, in whole
-- units; the first slot (oldest) takes the remainder. Without stock the slots stay at 0.
WITH ranked AS (
  SELECT l."id",
         COALESCE(s."quantity", 0) AS stock,
         COUNT(*) OVER (PARTITION BY l."warehouseId", l."productId") AS slots,
         ROW_NUMBER() OVER (PARTITION BY l."warehouseId", l."productId" ORDER BY l."createdAt", l."id") AS position
  FROM "crm_warehouse_product_locations" l
  LEFT JOIN "crm_stock_items" s
    ON s."warehouseId" = l."warehouseId" AND s."productId" = l."productId"
)
UPDATE "crm_warehouse_product_locations" l
SET "quantity" = GREATEST(
  0,
  FLOOR(ranked.stock / ranked.slots)
    + CASE WHEN ranked.position = 1 THEN ranked.stock - FLOOR(ranked.stock / ranked.slots) * ranked.slots ELSE 0 END
)
FROM ranked
WHERE ranked."id" = l."id";

ALTER TABLE "crm_warehouse_product_locations" ALTER COLUMN "quantity" DROP DEFAULT;
