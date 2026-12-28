-- CreateEnum
CREATE TYPE "PublicAletContentKind" AS ENUM ('GUIDE', 'CLAIM');

-- CreateEnum
CREATE TYPE "PublicAletVersionStatus" AS ENUM ('DRAFT', 'REVIEW', 'APPROVED', 'PUBLISHED', 'SUPERSEDED', 'WITHDRAWN');

-- CreateTable
CREATE TABLE "public_alet_content" (
    "id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "kind" "PublicAletContentKind" NOT NULL,
    "topic" TEXT NOT NULL,
    "display_rank" INTEGER NOT NULL DEFAULT 100,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "public_alet_content_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public_alet_content_versions" (
    "id" UUID NOT NULL,
    "content_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "locale" TEXT NOT NULL DEFAULT 'en-US',
    "title" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "body" JSONB NOT NULL,
    "search_text" TEXT NOT NULL,
    "evidence" TEXT NOT NULL,
    "status" "PublicAletVersionStatus" NOT NULL DEFAULT 'DRAFT',
    "created_by_user_id" UUID,
    "submitted_by_user_id" UUID,
    "approved_by_user_id" UUID,
    "approved_at" TIMESTAMP(3),
    "published_at" TIMESTAMP(3),
    "expires_at" TIMESTAMP(3),
    "withdrawn_at" TIMESTAMP(3),
    "withdrawal_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "public_alet_content_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public_alet_switches" (
    "key" TEXT NOT NULL,
    "disabled" BOOLEAN NOT NULL DEFAULT true,
    "reason" TEXT NOT NULL,
    "updated_by_user_id" UUID NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "public_alet_switches_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "public_alet_audit_events" (
    "id" UUID NOT NULL,
    "event_type" TEXT NOT NULL,
    "content_key" TEXT,
    "version" INTEGER,
    "actor_user_id" UUID,
    "reason" TEXT,
    "request_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "public_alet_audit_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "public_alet_content_key_key" ON "public_alet_content"("key");

-- CreateIndex
CREATE INDEX "public_alet_content_kind_topic_idx" ON "public_alet_content"("kind", "topic");

-- CreateIndex
CREATE INDEX "public_alet_content_versions_status_locale_idx" ON "public_alet_content_versions"("status", "locale");

-- CreateIndex
CREATE UNIQUE INDEX "public_alet_content_versions_content_id_locale_version_key" ON "public_alet_content_versions"("content_id", "locale", "version");

-- CreateIndex
CREATE INDEX "public_alet_audit_events_content_key_created_at_idx" ON "public_alet_audit_events"("content_key", "created_at");

-- AddForeignKey
ALTER TABLE "public_alet_content_versions" ADD CONSTRAINT "public_alet_content_versions_content_id_fkey" FOREIGN KEY ("content_id") REFERENCES "public_alet_content"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- One live version per item and language, whatever the application does.
CREATE UNIQUE INDEX "public_alet_one_published_version"
  ON "public_alet_content_versions" ("content_id", "locale")
  WHERE "status" = 'PUBLISHED';

CREATE INDEX "public_alet_content_versions_search"
  ON "public_alet_content_versions"
  USING GIN (to_tsvector('english', "search_text"));

-- Wording is reviewed, then published. If it could change after review, the
-- approval would describe text nobody approved — so once a version leaves
-- DRAFT its words, evidence and author are fixed. It may return to DRAFT
-- only from REVIEW (the reviewer sent it back).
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

CREATE TRIGGER public_alet_lock_reviewed_wording
  BEFORE UPDATE ON "public_alet_content_versions"
  FOR EACH ROW
  EXECUTE FUNCTION public_alet_lock_reviewed_wording();

CREATE OR REPLACE FUNCTION public_alet_audit_reject_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'public_alet_audit_events is append-only; % is not permitted', TG_OP
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER public_alet_audit_no_change
  BEFORE UPDATE OR DELETE ON "public_alet_audit_events"
  FOR EACH ROW
  EXECUTE FUNCTION public_alet_audit_reject_mutation();

CREATE TRIGGER public_alet_audit_no_truncate
  BEFORE TRUNCATE ON "public_alet_audit_events"
  FOR EACH STATEMENT
  EXECUTE FUNCTION public_alet_audit_reject_mutation();
