-- When the mailbox's owner first read a colleague's message. Recorded only
-- while the workspace has read receipts on (General Settings), so existing
-- rows stay null.
ALTER TABLE "mailbox_messages" ADD COLUMN "first_read_at" TIMESTAMP(3);
