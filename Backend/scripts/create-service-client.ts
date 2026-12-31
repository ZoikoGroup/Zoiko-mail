/**
 * Seed one ServiceClient and print its credentials once.
 *
 * Usage:
 *   tsx scripts/create-service-client.ts "<label>" "<tenantId>" "<membershipId>" ["scope1,scope2"]
 *
 * The clientSecret is shown only here — store it in ZoikoDomains' secret store.
 * Uses a raw PrismaClient (not the tenant-scoped proxy) because a service
 * client belongs to no tenant session.
 */
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcrypt";
import { randomBytes, randomUUID } from "node:crypto";

const BCRYPT_ROUNDS = 12;
const prisma = new PrismaClient();

async function main() {
  const [label, tenantId, membershipId, scopeCsv = ""] = process.argv.slice(2);
  if (!label || !tenantId || !membershipId) {
    throw new Error('usage: tsx scripts/create-service-client.ts "<label>" "<tenantId>" "<membershipId>" ["scope1,scope2"]');
  }

  const clientId = "zd_" + randomUUID().replace(/-/g, "");
  const clientSecret = randomBytes(32).toString("base64url");
  const secretHash = await bcrypt.hash(clientSecret, BCRYPT_ROUNDS);
  const scopes = scopeCsv.split(",").map((s) => s.trim()).filter(Boolean);

  const client = await prisma.serviceClient.create({
    data: { clientId, secretHash, label, tenantId, membershipId, scopes },
    select: { id: true, clientId: true, label: true, scopes: true },
  });

  console.log("Service client created:");
  console.log("  id          :", client.id);
  console.log("  label       :", client.label);
  console.log("  scopes      :", client.scopes.join(", ") || "(none)");
  console.log("  clientId    :", client.clientId);
  console.log("  clientSecret:", clientSecret, "  <-- shown once; store it securely");
}

main()
  .then(() => prisma.$disconnect().then(() => process.exit(0)))
  .catch(async (error) => {
    console.error(error);
    await prisma.$disconnect();
    process.exit(1);
  });
