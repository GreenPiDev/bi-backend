-- A plan may now hold several separate closed spaces (e.g. two buildings of one warehouse):
-- the single "outline" becomes the first entry of "spaces" (V99). Data-only change.
UPDATE "crm_warehouse_layouts"
SET "model" = ("model" - 'outline') || jsonb_build_object(
  'spaces',
  jsonb_build_array(jsonb_build_object('name', 'Mekan 1', 'outline', "model" -> 'outline'))
)
WHERE "model" ? 'outline';
