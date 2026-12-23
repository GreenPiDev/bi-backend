-- The slot amount is optional: many tenants only track where things are (V97).
ALTER TABLE "crm_warehouse_product_locations" ALTER COLUMN "quantity" DROP NOT NULL;
