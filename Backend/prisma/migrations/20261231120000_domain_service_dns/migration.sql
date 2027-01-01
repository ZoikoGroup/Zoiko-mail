-- Admin-curated, editable DNS record set for the ZoikoDomains integration,
-- delivered to ZoikoDomains all at once only after the admin publishes.
ALTER TABLE "mail_domains" ADD COLUMN "service_dns_records" JSONB;
ALTER TABLE "mail_domains" ADD COLUMN "service_dns_published_at" TIMESTAMP(3);
