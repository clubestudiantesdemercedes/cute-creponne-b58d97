ALTER TABLE "sale_items"
  ADD COLUMN IF NOT EXISTS "is_sports_parent" boolean NOT NULL DEFAULT false;
