BEGIN;

ALTER TABLE "payments" ADD COLUMN "notes" TEXT;
ALTER TABLE "bills" ADD COLUMN "paymentTerms" TEXT;

COMMIT;
