import { test, expect, type Page } from "@playwright/test";
import { json } from "./admin-harness";
import { openWebmail } from "./webmail-harness";

/** Read receipts between colleagues, as the sender and as the reader see them. */

const at = new Date().toISOString();
const PRIYA = { id: "r1", email: "priya@acme.test", type: "TO", deliveryStatus: "DELIVERED" };
const SAM = { id: "r2", email: "sam@acme.test", type: "CC", deliveryStatus: "DELIVERED" };

async function open(page: Page, options: { on: boolean; author: "u1" | "u2"; status?: string; recipients?: object[]; readers?: object[]; summary?: object | null }) {
  const asked: string[] = [];
  await openWebmail(page);
  const message = {
    id: "m1", subject: "Budget plan", snippet: "", status: options.status ?? "SENT", sentAt: at, scheduledAt: null, threadId: null,
    authorUserId: options.author, fromAddress: "x@acme.test", fromName: "Dana", createdAt: at, updatedAt: at, textBody: "Hello", htmlBody: null,
    hasAttachments: false, attachmentCount: 0, attachments: [], recipients: options.recipients ?? [PRIYA],
    author: { id: options.author, email: "x@acme.test", displayName: "Dana" },
  };
  const row = { id: "item-m1", messageId: "m1", folder: "SENT", isRead: true, isStarred: false, createdAt: at, updatedAt: at, labels: [], message };
  await page.route((url) => url.pathname === "/api/v1/mail/mailbox", (route) =>
    route.fulfill(json({ address: "michael@acme.test", storageUsed: 1, storageLimit: 100, readReceipts: options.on })));
  await page.route((url) => url.pathname === "/api/v1/mail/m1/read-receipts", (route) => {
    asked.push("receipts");
    return route.fulfill(json({ enabled: true, readers: options.readers ?? [] }));
  });
  await page.route((url) => url.pathname === "/api/v1/mail/m1", (route) => route.fulfill(json(row)));
  await page.route((url) => url.pathname === "/api/v1/mail" && url.searchParams.get("folder") === "SENT", (route) =>
    route.fulfill(json({ items: [{ ...row, readReceipt: options.summary ?? null }], pagination: { folder: "SENT", starredOnly: false, page: 1, limit: 25, total: 1, totalPages: 1 } })));
  await page.goto("/mail?folder=SENT");
  await page.getByRole("listitem").filter({ hasText: "Budget plan" }).getByText("Budget plan").click({ timeout: 60_000 });
  await expect(page.getByRole("article", { name: "Budget plan" })).toBeVisible({ timeout: 30_000 });
  return asked;
}

test("the sender sees when one colleague read it, in the message and in Sent", async ({ page }) => {
  await open(page, {
    on: true, author: "u1", readers: [{ name: "Priya Shah", email: PRIYA.email, readAt: at }],
    summary: { colleagues: 1, read: 1, lastReadAt: at },
  });
  await expect(page.getByTestId("read-receipts")).toHaveText(/Priya Shah: Read \d/);
  await expect(page.getByRole("listitem").filter({ hasText: "Budget plan" })).toContainText(/Read \d/);
});

test("several colleagues are counted, and named when opened", async ({ page }) => {
  await open(page, {
    on: true, author: "u1", recipients: [PRIYA, SAM],
    readers: [{ name: "Priya Shah", email: PRIYA.email, readAt: at }, { name: null, email: SAM.email, readAt: null }],
    summary: { colleagues: 2, read: 1, lastReadAt: at },
  });
  await expect(page.getByRole("listitem").filter({ hasText: "Budget plan" })).toContainText("Read by 1 of 2 colleagues");
  const receipts = page.getByTestId("read-receipts");
  await receipts.getByText("Read by 1 of 2 colleagues").click();
  await expect(receipts.getByText("sam@acme.test: No read recorded")).toBeVisible();
  await expect(receipts.getByText(/Priya Shah: Read \d/)).toBeVisible();
});

test("a colleague reading it is told that the sender can see so", async ({ page }) => {
  const asked = await open(page, { on: true, author: "u2" });
  await expect(page.getByText("The sender can see when you read this")).toBeVisible();
  expect(asked).toEqual([]);
});

test("nothing shows while receipts are off, or on mail from outside", async ({ page }) => {
  let asked = await open(page, { on: false, author: "u1" });
  await expect(page.getByTestId("read-receipts")).toHaveCount(0);
  expect(asked).toEqual([]);
  asked = await openOutside(page);
  await expect(page.getByText("The sender can see when you read this")).toHaveCount(0);
  await expect(page.getByTestId("read-receipts")).toHaveCount(0);
  expect(asked).toEqual([]);
});

/** Outside mail names one of its recipients as author; here, the reader. */
async function openOutside(page: Page) {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.evaluate(() => localStorage.clear());
  return open(page, { on: true, author: "u1", status: "RECEIVED" });
}
