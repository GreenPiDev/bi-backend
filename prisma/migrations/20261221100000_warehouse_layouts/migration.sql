-- CreateTable
CREATE TABLE "crm_warehouse_layouts" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "model" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "crm_warehouse_layouts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "crm_warehouse_product_locations" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "elementId" TEXT NOT NULL,
    "level" INTEGER NOT NULL,
    "bay" INTEGER NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "crm_warehouse_product_locations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "crm_warehouse_layouts_warehouseId_key" ON "crm_warehouse_layouts"("warehouseId");

-- CreateIndex
CREATE INDEX "crm_warehouse_layouts_tenantId_idx" ON "crm_warehouse_layouts"("tenantId");

-- CreateIndex
CREATE INDEX "crm_warehouse_product_locations_tenantId_productId_idx" ON "crm_warehouse_product_locations"("tenantId", "productId");

-- CreateIndex
CREATE INDEX "crm_warehouse_product_locations_tenantId_warehouseId_idx" ON "crm_warehouse_product_locations"("tenantId", "warehouseId");

-- CreateIndex
CREATE UNIQUE INDEX "crm_warehouse_product_locations_warehouseId_productId_eleme_key" ON "crm_warehouse_product_locations"("warehouseId", "productId", "elementId", "level", "bay");

-- AddForeignKey
ALTER TABLE "crm_warehouse_layouts" ADD CONSTRAINT "crm_warehouse_layouts_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_warehouse_layouts" ADD CONSTRAINT "crm_warehouse_layouts_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "crm_warehouses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_warehouse_product_locations" ADD CONSTRAINT "crm_warehouse_product_locations_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_warehouse_product_locations" ADD CONSTRAINT "crm_warehouse_product_locations_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "crm_warehouses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_warehouse_product_locations" ADD CONSTRAINT "crm_warehouse_product_locations_productId_fkey" FOREIGN KEY ("productId") REFERENCES "crm_products"("id") ON DELETE CASCADE ON UPDATE CASCADE;
