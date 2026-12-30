-- AlterTable
ALTER TABLE "public_alet_content_versions" ADD COLUMN     "owner" TEXT,
ADD COLUMN     "replacement_key" TEXT,
ADD COLUMN     "requires" TEXT;

-- Who is responsible and which feature a statement depends on are part of
-- what was reviewed, so they are fixed with the wording.
CREATE OR REPLACE FUNCTION public_alet_lock_reviewed_wording()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status <> 'DRAFT' AND (
       NEW.title IS DISTINCT FROM OLD.title
    OR NEW.summary IS DISTINCT FROM OLD.summary
    OR NEW.body IS DISTINCT FROM OLD.body
    OR NEW.search_text IS DISTINCT FROM OLD.search_text
    OR NEW.evidence IS DISTINCT FROM OLD.evidence
    OR NEW.owner IS DISTINCT FROM OLD.owner
    OR NEW.requires IS DISTINCT FROM OLD.requires
    OR NEW.locale IS DISTINCT FROM OLD.locale
    OR NEW.version IS DISTINCT FROM OLD.version
    OR NEW.content_id IS DISTINCT FROM OLD.content_id
    OR NEW.created_by_user_id IS DISTINCT FROM OLD.created_by_user_id
  ) THEN
    RAISE EXCEPTION 'reviewed public content cannot be edited; create a new version'
      USING ERRCODE = '42501';
  END IF;
  IF NEW.status = 'DRAFT' AND OLD.status NOT IN ('DRAFT', 'REVIEW') THEN
    RAISE EXCEPTION 'approved public content cannot return to draft'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
