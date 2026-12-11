-- Attempt fencing + durable enqueue reconciliation scheduling for ingestion.

ALTER TABLE "DocumentVersion" ADD COLUMN "ingestionAttemptId" TEXT;
ALTER TABLE "DocumentVersion" ADD COLUMN "ingestionAvailableAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP;

-- Existing rows become immediately eligible for reconciliation if still NOT_STARTED.
UPDATE "DocumentVersion"
SET "ingestionAvailableAt" = CURRENT_TIMESTAMP
WHERE "ingestionAvailableAt" IS NULL;

CREATE INDEX "DocumentVersion_ingestionStatus_ingestionAvailableAt_idx"
ON "DocumentVersion"("ingestionStatus", "ingestionAvailableAt");
