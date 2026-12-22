-- crm_quote_line_report artik kalemsiz teklifleri de (MANUAL_TOTAL / Excel'den ice
-- aktarilan / henuz kalem eklenmemis taslaklar) birer satir olarak iceriyor: eskiden
-- crm_quote_items'tan INNER JOIN ile basladigi icin bu teklifler raporda (ve chatbot'un
-- "kac teklif vermisiz" sorusunda) hic gorunmuyordu. Kalemsiz MANUAL_TOTAL teklifte
-- lineTotal = manualSubtotal + manualVatAmount. Ayrica teklifin kendi tarihi (quoteDate -
-- ice aktarilan tekliflerde createdAt ice aktarma anidir) eklendi.
DROP VIEW "crm_quote_line_report";

CREATE VIEW "crm_quote_line_report" AS
SELECT
  COALESCE(qi.id, q.id) AS id,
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
  CASE
    WHEN qi.id IS NOT NULL THEN ROUND(
      qi.quantity * qi."unitPrice" * (1 - qi."discountPct" / 100) * (1 + qi."vatPct" / 100),
      2
    )
    WHEN q."itemsEntryMode" = 'MANUAL_TOTAL' THEN ROUND(
      COALESCE(q."manualSubtotal", 0) + COALESCE(q."manualVatAmount", 0),
      2
    )
  END::double precision AS "lineTotal",
  COALESCE(qi."currency", q."manualCurrency") AS "currency",
  q."quoteDate" AS "quoteDate"
FROM "crm_quotes" q
JOIN "crm_accounts" a ON a.id = q."accountId"
JOIN "users" u ON u.id = q."createdById"
LEFT JOIN "crm_quote_items" qi ON qi."quoteId" = q.id
LEFT JOIN "crm_products" p ON p.id = qi."productId"
WHERE q."deletedAt" IS NULL;

-- Mevcut tenant'larin "Teklif Satir Raporu" dataset'lerine yeni alan (provisioning sadece
-- modul acilisinda calistigi icin, bkz. crm-report-provisioning.service.ts).
INSERT INTO "dataset_fields" ("id", "datasetId", "sourceName", "name", "label", "type", "role", "isVisible", "ordinal")
SELECT gen_random_uuid()::text, d.id, 'quoteDate', 'quoteDate', 'Teklif Tarihi', 'DATE', 'DATE', true, 10
FROM "datasets" d
WHERE d."sourceKind" = 'CRM_TABLE'
  AND d."physicalTable" = 'crm_quote_line_report'
  AND NOT EXISTS (
    SELECT 1 FROM "dataset_fields" f WHERE f."datasetId" = d.id AND f."name" = 'quoteDate'
  );
