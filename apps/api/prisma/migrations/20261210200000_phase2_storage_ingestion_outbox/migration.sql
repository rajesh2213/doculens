-- Phase 2 M0: split storage vs ingestion lifecycle; add durable cleanup outbox.
-- Backfill is conservative: only mark STORED when storageKey AND checksum are present.

-- CreateEnum
CREATE TYPE "StorageStatus" AS ENUM ('PENDING', 'STORED', 'FAILED');

-- CreateEnum
CREATE TYPE "IngestionStatus" AS ENUM ('NOT_STARTED', 'PROCESSING', 'READY', 'FAILED');

-- CreateEnum
CREATE TYPE "CleanupJobStatus" AS ENUM ('PENDING', 'IN_PROGRESS', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "CleanupReason" AS ENUM ('DOCUMENT_DELETED', 'USER_DELETED', 'UPLOAD_ABORTED', 'UPLOAD_FAILED', 'ORPHAN_RECLAIM');

-- AlterTable: add new columns with safe defaults
ALTER TABLE "DocumentVersion"
ADD COLUMN "storageStatus" "StorageStatus" NOT NULL DEFAULT 'PENDING',
ADD COLUMN "ingestionStatus" "IngestionStatus" NOT NULL DEFAULT 'NOT_STARTED',
ADD COLUMN "failureReason" TEXT;

-- Conservative backfill from legacy DocumentStatus + storage metadata.
-- Never map READY/SUPERSEDED to STORED unless object metadata proves storage.
UPDATE "DocumentVersion"
SET
  "storageStatus" = CASE
    WHEN "storageKey" IS NOT NULL
      AND BTRIM("storageKey") <> ''
      AND "checksum" IS NOT NULL
      AND BTRIM("checksum") <> ''
      THEN 'STORED'::"StorageStatus"
    WHEN "status" = 'FAILED' THEN 'FAILED'::"StorageStatus"
    ELSE 'PENDING'::"StorageStatus"
  END,
  "ingestionStatus" = CASE
    WHEN "status" = 'PROCESSING' THEN 'PROCESSING'::"IngestionStatus"
    WHEN "status" = 'READY'
      AND "storageKey" IS NOT NULL
      AND BTRIM("storageKey") <> ''
      AND "checksum" IS NOT NULL
      AND BTRIM("checksum") <> ''
      THEN 'NOT_STARTED'::"IngestionStatus"
    ELSE 'NOT_STARTED'::"IngestionStatus"
  END;

-- Drop legacy status column and enum
DROP INDEX IF EXISTS "DocumentVersion_status_idx";
ALTER TABLE "DocumentVersion" DROP COLUMN "status";
DROP TYPE "DocumentStatus";

-- CreateIndex
CREATE INDEX "DocumentVersion_storageStatus_idx" ON "DocumentVersion"("storageStatus");

-- CreateIndex
CREATE INDEX "DocumentVersion_ingestionStatus_idx" ON "DocumentVersion"("ingestionStatus");

-- CreateTable
CREATE TABLE "StorageCleanupJob" (
    "id" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "documentId" TEXT,
    "versionId" TEXT,
    "reason" "CleanupReason" NOT NULL,
    "status" "CleanupJobStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockedAt" TIMESTAMP(3),
    "lockExpiresAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StorageCleanupJob_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StorageCleanupJob_status_availableAt_idx" ON "StorageCleanupJob"("status", "availableAt");

-- CreateIndex
CREATE INDEX "StorageCleanupJob_storageKey_idx" ON "StorageCleanupJob"("storageKey");

-- CreateIndex
CREATE INDEX "StorageCleanupJob_lockExpiresAt_idx" ON "StorageCleanupJob"("lockExpiresAt");
