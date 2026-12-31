-- The public chatbot's search index: published wording in short passages, each
-- with its meaning as numbers. It is a copy that can always be rebuilt.
CREATE TABLE "public_alet_search_passages" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "version_id" UUID NOT NULL,
  "position" INTEGER NOT NULL,
  "text" TEXT NOT NULL,
  "embedding" REAL[] NOT NULL,
  "embedding_model" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "public_alet_search_passages_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "public_alet_search_passages_version_id_embedding_model_posi_key"
  ON "public_alet_search_passages"("version_id", "embedding_model", "position");

ALTER TABLE "public_alet_search_passages"
  ADD CONSTRAINT "public_alet_search_passages_version_id_fkey"
  FOREIGN KEY ("version_id") REFERENCES "public_alet_content_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Only a published guide or trust statement can be indexed. The row lock makes
-- indexing and withdrawing the same version wait for each other.
CREATE OR REPLACE FUNCTION public_alet_index_published_only()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM 1
    FROM public_alet_content_versions v
    JOIN public_alet_content c ON c.id = v.content_id
   WHERE v.id = NEW.version_id AND v.status = 'PUBLISHED' AND c.kind IN ('GUIDE', 'CLAIM')
     FOR SHARE OF v;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'only published public guides and statements can be indexed'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER public_alet_index_published_only
  BEFORE INSERT OR UPDATE ON "public_alet_search_passages"
  FOR EACH ROW
  EXECUTE FUNCTION public_alet_index_published_only();

-- Withdrawn or replaced wording leaves the index in the same transaction.
CREATE OR REPLACE FUNCTION public_alet_index_remove()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  DELETE FROM public_alet_search_passages WHERE version_id = NEW.id;
  RETURN NULL;
END;
$$;

CREATE TRIGGER public_alet_index_remove
  AFTER UPDATE OF "status" ON "public_alet_content_versions"
  FOR EACH ROW
  WHEN (OLD.status = 'PUBLISHED' AND NEW.status <> 'PUBLISHED')
  EXECUTE FUNCTION public_alet_index_remove();
