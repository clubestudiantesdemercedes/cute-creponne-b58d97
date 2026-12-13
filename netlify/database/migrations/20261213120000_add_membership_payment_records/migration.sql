CREATE TABLE IF NOT EXISTS "membership_payment_records" (
  "id" serial PRIMARY KEY NOT NULL,
  "person_id" integer NOT NULL REFERENCES "people"("id"),
  "member_number" text NOT NULL,
  "payment_date" date NOT NULL,
  "period" text NOT NULL,
  "external_key" text NOT NULL,
  "amount" integer NOT NULL,
  "payment_method" text NOT NULL,
  "receipt_number" text,
  "notes" text,
  "source" text NOT NULL DEFAULT 'importacion',
  "created_by_user_id" integer REFERENCES "users"("id"),
  "updated_at" timestamp DEFAULT now() NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "membership_payment_external_key_idx"
  ON "membership_payment_records" ("external_key");
CREATE INDEX IF NOT EXISTS "membership_payment_person_period_idx"
  ON "membership_payment_records" ("person_id", "period");
CREATE INDEX IF NOT EXISTS "membership_payment_member_number_idx"
  ON "membership_payment_records" ("member_number");
CREATE INDEX IF NOT EXISTS "membership_payment_period_idx"
  ON "membership_payment_records" ("period");
