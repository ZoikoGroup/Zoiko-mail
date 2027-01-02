-- How often each part of the public chatbot is used, as daily totals.
CREATE TABLE "public_alet_counts" (
    "day" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "total" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "public_alet_counts_pkey" PRIMARY KEY ("day", "event")
);

-- What came of a closed request or report, so that they can be counted.
ALTER TABLE "public_alet_submissions" ADD COLUMN "result" TEXT;
