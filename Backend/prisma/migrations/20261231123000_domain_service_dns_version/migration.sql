-- Monotonic version so ZoikoDomains can detect an updated published set and re-apply it.
ALTER TABLE "mail_domains" ADD COLUMN "service_dns_version" INTEGER NOT NULL DEFAULT 0;
