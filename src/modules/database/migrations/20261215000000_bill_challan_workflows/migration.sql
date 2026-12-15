BEGIN;

ALTER TYPE "BillStatus" ADD VALUE 'CANCELLED';
ALTER TYPE "ChallanStatus" ADD VALUE 'CANCELLED';

ALTER TABLE "bills"
  ADD COLUMN "issuanceKey" TEXT,
  ADD COLUMN "requestId" TEXT,
  ADD COLUMN "requestHash" TEXT,
  ADD COLUMN "notes" TEXT,
  ADD COLUMN "companyName" TEXT,
  ADD COLUMN "companyAddress" TEXT,
  ADD COLUMN "companyContact" TEXT,
  ADD COLUMN "contactPersonName" TEXT,
  ADD COLUMN "poNumber" TEXT,
  ADD COLUMN "poDate" TIMESTAMP(3),
  ADD COLUMN "cancelledAt" TIMESTAMP(3),
  ADD COLUMN "cancelledBy" TEXT,
  ADD COLUMN "cancellationReason" TEXT;

ALTER TABLE "bill_items" ADD COLUMN "productCode" TEXT;
ALTER TABLE "payments" ADD COLUMN "requestId" TEXT, ADD COLUMN "recordedBy" TEXT;

ALTER TABLE "challans"
  ADD COLUMN "stockApplied" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "requestId" TEXT,
  ADD COLUMN "requestHash" TEXT,
  ADD COLUMN "createdBy" TEXT,
  ADD COLUMN "statusChangedBy" TEXT,
  ADD COLUMN "companyName" TEXT,
  ADD COLUMN "companyContact" TEXT,
  ADD COLUMN "contactPersonName" TEXT,
  ADD COLUMN "deliveryAddress" TEXT,
  ADD COLUMN "transportDetails" TEXT,
  ADD COLUMN "recipientName" TEXT,
  ADD COLUMN "notes" TEXT;

-- The legacy API deducted inventory at creation, including for DRAFT and REJECTED.
-- RETURNED already restocked inventory. Keep existing effects intact.
UPDATE "challans" SET "stockApplied" = true
WHERE "status" IN ('DRAFT', 'DISPATCHED', 'DELIVERED', 'REJECTED');

ALTER TABLE "challan_items"
  ADD COLUMN "productCode" TEXT,
  ADD COLUMN "productName" TEXT,
  ADD COLUMN "productDescription" TEXT,
  ADD COLUMN "orderedQuantity" INTEGER;

CREATE UNIQUE INDEX "bills_issuanceKey_key" ON "bills"("issuanceKey");
CREATE UNIQUE INDEX "bills_buyerPOId_requestId_key" ON "bills"("buyerPOId", "requestId");
CREATE INDEX "bills_buyerPOId_status_idx" ON "bills"("buyerPOId", "status");
CREATE UNIQUE INDEX "payments_billId_requestId_key" ON "payments"("billId", "requestId");
CREATE UNIQUE INDEX "challans_buyerPurchaseOrderId_requestId_key"
  ON "challans"("buyerPurchaseOrderId", "requestId");
CREATE INDEX "challans_buyerPurchaseOrderId_status_idx"
  ON "challans"("buyerPurchaseOrderId", "status");

CREATE SEQUENCE "bill_document_number_seq";
CREATE SEQUENCE "challan_document_number_seq";

SELECT setval('bill_document_number_seq',
  GREATEST(1, COALESCE(MAX(substring("billNumber" FROM '^BL-([0-9]{1,18})$')::bigint), 0) + 1), false)
FROM "bills";

SELECT setval('challan_document_number_seq',
  GREATEST(1, COALESCE(MAX(substring("challanNumber" FROM '^CH[0-9]{8}([0-9]{1,18})$')::bigint), 0) + 1), false)
FROM "challans";

COMMIT;
