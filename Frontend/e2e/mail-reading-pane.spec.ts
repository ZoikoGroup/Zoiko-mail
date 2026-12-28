import { test, expect, type Page } from "@playwright/test";
import { json } from "./admin-harness";
import { openWebmail } from "./webmail-harness";

/**
 * The reading pane keeps an email inside itself: a long message never makes
 * the whole app scroll, a sender's dark text stays readable in the dark theme,
 * and the body's frame fits its content instead of showing its own scrollbar.
 */

// Headless Chrome hides scrollbars unless told not to, and they are under test.
test.use({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } });

const LONG = Array.from({ length: 120 }, (_, i) => `<p>Paragraph ${i} of a long message.</p>`).join("");
const QUOTE = '<div class="gmail_quote"><div>On Monday, Dana wrote:</div><blockquote><p>Earlier text</p></blockquote></div>';
const BOUNCE =
  '<html><body><p><b><font color="#000066" size="3">mx.google.com rejected your message</font></b></p><font color="#000000"><p>The address does not exist.</p></font><p id="plain">Unstyled text</p></body></html>';

async function openMessage(page: Page, htmlBody: string, theme: "light" | "dark" = "dark", conversation = false) {
  await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
  await openWebmail(page);
  const at = new Date().toISOString();
  const message = {
    id: "m1", subject: "Reading pane", snippet: "", status: "RECEIVED", sentAt: at, scheduledAt: null,
    threadId: conversation ? "t9" : null, authorUserId: "u2", fromAddress: "postmaster@example.test", fromName: "Postmaster",
    createdAt: at, updatedAt: at, textBody: "", htmlBody, hasAttachments: false, attachmentCount: 0, attachments: [],
    recipients: [{ id: "r1", email: "michael@acme.test", type: "TO", deliveryStatus: "DELIVERED" }],
    author: { id: "u2", email: "postmaster@example.test", displayName: "Postmaster" },
  };
  await page.route((url) => url.pathname === "/api/v1/mail/m1", (route) =>
    route.fulfill(json({ id: "item-m1", messageId: "m1", folder: "INBOX", isRead: true, isStarred: false, createdAt: at, updatedAt: at, labels: [], message }))
  );
  await page.route((url) => url.pathname === "/api/v1/threads/t9", (route) =>
    route.fulfill(json({ id: "t9", subject: "Reading pane", messages: [{ ...message, id: "older" }, message] }))
  );
  await page.getByText("Project update — Q4 planning").first().click();
  await expect(page.getByRole("article", { name: "Reading pane" })).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("iframe[title='Message body']").last()).toBeVisible();
}

/** Scrollbar thickness and size of the message's frame. */
const frameBox = (page: Page) =>
  page.locator("iframe[title='Message body']").last().evaluate((el) => {
    const frame = el as HTMLIFrameElement;
    // Gone for a moment while a message gives way to its conversation.
    const root = frame.contentDocument?.documentElement;
    if (!root) return { height: 0, vertical: -1, content: 0 };
    return { height: frame.clientHeight, vertical: frame.contentWindow!.innerWidth - root.clientWidth, content: root.scrollHeight };
  });

for (const conversation of [false, true]) {
  test(`a long ${conversation ? "conversation" : "message"} with quoted history scrolls in its pane, not the whole app`, async ({ page }) => {
    await openMessage(page, LONG + QUOTE, "dark", conversation);
    await expect.poll(async () => (await frameBox(page)).height).toBeGreaterThan(2000);
    const toggle = page.getByTitle("Show quoted text").last();
    // Reaching the hidden label is what a screen reader or find-in-page does.
    await toggle.locator(".sr-only").evaluate((el) => el.scrollIntoView());
    const moved = await page.evaluate(() => {
      window.scrollTo(0, 99_999);
      const shell = document.querySelector(".zm-webmail")!;
      return { page: window.scrollY, shell: shell.scrollTop, extra: document.documentElement.scrollHeight - window.innerHeight };
    });
    expect(moved).toEqual({ page: 0, shell: 0, extra: 0 });
    expect(await page.getByTestId("reading-scroll").evaluate((el) => el.scrollTop)).toBeGreaterThan(1000);
    await toggle.click();
    await expect(page.getByTestId("quoted-text").last().frameLocator("iframe").getByText("Earlier text")).toBeVisible();
  });
}

test("in the dark theme an email with its own colours sits on white, and follows a theme change", async ({ page }) => {
  await openMessage(page, BOUNCE);
  const surface = page.locator("[data-email-surface]");
  await expect(surface).toHaveAttribute("data-email-surface", "white");
  await expect(surface).toHaveCSS("background-color", "rgb(255, 255, 255)");
  const plain = page.frameLocator("iframe[title='Message body']").locator("#plain");
  await expect(plain).toHaveCSS("color", "rgb(31, 41, 55)");
  if (process.env.E2E_SCREENSHOTS) await page.screenshot({ path: `${process.env.E2E_SCREENSHOTS}/bounce-dark.png` });
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
  await expect(surface).toHaveAttribute("data-email-surface", "theme");
  await expect(plain).toHaveCSS("color", "rgb(14, 27, 46)");
});

test("an email without colours keeps the dark theme, and light mode adds no card", async ({ page }) => {
  await openMessage(page, '<p id="plain" style="border-color: red; color: inherit">Hello</p>');
  await expect(page.locator("[data-email-surface]")).toHaveAttribute("data-email-surface", "theme");
  await expect(page.frameLocator("iframe[title='Message body']").locator("#plain")).toHaveCSS("color", "rgb(232, 238, 247)");
});

test("light mode shows a coloured email as before, with no card", async ({ page }) => {
  await openMessage(page, BOUNCE, "light");
  await expect(page.locator("[data-email-surface]")).toHaveAttribute("data-email-surface", "theme");
});

test("the frame refits when the pane narrows and widens again", async ({ page }) => {
  await openMessage(page, `<p>${"words that wrap across lines ".repeat(60)}</p>`);
  await expect.poll(async () => (await frameBox(page)).height).toBeGreaterThan(100);
  const before = await frameBox(page);
  await page.setViewportSize({ width: 1050, height: 900 });
  await expect.poll(async () => (await frameBox(page)).height).toBeGreaterThan(before.height + 100);
  expect((await frameBox(page)).vertical).toBe(0);
  await page.setViewportSize({ width: 1600, height: 900 });
  await expect.poll(async () => (await frameBox(page)).height).toBe(before.height);
});

for (const [name, html, atLeast] of [
  ["a wide email", '<div style="width: 1200px">Fixed-width newsletter</div>', 20],
  ["an email over the old 4000px limit", LONG.repeat(2), 8000],
] as const) {
  test(`${name} has no vertical scrollbar of its own`, async ({ page }) => {
    await openMessage(page, html);
    await expect.poll(async () => (await frameBox(page)).height).toBeGreaterThan(atLeast);
    await expect.poll(async () => (await frameBox(page)).vertical).toBe(0);
  });
}

test("an email sized to the viewport does not grow each time the pane is resized", async ({ page }) => {
  await openMessage(page, '<div style="min-height: 100vh; padding: 30px 0">Full height</div>');
  await expect.poll(async () => (await frameBox(page)).height).toBeGreaterThan(20);
  await page.waitForTimeout(300);
  const before = (await frameBox(page)).height;
  for (const width of [1500, 1400, 1500, 1600]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(150);
  }
  expect((await frameBox(page)).height).toBe(before);
});
