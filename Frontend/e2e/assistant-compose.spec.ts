import { test, expect, type Page } from "@playwright/test";
import { json } from "./admin-harness";
import { emailFromAnswer } from "../lib/answer-email";

/**
 * Compose Email, under each of Alet's answers: the answer opens as a new email
 * over the chat. In the browser with a stubbed API; the real server, model and
 * delivery are covered by assistant-compose-real.spec.ts.
 */

const ME = "management@temveris.com";
const CHAT = "11111111-1111-4111-8111-111111111111";
const now = new Date("2026-10-17T10:00:00Z").toISOString();

// As the model writes them.
const DRAFT = [
  "Here's a draft for your email:", "", "**Subject:** Steps to Set Up a VPN", "", "**Body:**", "", "Hi Team,", "",
  "Please follow **all** the steps below:", "", "1. Visit [the VPN page](https://example.com/vpn).", "2. Install the client.", "",
  "It works for:", "", "- Windows", "- Mac", "", "Thank you for your *help* & patience.", "",
  "Best regards,  ", "[Your Name]  ", "[Your Position]  ", "", "Feel free to customize any part of this draft to better fit your style!",
].join("\n");
const SUMMARY = "A good meeting agenda should include:\n\n- **Clear objectives**: say why you meet.\n\n- **Roles**: say who leads.\n\nKeep it short.";
const TWO = "Here are two versions:\n\n**Formal:**\n\nSubject: Thank You\n\nDear Sir,\n\nThank you for the order.\n\nRegards,\nSam\n\n---\n\n**Friendly:**\n\nSubject: Thanks!\n\nHi,\n\nThanks for the order!\n\nCheers,\nSam";

test.describe("an answer as an email", () => {
  test("takes the email out of what Alet says around it", () => {
    const email = emailFromAnswer(DRAFT);
    expect(email.subject).toBe("Steps to Set Up a VPN");
    expect(email.html).toBe(
      "<p>Hi Team,</p><p>Please follow <strong>all</strong> the steps below:</p>" +
        '<ol><li><p>Visit <a href="https://example.com/vpn">the VPN page</a>.</p></li><li><p>Install the client.</p></li></ol>' +
        "<p>It works for:</p><ul><li><p>Windows</p></li><li><p>Mac</p></li></ul>" +
        "<p>Thank you for your <em>help</em> &amp; patience.</p><p>Best regards,<br>[Your Name]<br>[Your Position]</p>"
    );
    expect(email.text).toContain("1. Visit the VPN page (https://example.com/vpn).\n2. Install the client.");
    expect(email.text).toMatch(/^Hi Team,\n\nPlease follow all/);
  });

  test("reads the other ways Alet sets out an email", () => {
    const fenced = emailFromAnswer("Here's a clearer version of your message:\n\n---\n\n**Subject:** Report\n\nHi John,\n\nThe report is late.\n\nBest regards,  \n[Your Name]  \n\n--- \n\nFeel free to replace \"[Your Name]\" with your actual name.");
    expect(fenced).toMatchObject({ subject: "Report", html: "<p>Hi John,</p><p>The report is late.</p><p>Best regards,<br>[Your Name]</p>" });
    // Sign-off and name apart, then a remark.
    const apart = emailFromAnswer("**Subject:** Overdue\n\n**Body:**\n\nDear Client,\n\nYour invoice is overdue.\n\nBest regards,\n\n[Your Name]  \n[Your Company]\n\nFeel free to fill in the placeholders with the appropriate details before sending.");
    expect(apart.html).toBe("<p>Dear Client,</p><p>Your invoice is overdue.</p><p>Best regards,</p><p>[Your Name]<br>[Your Company]</p>");
    // In a code box, without blank lines, and in German.
    const boxed = emailFromAnswer("Sure:\n\n```\nSubject: Hello\nHi Priya,\n\nSee you on Monday.\n\nThanks,\nSam\n```");
    expect(boxed).toMatchObject({ subject: "Hello", html: "<p>Hi Priya,</p><p>See you on Monday.</p><p>Thanks,<br>Sam</p>" });
    expect(emailFromAnswer("**Betreff:** Lieferung am 5. Januar\n\nSehr geehrter Kunde,\n\nIhre Lieferung kommt.\n\nMit freundlichen Grüßen,  \n[Ihr Name]")).toMatchObject({ subject: "Lieferung am 5. Januar" });
    // No subject line.
    expect(emailFromAnswer("Here's a clearer version:\n\nHi John,\n\nThe report is late.\n\nBest,\nSam\n\nLet me know if you want it shorter.").html).toBe("<p>Hi John,</p><p>The report is late.</p><p>Best,<br>Sam</p>");
  });

  test("leaves out nothing that belongs to the answer", () => {
    expect(emailFromAnswer(SUMMARY)).toMatchObject({
      subject: "",
      html: "<p>A good meeting agenda should include:</p><ul><li><p><strong>Clear objectives</strong>: say why you meet.</p></li><li><p><strong>Roles</strong>: say who leads.</p></li></ul><p>Keep it short.</p>",
    });
    // Two versions: which one is the member's choice, so both are there.
    const two = emailFromAnswer(TWO);
    expect(two.subject).toBe("");
    for (const words of ["two versions", "Dear Sir", "Friendly", "Cheers"]) expect(two.html).toContain(words);
    // No sign-off: the greeting is not mistaken for one, and nothing goes.
    expect(emailFromAnswer("Subject: Move\n\n## Office move\n\nDear Team,\n\nWe are moving on **12 January**. More soon.").html).toBe("<h2>Office move</h2><p>Dear Team,</p><p>We are moving on <strong>12 January</strong>. More soon.</p>");
    expect(emailFromAnswer("Subject: Hi\n\nHi Jo,\n\nAll is well here.\n\nBest,\nSam\n\nP.S. Bring the signed form with you on Monday.").html).toContain("P.S. Bring");
  });

  test("never lets an answer bring in markup or a script link", () => {
    const { html } = emailFromAnswer('<img src=x onerror="alert(1)"> **<b>hi</b>** [click](javascript:alert(1)) [ok](https://a.com/?q="><script>)');
    expect(html).not.toMatch(/<img|<b>|<script|javascript:/);
    expect(html).toContain("&lt;img");
  });
});

interface Saved { method: string; path: string; body: Record<string, unknown> & { recipients?: { to: string[] } } }

async function openChat(page: Page, answers = [DRAFT, SUMMARY]): Promise<Saved[]> {
  const saved: Saved[] = [];
  let drafts = 0;
  await page.route((url) => url.pathname.startsWith("/api/v1/"), async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace("/api/v1", "");
    const method = request.method();
    const session = {
      accessToken: "stub", refreshToken: "stub", expiresIn: "12h",
      user: { id: "u1", email: "sam@temveris.com", displayName: "Sam" },
      tenant: { id: "t1", name: "Temveris", planCode: "starter" }, membership: { id: "m1", role: "MEMBER" }, workspace: "MEMBER",
    };
    const chat = { id: CHAT, title: "VPN", createdAt: now, updatedAt: now };
    if (path.startsWith("/mail/drafts")) {
      const body = method === "DELETE" || path.endsWith("/send") ? {} : request.postDataJSON();
      saved.push({ method, path, body });
      // As the real server: no draft without a recipient.
      if (method === "POST" && path === "/mail/drafts" && !body.recipients?.to?.length)
        return route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid" } }) });
      const id = path.split("/")[3] ?? `d${++drafts}`;
      return route.fulfill(json({ id: `item-${id}`, messageId: id, folder: "DRAFTS", message: { id, recipients: [], attachments: [] } }));
    }
    if (path === "/auth/login") return route.fulfill(json({ state: "SIGNED_IN", session, ...session }));
    if (path === "/auth/me") return route.fulfill(json({ ...session.user, tenant: session.tenant, membership: session.membership, workspace: "MEMBER" }));
    if (path === "/mail/send-as") return route.fulfill(json({ mailboxes: [{ id: "mb1", address: ME, type: "USER", shared: false, sendSuspended: false }] }));
    if (path === "/mail/signature") return route.fulfill(json({ signature: "Sam Lee\nTemveris" }));
    if (path === "/mail/mailbox") return route.fulfill(json({ id: "mb1", address: ME }));
    if (path === "/mail/recipient-suggestions") return route.fulfill(json([]));
    if (path === "/assistant/conversations") return route.fulfill(json([chat]));
    if (path === `/assistant/conversations/${CHAT}`)
      return route.fulfill(json({ ...chat, messages: answers.flatMap((content, i) => [
        { id: `q${i}`, role: "USER", content: `Question ${i + 1}`, createdAt: now, attachments: [] },
        { id: `a${i}`, role: "ASSISTANT", content, createdAt: now, attachments: [] },
      ]) }));
    return route.fulfill(json({ items: [], count: 0, counts: {}, labels: [], pagination: { page: 1, limit: 25, total: 0, totalPages: 1 } }));
  });
  await page.goto("/login");
  await page.getByLabel("Email address").fill(ME);
  await page.getByLabel("Password", { exact: true }).fill("Password123!");
  await page.getByRole("button", { name: "Log In", exact: true }).click();
  await expect(page).toHaveURL(/\/mail$/, { timeout: 60_000 });
  await page.getByRole("navigation", { name: "Workspace sections" }).first().getByRole("link", { name: "Alet", exact: true }).click();
  await page.getByTestId("assistant-conversations").first().getByRole("button", { name: /^VPN/ }).click();
  await expect(page.getByTestId("assistant-answer")).toHaveCount(answers.length, { timeout: 60_000 });
  return saved;
}

const composer = (page: Page) => page.getByRole("dialog", { name: "New message" });
const editor = (page: Page) => composer(page).locator(".ProseMirror");
const question = (page: Page) => page.getByRole("dialog", { name: "Close this email?" });
const composeEmail = (page: Page, answer = 0) => page.getByTestId("assistant-answer").nth(answer).getByRole("button", { name: "Compose Email" });
const closeButton = (page: Page) => composer(page).getByRole("button", { name: "Close", exact: true });
async function addTo(page: Page, address: string) {
  const to = composer(page).getByTestId("compose-to").locator("input");
  await to.fill(address);
  await to.press("Enter");
}
async function typeFirst(page: Page, words: string) {
  await editor(page).locator("p").first().click();
  await page.keyboard.press("Home");
  await page.keyboard.type(words);
}

test("opens the answer in the composer over the chat, formatted and with its subject, and sends it", async ({ page }, info) => {
  const saved = await openChat(page);
  await expect(page.getByRole("button", { name: "Compose Email" })).toHaveCount(2);
  await expect(page.getByTestId("assistant-question").getByRole("button", { name: "Compose Email" })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("button-dark.png") });
  await composeEmail(page).click();

  await expect(composer(page).getByLabel("Subject")).toHaveValue("Steps to Set Up a VPN");
  await expect(editor(page).locator("ol > li")).toHaveCount(2);
  await expect(editor(page).locator("ul > li")).toHaveCount(2);
  await expect(editor(page).locator("strong")).toHaveText("all");
  await expect(editor(page).locator("a")).toHaveAttribute("href", "https://example.com/vpn");
  await expect(editor(page)).toContainText("Sam Lee");
  await expect(editor(page)).not.toContainText(/Here's a draft|Feel free|Body:|\*\*/);
  await expect(page).toHaveURL(new RegExp(`/mail/alet\\?c=${CHAT}$`));
  await page.waitForTimeout(300);
  await page.screenshot({ path: info.outputPath("composer-dark.png") });
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
  await page.waitForTimeout(300);
  await page.screenshot({ path: info.outputPath("composer-light.png") });

  await addTo(page, "priya@example.com");
  await typeFirst(page, "Edited. ");
  await composer(page).getByRole("button", { name: "Send", exact: true }).click();
  await expect(composer(page)).toBeHidden();
  await expect(page.getByRole("status").filter({ hasText: "Email sent." })).toBeVisible();
  await page.screenshot({ path: info.outputPath("sent-light.png") });
  await expect(composeEmail(page)).toBeFocused();
  expect(saved.filter((s) => s.path.endsWith("/send"))).toHaveLength(1);
  const last = saved.filter((s) => s.body.htmlBody).pop()!.body;
  expect(last.subject).toBe("Steps to Set Up a VPN");
  expect(last.recipients!.to).toEqual(["priya@example.com"]);
  expect(last.htmlBody).toMatch(/^<p>Edited\. Hi Team,<\/p>.*<ol/);
  // The chat is as it was, and Back leaves it as usual.
  await expect(page.getByTestId("assistant-answer")).toHaveCount(2);
  await page.goBack();
  await expect(page).not.toHaveURL(new RegExp(CHAT));
});

test("an unsaved email is never lost without asking: Close, a click outside, and Back", async ({ page }, info) => {
  const saved = await openChat(page);
  // Nothing changed: the answer is still in the chat, so there is nothing to ask.
  await composeEmail(page).click();
  await closeButton(page).click();
  await expect(composer(page)).toBeHidden();
  await composeEmail(page).click();
  await page.goBack();
  await expect(composer(page)).toBeHidden();
  await expect(page).toHaveURL(new RegExp(CHAT));

  await composeEmail(page).click();
  await typeFirst(page, "My words. ");
  await closeButton(page).click();
  await expect(question(page)).toContainText("add at least one recipient");
  await expect(question(page).getByRole("button", { name: "Save to Drafts" })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("ask-dark.png") });
  await question(page).getByRole("button", { name: "Keep editing" }).click();
  await page.mouse.click(5, 5);
  await expect(question(page)).toBeVisible();
  await page.keyboard.press("Escape");
  for (let i = 0; i < 2; i++) {
    await page.goBack();
    await expect(question(page)).toBeVisible();
    await expect(composer(page)).toBeVisible();
    await question(page).getByRole("button", { name: "Keep editing" }).click();
    await expect(question(page)).toBeHidden();
  }
  await expect(editor(page)).toContainText("My words. Hi Team,");
  await expect(page).toHaveURL(new RegExp(CHAT));
  // Without a recipient the server would refuse the draft, so nothing is sent to it.
  await page.waitForTimeout(2500);
  expect(saved).toEqual([]);

  // A reload asks too.
  const asked = page.waitForEvent("dialog").then(async (d) => { const type = d.type(); await d.dismiss(); return type; });
  await page.evaluate(() => { setTimeout(() => location.reload(), 0); });
  expect(await asked).toBe("beforeunload");
  await expect(editor(page)).toContainText("My words.");

  await addTo(page, "priya@example.com");
  await closeButton(page).click();
  await question(page).getByRole("button", { name: "Save to Drafts" }).click();
  await expect(composer(page)).toBeHidden();
  await expect(page.getByRole("status").filter({ hasText: "Email saved to Drafts." })).toBeVisible();
  expect(String(saved.filter((s) => s.body.htmlBody).pop()!.body.htmlBody)).toContain("My words.");
});

test("each answer starts a new draft, and one already saved is never written over", async ({ page }) => {
  const saved = await openChat(page);
  await composeEmail(page, 0).click();
  await addTo(page, "priya@example.com");
  await expect(composer(page)).toContainText("Draft saved", { timeout: 10_000 });
  // Saved as it stands: closes without a question. A later change is asked about.
  await typeFirst(page, "Late change. ");
  await closeButton(page).click();
  await question(page).getByRole("button", { name: "Discard changes" }).click();
  await expect(composer(page)).toBeHidden();

  await composeEmail(page, 1).click();
  await expect(composer(page).getByLabel("Subject")).toHaveValue("");
  await expect(editor(page).locator("ul > li")).toHaveCount(2);
  await expect(editor(page)).not.toContainText("Late change");
  await expect(composer(page)).not.toContainText("priya@example.com");
  await addTo(page, "lee@example.com");
  await expect(composer(page)).toContainText("Draft saved", { timeout: 10_000 });
  await closeButton(page).click();
  await expect(composer(page)).toBeHidden();
  await expect(question(page)).toHaveCount(0);

  const created = saved.filter((s) => s.method === "POST" && s.path === "/mail/drafts");
  expect(created.map((s) => s.body.recipients!.to)).toEqual([["priya@example.com"], ["lee@example.com"]]);
  expect(saved.filter((s) => s.path === "/mail/drafts/d1").every((s) => !JSON.stringify(s.body).includes("lee@"))).toBe(true);
});

test("works on a phone, and Alet's check still corrects only the email", async ({ page }, info) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await openChat(page);
  await page.setViewportSize({ width: 375, height: 740 });
  await page.waitForTimeout(300);
  await composeEmail(page).scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("phone-chat.png") });
  await composeEmail(page).click();
  await expect(editor(page).locator("ol > li")).toHaveCount(2);
  await page.waitForTimeout(300);
  await page.screenshot({ path: info.outputPath("phone-composer.png") });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  let draft = "";
  await page.route("**/api/v1/assistant/check-draft", (route) => { draft = route.request().postDataJSON().draft; return route.fulfill(json({ clean: true })); });
  await composer(page).getByRole("button", { name: "Alet", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Alet" })).toContainText("No grammatical errors found");
  expect(draft).toContain("Hi Team,");
  expect(draft).not.toContain("Sam Lee");
});
