-- Shared (not per-user) hidden columns per sheet, 0-based column indexes.
ALTER TABLE "spreadsheet_sheets" ADD COLUMN "hiddenCols" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[];
