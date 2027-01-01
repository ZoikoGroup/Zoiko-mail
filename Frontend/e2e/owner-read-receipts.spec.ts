import { test, expect } from "@playwright/test";
import { json } from "./admin-harness";

/**
 * The owner's read receipts switch. An admin can change the same setting, so
 * this page sends it only when it was switched here.
 */
test("saves read receipts when switched, and leaves it out of any other save", async ({ page }) => {
  const session = {
    accessToken: "stub-access-token", refreshToken: "stub-refresh-token", expiresIn: "12h",
    user: { id: "u1", email: "owner@zoiko.test", displayName: "Owner" },
    tenant: { id: "t1", name: "Acme Corp", planCode: "starter", status: "ACTIVE", timezone: "UTC", language: "en", allowedDomains: [] },
    membership: { id: "m1", role: "OWNER" },
    workspace: "OWNER",
  };
  let readReceipts = false;
  const sent: Record<string, unknown>[] = [];
  await page.route((url) => url.pathname.startsWith("/api/v1/"), (route) => {
    const path = new URL(route.request().url()).pathname.replace("/api/v1", "");
    if (path === "/auth/login") return route.fulfill(json({ state: "SIGNED_IN", session, ...session }));
    if (path === "/auth/me") return route.fulfill(json({ ...session.user, tenant: session.tenant, membership: session.membership, workspace: "OWNER" }));
    if (path === "/tenants/settings/general") {
      if (route.request().method() === "PATCH") {
        const body = route.request().postDataJSON() as Record<string, unknown>;
        sent.push(body);
        if (typeof body.readReceipts === "boolean") readReceipts = body.readReceipts;
      }
      return route.fulfill(json({ emailNotifications: true, digestFrequency: "daily", theme: "light", readReceipts, timezone: "UTC", language: "en" }));
    }
    if (path === "/tenants/current") return route.fulfill(json(session.tenant));
    return route.fulfill(json({ items: [], count: 0 }));
  });
  await page.goto("/login/admin");
  await page.getByPlaceholder("name@company.com").fill("owner@zoiko.test");
  await page.getByPlaceholder("Enter your password").fill("Password123!");
  await page.getByRole("button", { name: "Log In", exact: true }).click();
  await expect(page).toHaveURL(/\/owner/, { timeout: 60_000 });

  await page.goto("/owner/general-settings");
  const toggle = page.getByRole("switch", { name: "Show senders when colleagues read their mail" });
  const save = page.getByRole("button", { name: /save/i });
  await expect(toggle).toHaveAttribute("aria-checked", "false", { timeout: 60_000 });
  await toggle.click();
  await save.click();
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]).toMatchObject({ readReceipts: true });
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await page.reload();
  await expect(toggle).toHaveAttribute("aria-checked", "true", { timeout: 60_000 });

  await save.click();
  await expect.poll(() => sent.length).toBe(2);
  expect(sent[1]).not.toHaveProperty("readReceipts");
});
