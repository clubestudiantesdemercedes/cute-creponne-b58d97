ALTER TABLE "sale_items"
  ADD COLUMN IF NOT EXISTS "original_unit_price" integer;

ALTER TABLE "sale_items"
  ADD COLUMN IF NOT EXISTS "family_discount_percent" integer NOT NULL DEFAULT 0;

UPDATE "sale_items"
SET "original_unit_price" = "unit_price"
WHERE "original_unit_price" IS NULL;

ALTER TABLE "sale_items"
  ALTER COLUMN "original_unit_price" SET NOT NULL;
