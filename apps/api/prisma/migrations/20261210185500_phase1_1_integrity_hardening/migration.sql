-- Prevent reassignment of DocumentVersion.documentId while the version is
-- referenced as any Document.activeVersionId (closes the one-sided trigger gap).

CREATE OR REPLACE FUNCTION enforce_active_version_document_id_immutable()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW."documentId" IS NOT DISTINCT FROM OLD."documentId" THEN
    RETURN NEW;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "Document" AS d
    WHERE d."activeVersionId" = OLD.id
  ) THEN
    RAISE EXCEPTION 'Cannot reassign documentId of an active DocumentVersion'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS document_version_active_document_id_immutable ON "DocumentVersion";

CREATE TRIGGER document_version_active_document_id_immutable
BEFORE UPDATE OF "documentId"
ON "DocumentVersion"
FOR EACH ROW
EXECUTE FUNCTION enforce_active_version_document_id_immutable();
