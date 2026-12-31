# ZDxZM Integration — Zoiko Mail side (change & rollback record)

**Branch:** `ZDxZM` (created from `feat/service-auth` @ `ab8577ebc098b3d0d6d25efa7fcf9f582dec5500`)
**Date:** 2026-12-31
**Paired repo:** ZoikoDomains, branch `ZDxZM` (see its own `docs/ZDxZM_CHANGES.md`)

Full backups of BOTH repos (all refs) taken before this branch:
`F:/CodeSpace/ZDxZM-backups/2026-12-31/zoikomail-FULL.bundle` (+ `RESTORE_FROM_BACKUP.txt`).

---

## What this branch does
Adds the **service API** that ZoikoDomains calls to provision and manage mailboxes/domains
inside a single Zoiko Mail "partner" workspace (tenant). All `/service/*` routes are dark
unless `SERVICE_API_ENABLED=true`.

## What CHANGED (by area)
- **Service module added:** `Backend/src/modules/service/*` — service auth token, mailbox
  lifecycle (create / password / suspend / restore / delete), SSO ticket issuance.
- **Service auth middleware:** `Backend/src/common/middleware/serviceAuthenticate.ts`;
  bearer tokens from `POST /service/auth/token`; JWT type changes in `common/types/jwt.ts`.
- **Service client tooling:** `Backend/scripts/create-service-client.ts`.
- **Domain service DNS:** `domain.service.ts/.routes.ts/.schema.ts` — admin edits records in
  Step-4 panel, Submit publishes (`serviceDnsPublishedAt` + `serviceDnsVersion`); service
  endpoint serves the published set.
- **Frontend:** `Frontend/components/domains/ServiceDnsPanel.tsx` (Submit, SPF-merge note,
  Purpose dropdown incl. OWNERSHIP), `Frontend/app/sso/*`, domain/auth hook updates.
- **Member cleanup (this session):** `Backend/src/modules/service/lifecycle.service.ts` —
  on mailbox delete, if it was the member's last mailbox, soft-remove the membership
  (`membershipService.remove`, owner-guarded, best-effort with a warn log).

## What was DESTROYED / is destructive
- **None.** All code is additive; no tables dropped.
- The member-cleanup change SOFT-removes a membership (status REMOVED + revokes refresh
  tokens) on last-mailbox delete — a behavior change, fully reversible by reverting the file.

## Prisma migrations added (additive; apply with `npx prisma migrate deploy`)
- `20261230120000_service_clients`
- `20261230130000_sso_tickets`
- `20261231120000_domain_service_dns`
- `20261231123000_domain_service_dns_version`

All additive (new tables / columns). Prisma does not auto-generate "down" migrations.

## Production env required
```
SERVICE_API_ENABLED=true
```
Plus a service client (clientId/secret) bound to the ZoikoDomains partner tenant + admin user
(create with `Backend/scripts/create-service-client.ts`).

---

## How to ROLL BACK safely

### Code (git-reversible)
- Not merged yet: **don't merge `ZDxZM`**. Running service remains on `feat/service-auth`.
- Discard branch: `git checkout feat/service-auth && git branch -D ZDxZM`.
- Undo after merge: `git revert <merge commit>`.
- Full restore from backup: `git clone zoikomail-FULL.bundle zoikomail-restored`.
- To disable the integration without reverting code: set `SERVICE_API_ENABLED=false`
  (all `/service/*` routes go dark).

### Database (migrations are additive)
- The added tables/columns are harmless if left in place after a code rollback.
- To fully remove them, restore the pre-migration DB backup, or drop the added tables
  manually (service_clients, sso_tickets, and the domain service-DNS columns).
