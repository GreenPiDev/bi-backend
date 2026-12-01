-- AlterTable
ALTER TABLE "crm_quotes" ADD COLUMN     "excelTemplateId" TEXT;

-- CreateTable
CREATE TABLE "crm_quote_excel_templates" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "originalFileName" TEXT NOT NULL,
    "fileKey" TEXT NOT NULL,
    "preview" JSONB NOT NULL,
    "mapping" JSONB NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "crm_quote_excel_templates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "crm_quote_excel_templates_tenantId_deletedAt_idx" ON "crm_quote_excel_templates"("tenantId", "deletedAt");

-- AddForeignKey
ALTER TABLE "crm_quotes" ADD CONSTRAINT "crm_quotes_excelTemplateId_fkey" FOREIGN KEY ("excelTemplateId") REFERENCES "crm_quote_excel_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_quote_excel_templates" ADD CONSTRAINT "crm_quote_excel_templates_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

