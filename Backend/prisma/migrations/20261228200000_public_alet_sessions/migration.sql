-- CreateTable
CREATE TABLE "public_alet_sessions" (
    "id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "locale" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "public_alet_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public_alet_actions" (
    "id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "action" TEXT NOT NULL,
    "key" UUID NOT NULL,
    "input_hash" TEXT NOT NULL,
    "receipt" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "public_alet_actions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "public_alet_sessions_token_hash_key" ON "public_alet_sessions"("token_hash");

-- CreateIndex
CREATE INDEX "public_alet_sessions_expires_at_idx" ON "public_alet_sessions"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "public_alet_actions_session_id_key_key" ON "public_alet_actions"("session_id", "key");

-- AddForeignKey
ALTER TABLE "public_alet_actions" ADD CONSTRAINT "public_alet_actions_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "public_alet_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

