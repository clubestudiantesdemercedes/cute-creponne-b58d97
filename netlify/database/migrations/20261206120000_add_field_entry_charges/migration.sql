CREATE TABLE IF NOT EXISTS "field_entry_charges" (
  "id" serial PRIMARY KEY NOT NULL,
  "sale_id" integer NOT NULL REFERENCES "sales"("id"),
  "person_id" integer NOT NULL REFERENCES "people"("id"),
  "convention_id" integer REFERENCES "conventions"("id"),
  "amount" integer NOT NULL,
  "category" text NOT NULL,
  "exemption_reason" text,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "field_entry_charges_sale_id_idx"
  ON "field_entry_charges" ("sale_id");

CREATE INDEX IF NOT EXISTS "field_entry_charges_person_id_idx"
  ON "field_entry_charges" ("person_id");

ALTER TABLE "entries"
  ADD COLUMN IF NOT EXISTS "field_entry_charge_id" integer
  REFERENCES "field_entry_charges"("id");

CREATE UNIQUE INDEX IF NOT EXISTS "field_entry_charge_sale_person_idx"
  ON "field_entry_charges" ("sale_id", "person_id");

CREATE UNIQUE INDEX IF NOT EXISTS "entries_field_entry_charge_idx"
  ON "entries" ("field_entry_charge_id");
