import { test, expect, type Page, type Route } from "@playwright/test";
import { json } from "./admin-harness";

/**
 * Alet's check and Sketch, the composer's two writing tools, in the browser
 * with a stubbed API, so the model can be slow, fail, or answer exactly what a
 * case needs. The real server and model are covered by
 * compose-writing-real.spec.ts and Backend/tests/assistant.writing.test.ts.
 */

const ME = "management@temveris.com";
const now = new Date("2026-10-17T10:00:00Z").toISOString();

const mail = (id: string, folder: string, status: string, htmlBody: string) => ({
  id: `item-${id}`, messageId: id, folder, isRead: true, isStarred: false, createdAt: now, updatedAt: now, labels: [],
  message: {
    id, subject: "Quarterly figures", textBody: "See below.", htmlBody, status, sentAt: now, scheduledAt: null, threadId: null,
    authorUserId: "u1", fromAddress: ME, fromName: null, createdAt: now,
    recipients: [{ id: "r1", email: "info@temveris.com", type: "TO", deliveryStatus: "DELIVERED" }],
    attachments: [], author: { id: "u1", email: "sam@temveris.com", displayName: "Sam" },
  },
});

interface Ask { path: string; draft?: string; prompt?: string; previous?: unknown; mailboxId?: string }
type Answer = (route: Route, ask: Ask, nth: number) => Promise<void>;
const REFINED = "<p>Hi Rahul,</p><p>I checked the <strong>report</strong>, and there are 3 mistakes.</p><ul><li><p>The totals are wrong.</p></li></ul>";
const refined = (html = REFINED): Answer => (route) => route.fulfill(json({ clean: false, html }));
const clean: Answer = (route) => route.fulfill(json({ clean: true }));
const EMAIL = { subject: "Request for Two Days of Leave", html: "<p>Dear Manager,</p><p>I would like two days of leave from [start date].</p><p>Best regards,<br>Sam</p>" };
const written = (email = EMAIL): Answer => (route) => route.fulfill(json(email));
const failure = (status: number, code: string, message: string): Answer => (route) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify({ success: false, error: { code, message } }) });

/** Signs in to a stubbed mailbox holding one message; returns what Sketch was asked. */
async function signIn(page: Page, answer: Answer, opened = mail("m1", "SENT", "SENT", "<p>See below.</p>")): Promise<Ask[]> {
  const asks: Ask[] = [];
  const draft = mail("d1", "DRAFTS", "DRAFT", "");
  await page.route((url) => url.pathname.startsWith("/api/v1/"), async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace("/api/v1", "");
    const method = request.method();
    const session = {
      accessToken: "stub", refreshToken: "stub", expiresIn: "12h",
      user: { id: "u1", email: "sam@temveris.com", displayName: "Sam" },
      tenant: { id: "t1", name: "Temveris", planCode: "starter" }, membership: { id: "m1", role: "MEMBER" }, workspace: "MEMBER",
    };
    if (path === "/assistant/check-draft" || path === "/assistant/sketch") {
      asks.push({ path: path.slice("/assistant/".length), ...request.postDataJSON() } as Ask);
      return answer(route, asks[asks.length - 1], asks.length).catch(() => undefined);
    }
    if (path === "/auth/login") return route.fulfill(json({ state: "SIGNED_IN", session, ...session }));
    if (path === "/auth/me") return route.fulfill(json({ ...session.user, tenant: session.tenant, membership: session.membership, workspace: "MEMBER" }));
    if (path === "/mail/send-as") return route.fulfill(json({ mailboxes: [{ id: "mb1", address: ME, type: "USER", shared: false, sendSuspended: false }] }));
    if (path === "/mail/signature") return route.fulfill(json({ signature: "Sam Lee\nTemveris" }));
    if (path === "/mail/mailbox") return route.fulfill(json({ id: "mb1", address: ME }));
    if (path === "/mail" && method === "GET") {
      const { textBody: _t, htmlBody: _h, attachments: _a, ...rest } = opened.message;
      void _t; void _h; void _a;
      const item = { ...opened, message: { ...rest, snippet: "See below.", updatedAt: now, hasAttachments: false, attachmentCount: 0 } };
      return route.fulfill(json({ items: [item], pagination: { folder: "SENT", starredOnly: false, page: 1, limit: 25, total: 1, totalPages: 1 } }));
    }
    if (path === `/mail/${opened.messageId}` && method === "GET") return route.fulfill(json(opened));
    if (path === "/mail/drafts" || path === "/mail/drafts/d1" || path === "/mail/m1/reply") return route.fulfill(json(draft));
    return route.fulfill(json({ items: [], count: 0, counts: {}, labels: [] }));
  });
  await page.goto("/login");
  await page.getByLabel("Email address").fill(ME);
  await page.getByLabel("Password", { exact: true }).fill("Password123!");
  await page.getByRole("button", { name: "Log In", exact: true }).click();
  await expect(page).toHaveURL(/\/mail$/, { timeout: 60_000 });
  return asks;
}

const composer = (page: Page) => page.getByRole("dialog", { name: /^(New message|Reply|Edit draft)$/ });
const editor = (page: Page) => composer(page).locator(".ProseMirror");
const aletButton = (page: Page) => composer(page).getByRole("button", { name: "Alet", exact: true });
const sketchButton = (page: Page) => composer(page).getByRole("button", { name: "Sketch", exact: true });
const subjectBox = (page: Page) => composer(page).getByLabel("Subject");
const popup = (page: Page) => page.getByRole("dialog", { name: /^(Alet|Sketch)$/ });
const undoButton = (page: Page) => composer(page).getByRole("button", { name: "Undo", exact: true });
const inPopup = (page: Page, name: string) => popup(page).getByRole("button", { name, exact: true });

async function compose(page: Page, ...paragraphs: string[]) {
  await page.getByRole("button", { name: /^compose$/i }).first().click();
  await expect(composer(page)).toBeVisible();
  await expect(editor(page)).toContainText("Sam Lee");
  await editor(page).locator("p").first().click();
  for (let i = 0; i < paragraphs.length; i++) {
    if (i) await page.keyboard.press("Enter");
    await page.keyboard.type(paragraphs[i]);
  }
}

const DRAFT = ["hi rahul,", "i has checked the report and their are 3 mistake", "totals is wrong"];

test("Alet shows its corrections first, and changes the draft only on Apply Changes, which Undo takes back", async ({ page }, info) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const asks = await signIn(page, async (route, ask, nth) => { await held; await refined()(route, ask, nth); });
  await compose(page, ...DRAFT);
  const before = await editor(page).innerHTML();

  await aletButton(page).click();
  await expect(popup(page)).toContainText("Alet is checking your email");
  await expect(popup(page).getByTestId("writing-loading")).toBeVisible();
  await expect(inPopup(page, "Apply Changes")).toBeDisabled();
  await page.screenshot({ path: info.outputPath("loading.png") });
  release();

  const changes = popup(page).getByTestId("writing-changes");
  await expect(changes.locator("ins").first()).toBeVisible();
  await expect(changes.locator("del").filter({ hasText: "their" })).toHaveCount(1);
  await expect(popup(page)).toContainText(/\d+ suggested changes/);
  await expect(popup(page)).toContainText("Your signature stays as it is");
  // Every paragraph went, the signature did not.
  expect(asks).toEqual([{ path: "check-draft", draft: DRAFT.map((p) => `<p>${p}</p>`).join("") }]);
  expect(await editor(page).innerHTML()).toBe(before);
  await expect(page).toHaveURL(/\/mail$/);
  await page.waitForTimeout(400);
  await page.screenshot({ path: info.outputPath("dark.png") });
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
  await page.waitForTimeout(400);
  await page.screenshot({ path: info.outputPath("light.png") });

  const text = popup(page).getByTestId("writing-text");
  await inPopup(page, "Original").click();
  await expect(text).toContainText("i has checked");
  await inPopup(page, "Corrected").click();
  await expect(text).toContainText("there are 3 mistakes");
  await expect(text.locator("strong")).toHaveText("report");
  await inPopup(page, "Apply Changes").click();
  await expect(popup(page)).toBeHidden();
  await expect(editor(page)).toContainText("there are 3 mistakes");
  await expect(editor(page)).toContainText("Sam Lee");
  await expect(editor(page)).not.toContainText("i has checked");

  await undoButton(page).click();
  expect(await editor(page).innerHTML()).toBe(before);
  await expect(undoButton(page)).toBeHidden();
});

test("Cancel, Escape, the X and a click outside leave the draft alone and the composer open", async ({ page }) => {
  await signIn(page, refined());
  await compose(page, ...DRAFT);
  const before = await editor(page).innerHTML();
  const ways = [
    () => inPopup(page, "Cancel").click(),
    () => page.keyboard.press("Escape"),
    () => inPopup(page, "Close Alet").click(),
    () => page.mouse.click(5, 5),
  ];
  for (const leave of ways) {
    await aletButton(page).click();
    await expect(popup(page).getByTestId("writing-changes")).toBeVisible();
    await leave();
    await expect(popup(page)).toBeHidden();
    await expect(composer(page)).toBeVisible();
    await expect(aletButton(page)).toBeFocused();
    expect(await editor(page).innerHTML()).toBe(before);
  }
});

test("an answer that arrives after Cancel is dropped", async ({ page }) => {
  await signIn(page, async (route, ask, nth) => {
    if (nth === 1) { await new Promise((r) => setTimeout(r, 1500)); return refined("<p>Late one.</p>")(route, ask, nth); }
    await new Promise((r) => setTimeout(r, 3000));
    return refined("<p>Second one.</p>")(route, ask, nth);
  });
  await compose(page, "helo");
  await aletButton(page).click();
  await inPopup(page, "Cancel").click();
  await aletButton(page).click();
  await page.waitForTimeout(2200);
  await expect(popup(page)).not.toContainText("Late one");
  await expect(popup(page)).toContainText("Second one", { timeout: 10_000 });
});

test("Regenerate asks for another version, and keeps the last one when that fails", async ({ page }) => {
  const asks = await signIn(page, (route, ask, nth) =>
    nth === 3 ? failure(503, "ASSISTANT_UNAVAILABLE", "The AI assistant is busy right now.")(route, ask, nth) : refined(`<p>Version ${nth}.</p>`)(route, ask, nth));
  await compose(page, "helo");
  await aletButton(page).click();
  await expect(popup(page)).toContainText("Version 1.");
  await inPopup(page, "Regenerate").click();
  await expect(popup(page)).toContainText("Version 2.");
  expect(asks[1]).toEqual({ path: "check-draft", draft: "<p>helo</p>", previous: "<p>Version 1.</p>" });
  await inPopup(page, "Regenerate").click();
  await expect(popup(page).getByRole("alert")).toContainText("busy right now");
  await expect(popup(page).getByTestId("writing-changes")).toContainText("Version 2.");
  await inPopup(page, "Apply Changes").click();
  await expect(editor(page)).toContainText("Version 2.");
});

test("Copy copies the refined email with its formatting and as text", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await signIn(page, refined());
  await compose(page, "helo");
  await aletButton(page).click();
  await inPopup(page, "Copy").click();
  await expect(inPopup(page, "Copied")).toBeVisible();
  const [html, text] = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    return Promise.all(["text/html", "text/plain"].map(async (type) => (await item.getType(type)).text()));
  });
  expect(html).toContain("<strong>report</strong>");
  expect(text).toContain("I checked the report, and there are 3 mistakes.");
  await expect(editor(page)).toContainText("helo");
});

test("a failure is explained and can be tried again; a refusal only closes", async ({ page }) => {
  await signIn(page, (route, ask, nth) =>
    nth === 1 ? failure(503, "ASSISTANT_UNAVAILABLE", "The AI assistant is busy right now.")(route, ask, nth)
    : nth === 2 ? refined()(route, ask, nth)
    : failure(403, "ASSISTANT_POLICY_DENIED", "Your workspace has turned this off.")(route, ask, nth));
  await compose(page, "helo");
  await aletButton(page).click();
  await expect(popup(page).getByRole("alert")).toContainText("busy right now. Your email has not been changed.");
  await inPopup(page, "Try Again").click();
  await expect(inPopup(page, "Apply Changes")).toBeEnabled();
  await inPopup(page, "Cancel").click();
  await aletButton(page).click();
  await expect(popup(page).getByRole("alert")).toContainText("turned this off");
  await expect(inPopup(page, "Try Again")).toHaveCount(0);
});

test("an email with no mistakes says so, with nothing to apply; an empty one is not sent to the model", async ({ page }, info) => {
  const asks = await signIn(page, clean);
  await compose(page);
  await aletButton(page).click();
  await expect(popup(page)).toContainText("Write your message first");
  expect(asks).toHaveLength(0);
  await inPopup(page, "Close").click();
  await editor(page).locator("p").first().click();
  await page.keyboard.type("Hi Sam, the report is ready.");
  await aletButton(page).click();
  await expect(popup(page)).toContainText("No grammatical errors found. You can proceed with sending your email.");
  await expect(inPopup(page, "Apply Changes")).toHaveCount(0);
  await page.waitForTimeout(400);
  await page.screenshot({ path: info.outputPath("clean.png") });
  await inPopup(page, "Close").click();
  await expect(editor(page)).toContainText("Hi Sam, the report is ready.");
});

test("works in a reply, and keeps the keyboard inside the popup", async ({ page }) => {
  await signIn(page, refined());
  await page.getByText("Quarterly figures").first().click();
  await page.getByTitle("Reply", { exact: true }).click({ timeout: 60_000 });
  await editor(page).locator("p").first().click();
  await page.keyboard.type("thx for figures");
  await aletButton(page).click();
  await expect(inPopup(page, "Apply Changes")).toBeEnabled();
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press(i < 9 ? "Tab" : "Shift+Tab");
    expect(await popup(page).evaluate((el) => el.contains(document.activeElement))).toBe(true);
  }
  await inPopup(page, "Apply Changes").click();
  await expect(editor(page)).toContainText("there are 3 mistakes");
});

test("a reopened draft keeps the message it quotes", async ({ page }) => {
  const quoted = '<p>On Fri, 16 Oct 2026, Ana wrote:</p><blockquote><p>Whats the total?</p></blockquote>';
  const asks = await signIn(page, refined("<p>It is 40.</p>"), mail("d1", "DRAFTS", "DRAFT", `<p>its 40</p><p>--</p><p>Sam Lee</p>${quoted}`));
  await page.getByRole("button", { name: /^Drafts/ }).first().click();
  await page.getByText("Quarterly figures").first().click();
  await page.getByRole("button", { name: "Edit draft" }).click();
  await aletButton(page).click();
  await expect(popup(page)).toContainText("Your signature and the quoted message stay as they are");
  expect(asks).toEqual([{ path: "check-draft", draft: "<p>its 40</p>" }]);
  await inPopup(page, "Apply Changes").click();
  await expect(editor(page)).toContainText("It is 40.");
  await expect(editor(page)).toContainText("Sam Lee");
  await expect(editor(page).locator("blockquote")).toHaveText("Whats the total?");
});

test("fits a phone and a short window, with every action on screen for a long email", async ({ page }, info) => {
  await signIn(page, refined(Array.from({ length: 30 }, (_, i) => `<p>Paragraph ${i} of a long refined email.</p>`).join("")));
  await compose(page, "helo");
  for (const [name, width, height] of [["phone", 390, 844], ["short", 1100, 480]] as const) {
    await page.setViewportSize({ width, height });
    await aletButton(page).scrollIntoViewIfNeeded();
    await aletButton(page).click();
    await expect(inPopup(page, "Apply Changes")).toBeEnabled();
    await page.waitForTimeout(400);
    await page.screenshot({ path: info.outputPath(`${name}.png`) });
    for (const button of ["Close Alet", "Apply Changes", "Regenerate", "Copy", "Cancel"]) await expect(inPopup(page, button)).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await inPopup(page, "Cancel").click();
  }
});

// ── Sketch ─────────────────────────────────────────────────────────────────

const REQUEST = "Write a professional email requesting two days of leave";
const promptBox = (page: Page) => popup(page).getByLabel("What should the email say?");

test("Sketch writes the described email with its subject, and Undo takes both back", async ({ page }, info) => {
  const asks = await signIn(page, written());
  await compose(page);
  await subjectBox(page).fill("Old subject");
  await sketchButton(page).click();
  await expect(promptBox(page)).toBeFocused();
  await expect(inPopup(page, "Generate")).toBeDisabled();
  expect(asks).toHaveLength(0); // nothing is asked until Generate
  await page.waitForTimeout(400);
  await page.screenshot({ path: info.outputPath("ask.png") });
  await promptBox(page).fill(REQUEST);
  await inPopup(page, "Generate").click();
  await expect(popup(page).getByTestId("sketch-subject")).toContainText("Request for Two Days of Leave");
  await expect(popup(page).getByTestId("writing-text")).toContainText("I would like two days of leave");
  await expect(popup(page)).toContainText("Fill in before you send: [start date]");
  expect(asks).toEqual([{ path: "sketch", prompt: REQUEST }]);
  await expect(subjectBox(page)).toHaveValue("Old subject");
  await page.screenshot({ path: info.outputPath("written.png") });

  await inPopup(page, "Apply Changes").click();
  await expect(popup(page)).toBeHidden();
  await expect(subjectBox(page)).toHaveValue("Request for Two Days of Leave");
  await expect(editor(page)).toContainText("I would like two days of leave");
  await expect(editor(page)).toContainText("Sam Lee");
  await undoButton(page).click();
  await expect(subjectBox(page)).toHaveValue("Old subject");
  await expect(editor(page)).not.toContainText("two days of leave");
  await expect(editor(page)).toContainText("Sam Lee");
});

test("a request typed in the email itself is taken as the description, and replaced by the email", async ({ page }) => {
  const asks = await signIn(page, written());
  await compose(page, REQUEST);
  await sketchButton(page).click();
  await expect(promptBox(page)).toHaveValue(REQUEST);
  await promptBox(page).press("Enter");
  await expect(popup(page)).toContainText("Applying it replaces what you have written");
  expect(asks).toEqual([{ path: "sketch", prompt: REQUEST }]);
  await inPopup(page, "Apply Changes").click();
  await expect(editor(page)).toContainText("Dear Manager,");
  await expect(editor(page)).not.toContainText("Write a professional email");
});

test("Sketch regenerates, starts afresh for a changed description, recovers from a failure, and keeps the text on Cancel", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const asks = await signIn(page, (route, ask, nth) =>
    nth === 1 ? failure(503, "ASSISTANT_UNAVAILABLE", "The AI assistant is busy right now.")(route, ask, nth)
    : written({ subject: `Subject ${nth}`, html: `<p>Email ${nth}.</p>` })(route, ask, nth));
  await compose(page, "My own words.");
  await sketchButton(page).click();
  await expect(promptBox(page)).toHaveValue(""); // an email, not a request
  await promptBox(page).fill("Thank Ana");
  await inPopup(page, "Generate").click();
  await expect(popup(page).getByRole("alert")).toContainText("busy right now. Your email has not been changed.");
  await inPopup(page, "Generate").click();
  await expect(popup(page)).toContainText("Email 2.");
  await inPopup(page, "Regenerate").click();
  await expect(popup(page)).toContainText("Email 3.");
  expect(asks[2]).toEqual({ path: "sketch", prompt: "Thank Ana", previous: { subject: "Subject 2", html: "<p>Email 2.</p>" } });
  await promptBox(page).fill("Thank Ben");
  await inPopup(page, "Generate").click();
  await expect(popup(page)).toContainText("Email 4.");
  expect(asks[3]).toEqual({ path: "sketch", prompt: "Thank Ben" });
  await inPopup(page, "Copy").click();
  await expect(inPopup(page, "Copied")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("Subject: Subject 4");
  await inPopup(page, "Cancel").click();
  await expect(composer(page)).toBeVisible();
  await expect(editor(page)).toContainText("My own words.");
  await expect(subjectBox(page)).toHaveValue("");
});

test("Sketch in a reply keeps the conversation's subject, and fits a phone", async ({ page }, info) => {
  await signIn(page, written());
  await page.getByText("Quarterly figures").first().click();
  await page.getByTitle("Reply", { exact: true }).click({ timeout: 60_000 });
  await expect(subjectBox(page)).toHaveValue("Re: Quarterly figures");
  await sketchButton(page).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await promptBox(page).fill(REQUEST);
  await inPopup(page, "Generate").click();
  await expect(popup(page).getByTestId("sketch-subject")).toContainText("Re: Quarterly figures");
  await page.waitForTimeout(400);
  await page.screenshot({ path: info.outputPath("phone-sketch.png") });
  for (const button of ["Close Sketch", "Apply Changes", "Regenerate", "Copy", "Cancel"]) await expect(inPopup(page, button)).toBeInViewport({ ratio: 1 });
  await inPopup(page, "Apply Changes").click();
  await expect(subjectBox(page)).toHaveValue("Re: Quarterly figures");
  await expect(editor(page)).toContainText("Dear Manager,");
});
