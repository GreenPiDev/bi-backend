-- Birim fiyat kullanicinin girdigi haliyle saklanir (1.035 -> 1.04 yuvarlamasi olmasin).
-- Postgres, view'in kullandigi kolonun tipini degistirmeye izin vermez: view'lar once
-- kaldirilir, sonra ayni tanimla yeniden olusturulur.
DROP VIEW "crm_quote_line_report";
DROP VIEW "crm_product_report";

ALTER TABLE "crm_quote_items" ALTER COLUMN "unitPrice" SET DATA TYPE DECIMAL(24,10);
ALTER TABLE "crm_products" ALTER COLUMN "price" SET DATA TYPE DECIMAL(24,10);

CREATE VIEW "crm_quote_line_report" AS
SELECT
  qi.id AS id,
  q."tenantId" AS "tenantId",
  q.id AS "quoteId",
  q."quoteNumber" AS "quoteNumber",
  q.status::text AS "status",
  q."createdAt" AS "createdAt",
  q."approvedAt" AS "approvedAt",
  a.name AS "accountName",
  u.name AS "salesRepName",
  p.name AS "productName",
  qi.quantity::double precision AS "quantity",
  ROUND(
    qi.quantity * qi."unitPrice" * (1 - qi."discountPct" / 100) * (1 + qi."vatPct" / 100),
    2
  )::double precision AS "lineTotal",
  qi."currency" AS "currency"
FROM "crm_quote_items" qi
JOIN "crm_quotes" q ON q.id = qi."quoteId"
JOIN "crm_accounts" a ON a.id = q."accountId"
JOIN "users" u ON u.id = q."createdById"
LEFT JOIN "crm_products" p ON p.id = qi."productId"
WHERE q."deletedAt" IS NULL;

CREATE VIEW "crm_product_report" AS
SELECT
  p.id AS id,
  p."tenantId" AS "tenantId",
  p.name AS "productName",
  p.category AS "category",
  p.brand AS "brand",
  COALESCE(p.price, 0)::double precision AS "price",
  COALESCE(p."avgCost", 0)::double precision AS "avgCost",
  p.currency AS "currency",
  p."createdAt" AS "createdAt"
FROM "crm_products" p
WHERE p."deletedAt" IS NULL;
