-- AlterEnum
ALTER TYPE "PublicAletContentKind" ADD VALUE 'PLAN';
ALTER TYPE "PublicAletContentKind" ADD VALUE 'CAPABILITY';
ALTER TYPE "PublicAletContentKind" ADD VALUE 'NOTICE';
ALTER TYPE "PublicAletContentKind" ADD VALUE 'HEALTH';

-- CreateEnum
CREATE TYPE "PublicAletSubmissionKind" AS ENUM ('SUPPORT', 'SECURITY', 'SALES', 'PRIVACY', 'REPORT');

-- CreateEnum
CREATE TYPE "PublicAletSubmissionStatus" AS ENUM ('NEW', 'IN_PROGRESS', 'CLOSED');

-- AlterTable
ALTER TABLE "public_alet_sessions" ADD COLUMN     "questions" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "public_alet_submissions" (
    "id" UUID NOT NULL,
    "reference" TEXT NOT NULL,
    "kind" "PublicAletSubmissionKind" NOT NULL,
    "category" TEXT NOT NULL,
    "status" "PublicAletSubmissionStatus" NOT NULL DEFAULT 'NEW',
    "priority" INTEGER NOT NULL,
    "restricted" BOOLEAN NOT NULL,
    "details" TEXT NOT NULL,
    "content_refs" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "notice_version" TEXT NOT NULL,
    "form_version" TEXT NOT NULL,
    "marketing_opt_in" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMP(3),
    "outcome" TEXT,
    "handled_by_user_id" UUID,

    CONSTRAINT "public_alet_submissions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public_alet_ratings" (
    "id" UUID NOT NULL,
    "rater_hash" TEXT NOT NULL,
    "helpful" BOOLEAN NOT NULL,
    "written_by_ai" BOOLEAN NOT NULL,
    "content_refs" TEXT[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "public_alet_ratings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public_alet_usage" (
    "day" TEXT NOT NULL,
    "questions" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "public_alet_usage_pkey" PRIMARY KEY ("day")
);

-- CreateIndex
CREATE UNIQUE INDEX "public_alet_submissions_reference_key" ON "public_alet_submissions"("reference");

-- CreateIndex
CREATE INDEX "public_alet_submissions_status_priority_created_at_idx" ON "public_alet_submissions"("status", "priority", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "public_alet_ratings_rater_hash_key" ON "public_alet_ratings"("rater_hash");
