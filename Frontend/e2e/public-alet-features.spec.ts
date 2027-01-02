import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page, type Route } from "@playwright/test";

/**
 * The public chatbot's AI answers, requests, ratings, plans, status and moving
 * guidance in a browser, with the API mocked so that failures can be produced
 * on demand. Backend rules are in Backend/tests/public-alet-features.test.ts.
 */
const link = (key: string, label: string, url: string) => ({ key, label, url });
const SUPPORT = {
  kind: "SUPPORT", title: "Ask the support team", intro: "This sends a request.", recipient: "support@zoikomail.com", marketing: null,
  categories: [{ id: "using", label: "Using Zoiko Mail" }],
  fields: [{ id: "email", required: true }, { id: "name", required: false }, { id: "message", required: true }],
  consent: "I agree to share the information shown above.",
};
const SALES = { ...SUPPORT, kind: "SALES", title: "Ask the sales team", marketing: "I’d also like to receive product updates by email.", categories: [{ id: "demo", label: "Request a product demo" }, { id: "sales-question", label: "Ask a sales question" }, { id: "migration", label: "Help with moving email" }], fields: [{ id: "email", required: true }, { id: "teamSize", required: false }] };
const CONFIG = {
  enabled: true, name: "Alet™", aiAnswers: true, writingHelp: true, voice: true, sessions: true, feedback: true,
  reportReasons: [{ id: "INCORRECT", label: "Incorrect information" }, { id: "UNSAFE", label: "Unsafe or misleading guidance" }],
  reportVersion: "r1",
  noticeVersion: "2026-12",
  topics: [{ id: "domains", label: "Domains" }],
  screens: ["plans", "status", "moving", "problems", "start"],
  forms: [SUPPORT, SALES],
  defaultLocale: "en-US",
  locales: [{ tag: "en-US", label: "English (United States)", direction: "ltr" }],
  links: {
    signIn: link("sign_in", "Sign in to Zoiko Mail", "http://localhost:3000/login"),
    support: link("contact_support", "Email support@zoikomail.com", "mailto:support@zoikomail.com"),
    sales: null, pricing: null,
    help: link("help_center", "Zoiko Mail help page", "http://localhost:3000/help"),
    privacy: link("privacy_notice", "Privacy policy", "http://localhost:3000/privacy"),
    accessibility: null,
  },
};
const guide = (n: number) => ({ key: `guide-${n}`, topic: "domains", title: `Domain guide ${n}`, summary: "How domains work.", version: 3 });
const ANSWER = {
  type: "ANSWER", ref: "rabc.def",
  sentences: [{ text: "Zoiko Mail shows the DNS records to add.", source: 1 }, { text: "<img src=x onerror=window.__xss=1>", source: 1 }],
  sources: [{ ...guide(1), number: 1, kind: "GUIDE", publishedAt: "2026-12-01T00:00:00Z", reviewedAt: "2026-12-01T00:00:00Z" }],
};
const plan = (key: string, over: object = {}) => ({
  key, title: key, summary: `The ${key} plan.`, version: 2, publishedAt: "2026-12-01T00:00:00Z", reviewedAt: "2026-12-01T00:00:00Z", market: "US", currency: "USD",
  interval: "MONTH", unit: "USER", amount: "12.50", taxNote: "Tax is added at checkout.", effectiveAt: "2026-12-01T00:00:00Z", features: [{ name: "Shared inboxes", state: "INCLUDED", note: null }], ...over,
});
const PLANS = { revision: "r1", plans: [plan("Team"), plan("Business", { amount: "20.00", features: [{ name: "Shared inboxes", state: "CONDITIONAL", note: "Up to ten" }] }), plan("Quote", { amount: null, taxNote: null, features: [] }), plan("Extra"), plan("Euro", { market: "DE", currency: "EUR" })] };
const component = (state: string) => [{ id: "sending", label: "Sending email", state }, { id: "receiving", label: "Receiving email", state: "UNKNOWN" }];
const NOTICE = {
  key: "slow", type: "incident", title: "Slow sending", state: "IDENTIFIED", finished: false, components: ["Sending email"], startsAt: "2026-12-28T08:00:00Z", endsAt: null, estimatedAt: null,
  updates: [{ version: 2, state: "IDENTIFIED", text: "We found the cause.", publishedAt: "2026-12-28T09:00:00Z" }, { version: 1, state: "INVESTIGATING", text: "Some mail is slow.", publishedAt: "2026-12-28T08:10:00Z" }],
};
const support = (state: string) => [{ provider: "gmail", state, caveats: state === "LIMITED" ? ["Reading only."] : [], reviewedAt: null }, { provider: "other", state: "NOT_VERIFIED", caveats: [], reviewedAt: null }];

interface Seen { path: string; key?: string; session?: string; body: Record<string, unknown> | null }
type Answer = (route: Route) => Promise<void> | void;
const ok = (route: Route, data: unknown, status = 200) => route.fulfill({ status, json: { success: true, data } });
const fail = (route: Route, status: number, reason?: string) => route.fulfill({ status, json: { success: false, error: { code: "X", message: "X", details: { reason } } } });

async function mock(page: Page, over: Record<string, Answer> = {}): Promise<Seen[]> {
  const seen: Seen[] = [];
  let sessions = 0;
  await page.route("**/api/v1/public/alet/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.split("/public/alet")[1]!;
    const headers = request.headers();
    seen.push({ path, key: headers["idempotency-key"], session: headers["x-alet-session"], body: request.postDataJSON() });
    const custom = over[path] ?? (path.startsWith("/requests/by-key/") ? over["/outcome"] : undefined);
    if (custom) return custom(route);
    if (path === "/config") return ok(route, CONFIG);
    if (path.startsWith("/answers/by-key/")) return (over["/answer-outcome"] ?? ((r: Route) => ok(r, { state: "NOT_RECEIVED" })))(route);
    if (path === "/usage") return route.fulfill({ status: 204 });
    if (path === "/sessions") return ok(route, { token: `pa_${++sessions}`, expiresAt: "2099-01-01T00:00:00Z" }, 201);
    if (path === "/sessions/current") return ok(route, { ended: true });
    if (path === "/answers") return ok(route, ANSWER);
    if (path === "/help/current") return ok(route, { current: request.postDataJSON().refs });
    if (path === "/ratings") return ok(route, {});
    if (path === "/reports") return ok(route, { reference: "ZM-RPT-TEST" }, 201);
    if (path === "/requests/preview") return ok(route, { input: request.postDataJSON(), recipient: "support@zoikomail.com", consent: SUPPORT.consent, noticeVersion: "2026-12", about: request.postDataJSON().about ?? [], reviewToken: "reviewed" });
    if (path === "/requests") return ok(route, { reference: "ZM-SUP-TEST" }, 201);
    if (path === "/help/search") return ok(route, { results: [guide(1)], hasMore: false });
    if (path.startsWith("/help/articles/")) return ok(route, { ...guide(1), paragraphs: ["Text."], background: [], steps: ["Check the address.", "Look in Spam."], warning: null, links: [], publishedAt: "2026-12-01T00:00:00Z", reviewedAt: "2026-12-01T00:00:00Z" });
    if (path === "/problems") return ok(route, { routes: [{ id: "sending", title: "I can’t send email", description: "Unsent", guideKey: "guide-1" }, { id: "receiving", title: "I’m not receiving email", description: "Missing", guideKey: null }] });
    if (path === "/plans") return ok(route, PLANS);
    if (path === "/status") return ok(route, { verified: true, confirmedAt: "2026-12-28T09:00:00Z", validUntil: "2026-12-28T21:00:00Z", components: component("DEGRADED"), notices: [NOTICE] });
    if (path === "/moving") return ok(route, { providers: [{ id: "gmail", label: "Gmail" }, { id: "other", label: "Another provider" }], goals: [{ id: "connect", title: "Connect an existing mailbox", description: "Stays there", guideKey: "guide-1", support: support("LIMITED") }, { id: "migrate", title: "Move email history", description: "Copy messages", guideKey: null, support: support("NOT_VERIFIED") }] });
    return fail(route, 404);
  });
  return seen;
}
const sent = (seen: Seen[], path: string) => seen.filter((x) => x.path === path);
const question = (page: Page) => page.getByRole("textbox", { name: "Ask about Zoiko Mail" });
async function open(page: Page) {
  await page.goto("/help");
  await page.getByRole("button", { name: "Open Alet assistant" }).click();
  await expect(page.getByRole("heading", { name: /I’m Alet/ })).toBeFocused();
}
async function ask(page: Page, text = "How do I add a domain?") {
  await question(page).fill(text);
  await page.keyboard.press("Enter");
}
const press = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" }).click();
const compare = (plan: string) => new RegExp(`^Compare\\s?: ${plan}$`);
async function toReview(page: Page) {
  await press(page, /Contact the team/);
  await press(page, /^Request support/);
  await page.getByLabel("What is this about?").selectOption("using");
  await page.getByLabel(/Where should the team reply/).fill("visitor@example.com");
  await page.getByLabel(/What would you like to say/).fill("How do folders work?");
  await press(page, "Review");
  await expect(page.getByRole("heading", { name: "Review before sending" })).toBeFocused();
}

test("an answer shows its sources, as plain text, and is announced once", async ({ page }) => {
  await mock(page);
  await open(page);
  await ask(page);
  await expect(page.getByRole("heading", { name: "Alet • public product guidance" })).toBeVisible();
  const area = page.locator('[data-answer="ANSWER"]');
  await expect(area).toContainText("Written by AI from the published guides");
  await expect(area).toContainText("<img src=x");
  expect(await page.evaluate(() => (window as { __xss?: number }).__xss)).toBeUndefined();
  await expect(page.getByRole("status").filter({ hasText: "The answer is ready" })).toHaveCount(1);
  await press(page, /Source 01 Domain guide 1/);
  await expect(page.getByRole("heading", { name: "Domain guide 1" })).toBeVisible();
});

test("a website answer lists its steps, and numbers its sentences only when there are several sources", async ({ page }) => {
  const step = (text: string, source: number, n: number | null) => ({ text, source, general: false, step: n });
  const second = { ...ANSWER.sources[0]!, ...guide(2), number: 2 };
  let several = false;
  await mock(page, {
    "/answers": (route) =>
      ok(route, { ...ANSWER, sentences: [step("Choose Compose.", 1, 1), step("Choose Send.", several ? 2 : 1, 2)], sources: several ? [ANSWER.sources[0], second] : ANSWER.sources }),
  });
  await open(page);
  await ask(page);
  const answers = page.locator('[data-answer="ANSWER"]');
  await expect(answers.first().locator("ol > li")).toHaveText(["Choose Compose.", "Choose Send."]);
  await expect(answers.first()).not.toContainText("[");
  await expect(page.getByRole("button", { name: /Source 01 Domain guide 1/ })).toBeVisible();
  several = true;
  await ask(page, "And how do I send it?");
  await expect(answers.nth(1).locator("ol > li")).toHaveText([/^Choose Compose\. \[.*1\]$/, /^Choose Send\. \[.*2\]$/]);
});

test("asked what Alet can do, the chat speaks for itself and asks no AI", async ({ page }) => {
  const seen = await mock(page);
  await open(page);
  await ask(page, "What can Alet do?");
  await expect(page.locator('[data-answer="TALK"]')).toContainText("an automated assistant, not a person");
  expect(sent(seen, "/answers")).toHaveLength(0);
});

test("a request that was sent no longer asks for a review", async ({ page }) => {
  await mock(page, { "/plans": (route) => ok(route, { revision: "none", plans: [] }) });
  await open(page);
  const panel = page.getByRole("complementary", { name: /Alet/ });
  await press(page, /^Compare plans/);
  await press(page, "Ask the sales team");
  await page.getByLabel(/Where should the team reply/).fill("visitor@example.com");
  await press(page, "Review");
  await expect(panel.locator("p", { hasText: "Sales enquiry • review" })).toHaveCount(1);
  await panel.getByRole("checkbox").first().check();
  await press(page, "Send request");
  await expect(page.getByRole("heading", { name: "Your enquiry was received" })).toBeFocused();
  await expect(panel).not.toContainText("• review");
});

test("a failed answer never repeats by itself and still offers the guides", async ({ page }) => {
  const seen = await mock(page, { "/answers": (r) => fail(r, 503) });
  await open(page);
  await ask(page);
  await expect(page.getByRole("heading", { name: /not available right now/ })).toBeVisible();
  await page.waitForTimeout(800);
  expect(sent(seen, "/answers")).toHaveLength(1);
  await expect(question(page)).toHaveValue("How do I add a domain?");
  await press(page, /^Search the guides instead/);
  await expect(page.getByRole("button", { name: /Domain guide 1/ })).toBeVisible();
});

test("stopping an answer ignores it, and an ended session is replaced once", async ({ page }) => {
  let hold = true;
  let ended = 0;
  const seen = await mock(page, {
    "/answers": async (r) => {
      if (hold) {
        await new Promise((done) => setTimeout(done, 1200));
        return ok(r, ANSWER).catch(() => undefined);
      }
      return ended++ ? ok(r, ANSWER) : fail(r, 401);
    },
  });
  await open(page);
  await ask(page);
  await press(page, "Stop");
  await page.waitForTimeout(1500);
  await expect(page.locator("[data-answer]")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: /I’m Alet/ })).toBeVisible();
  hold = false;
  await ask(page);
  await expect(page.locator('[data-answer="ANSWER"]')).toBeVisible();
  expect(sent(seen, "/answers").map((x) => x.session)).toEqual(["pa_1", "pa_1", "pa_2"]);
});

test("a price question goes to the published plans, and a secret goes nowhere", async ({ page }) => {
  const seen = await mock(page, { "/answers": (r) => ok(r, { type: "ROUTE", route: "plans" }) });
  await open(page);
  await ask(page, "my password is hunter22");
  await expect(page.getByRole("alert").filter({ hasText: "It was not sent" })).toBeVisible();
  expect(sent(seen, "/answers")).toHaveLength(0);
  await ask(page, "How much is it?");
  await press(page, "See plans");
  await expect(page.getByLabel("Country or region")).toBeVisible();
});

test("a request is reviewed, needs agreement, and is sent once", async ({ page }) => {
  const seen = await mock(page);
  await open(page);
  await toReview(page);
  expect(sent(seen, "/requests")).toHaveLength(0);
  await expect(page.locator('[data-phase="review"]')).toContainText("visitor@example.com");
  const agree = page.getByRole("checkbox");
  await expect(agree).toHaveCount(1);
  await expect(agree).not.toBeChecked();
  // It looks switched off, and says why when it is pressed anyway.
  await page.getByRole("button", { name: "Submit support request" }).click({ force: true });
  await expect(page.getByRole("alert").filter({ hasText: "Tick the box" })).toBeVisible();
  expect(sent(seen, "/requests")).toHaveLength(0);
  await agree.check();
  await press(page, "Submit support request");
  await expect(page.getByRole("heading", { name: "Your request was received" })).toBeFocused();
  await expect(page.locator('[data-phase="done"]')).toContainText("ZM-SUP-TEST");
  const [request] = sent(seen, "/requests");
  expect(request!.key).toMatch(/^[0-9a-f-]{36}$/);
  expect(request!.body).toMatchObject({ consent: true, marketingOptIn: false, reviewToken: "reviewed" });
});

test("a lost reply is never shown as success, and checking does not send again", async ({ page }) => {
  let saved = false;
  const seen = await mock(page, {
    "/requests": (r) => r.abort(),
    "/outcome": (r) => ok(r, saved ? { saved, receipt: { reference: "ZM-SUP-FOUND" } } : { saved, receipt: null }),
  });
  await open(page);
  await toReview(page);
  await page.getByRole("checkbox").check();
  await press(page, "Submit support request");
  await expect(page.getByRole("heading", { name: /couldn’t confirm that it arrived/ })).toBeFocused();
  await expect(page.getByText("Your request was received")).toHaveCount(0);
  await press(page, "Check whether it arrived");
  await expect(page.getByText(/It did not arrive/).first()).toBeVisible();
  await press(page, "Send again");
  await expect(page.getByRole("heading", { name: /couldn’t confirm/ })).toBeVisible();
  // Leaving and returning still says it is unknown.
  await press(page, "Back");
  await press(page, /^Request support/);
  await expect(page.getByRole("heading", { name: /couldn’t confirm/ })).toBeVisible();
  saved = true;
  await press(page, "Check whether it arrived");
  await expect(page.getByText("ZM-SUP-FOUND")).toBeVisible();
  expect(new Set(sent(seen, "/requests").map((x) => x.key)).size).toBe(1);
  expect(sent(seen, "/requests")).toHaveLength(2);
});

test("a form that changed goes back for review with the details kept", async ({ page }) => {
  await mock(page, { "/requests": (r) => fail(r, 409, "REVIEW_CHANGED") });
  await open(page);
  await toReview(page);
  await page.getByRole("checkbox").check();
  await press(page, "Submit support request");
  await expect(page.getByText(/form has changed/).first()).toBeVisible();
  await expect(page.getByLabel(/Where should the team reply/)).toHaveValue("visitor@example.com");
});

test("missing and unsafe details are explained beside the field before anything is sent", async ({ page }) => {
  const seen = await mock(page);
  await open(page);
  await press(page, /Contact the team/);
  await press(page, /^Request support/);
  await press(page, "Review");
  await expect(page.getByLabel("What is this about?")).toBeFocused();
  await expect(page.getByLabel(/Where should the team reply/)).toHaveAttribute("aria-invalid", "true");
  await page.getByLabel(/What would you like to say/).fill("my password is hunter22");
  await press(page, "Review");
  await expect(page.locator("#alet-message-error")).toContainText("password");
  expect(sent(seen, "/requests/preview")).toHaveLength(0);
});

test("product updates are a separate, unticked choice on the sales form only", async ({ page }) => {
  const seen = await mock(page);
  await open(page);
  await press(page, /Contact the team/);
  await press(page, /^Talk to sales/);
  await press(page, /^Request a product demo/);
  await expect(page.getByLabel("What is this about?")).toHaveValue("demo");
  await page.getByLabel(/Where should the team reply/).fill("visitor@example.com");
  await press(page, "Review");
  const updates = page.getByRole("checkbox", { name: /product updates/ });
  await expect(updates).not.toBeChecked();
  await page.getByRole("checkbox", { name: /I agree/ }).check();
  await press(page, "Send demo request");
  await expect(page.getByText("ZM-SUP-TEST")).toBeVisible();
  expect(sent(seen, "/requests")[0]!.body!.marketingOptIn).toBe(false);
});

test("No creates no report; a report leaves the excerpt out unless it is ticked", async ({ page }) => {
  const seen = await mock(page);
  await open(page);
  await ask(page);
  await press(page, "No");
  await expect(page.locator("[data-rating]")).toContainText("tell us what needs improvement");
  expect(sent(seen, "/reports")).toHaveLength(0);
  const report = async (include: boolean) => {
    await press(page, "Report a problem with this");
    await press(page, "Review");
    await expect(page.getByRole("alert").filter({ hasText: "Select a reason" })).toBeVisible();
    await page.getByRole("radio", { name: "Incorrect information" }).check();
    const box = page.getByRole("checkbox", { name: /Include my question/ });
    await expect(box).not.toBeChecked();
    if (include) await box.check();
    await press(page, "Review");
    await expect(page.locator('[data-phase="review"]').getByText("How do I add a domain?")).toHaveCount(include ? 1 : 0);
    await press(page, "Submit report");
    await expect(page.getByText("ZM-RPT-TEST")).toBeVisible();
  };
  await report(false);
  expect(sent(seen, "/reports")[0]!.body!.excerpt).toBeNull();
  await press(page, "Done");
  await report(true);
  const [first, second] = sent(seen, "/reports");
  expect(second!.body!.excerpt).toMatchObject({ question: "How do I add a domain?" });
  expect(second!.key).not.toBe(first!.key);
});

test("plans need a market, show a missing price as a question for sales, and compare up to three", async ({ page }) => {
  await mock(page);
  await open(page);
  await press(page, /Compare plans/);
  await expect(page.locator("[data-plan]")).toHaveCount(0);
  await page.getByLabel("Country or region").selectOption("US");
  await expect(page.locator("[data-plan]")).toHaveCount(4);
  await expect(page.locator('[data-plan="Team"]')).toContainText("$12.50 USD per user, per month");
  await expect(page.locator('[data-plan="Quote"]')).toContainText("Contact sales for a price");
  await expect(page.locator('[data-plan="Quote"]')).not.toContainText(/free|\$0/i);
  for (const name of ["Team", "Business", "Quote"]) await page.getByRole("checkbox", { name: compare(name) }).check();
  await page.getByRole("checkbox", { name: compare("Extra") }).click();
  await expect(page.getByRole("checkbox", { name: compare("Extra") })).not.toBeChecked();
  const side = page.locator("[data-comparison]");
  await expect(side).toContainText("Business: △ With conditions (Up to ten)");
  await expect(side).toContainText("Quote: ? Not stated");
  await page.getByLabel("Country or region").selectOption("DE");
  await expect(side).toHaveCount(0);
  await expect(page.locator("[data-plan]")).toHaveCount(1);
});

test("status shows what was published, and an empty or broken feed is never good news", async ({ page }) => {
  let mode: "live" | "empty" | "down" = "live";
  await mock(page, {
    "/status": (r) =>
      mode === "down" ? fail(r, 503)
      : mode === "empty" ? ok(r, { verified: false, confirmedAt: null, validUntil: null, components: component("UNKNOWN"), notices: [] })
      : ok(r, { verified: true, confirmedAt: "2026-12-28T09:00:00Z", validUntil: "2026-12-28T21:00:00Z", components: component("DEGRADED"), notices: [NOTICE] }),
  });
  await open(page);
  const view = page.getByRole("group", { name: "Assistant content" });
  await press(page, /published service status/);
  await expect(page.locator('[data-component="sending"]')).toContainText("Slower or limited");
  await expect(page.locator('[data-component="receiving"]')).toContainText("Not confirmed");
  await expect(page.locator("[data-notice]")).toContainText("No verified recovery time has been published.");
  await expect(page.locator("[data-notice] li").first()).toContainText("We found the cause.");
  await expect(page.locator("[data-notice]")).toContainText("UTC");
  for (const next of ["empty", "down"] as const) {
    mode = next;
    await press(page, "Back");
    await press(page, /published service status/);
    await expect(view).toContainText(next === "empty" ? "can’t verify" : "not available right now");
    await expect(view).not.toContainText(/working normally|operational/i);
    await expect(page.getByRole("button", { name: "Troubleshoot email" })).toBeVisible();
  }
});

test("moving guidance keeps the goals apart and never offers to start", async ({ page }) => {
  await mock(page);
  await open(page);
  await press(page, /Connect, move or host/);
  await press(page, /Connect an existing mailbox/);
  await page.getByLabel("Where is your email now?").selectOption("gmail");
  await expect(page.locator("[data-support]")).toContainText("Reading only.");
  await press(page, "Back");
  await press(page, /Move email history/);
  // The provider is still chosen; what is true of it is not carried over.
  await expect(page.locator('[data-support="NOT_VERIFIED"]')).toBeVisible();
  await expect(page.getByRole("button", { name: /start|migrate now|import/i })).toHaveCount(0);
  await press(page, "Ask the sales team");
  await expect(page.getByLabel("What is this about?")).toHaveValue("migration");
});

test("troubleshooting steps are only marked, never passed or fixed", async ({ page }) => {
  await mock(page);
  await open(page);
  await press(page, /Something not working/);
  await expect(page.getByText("No approved guide for this is published yet.")).toBeVisible();
  await press(page, /I can’t send email/);
  await page.getByRole("group", { name: "Check the address." }).getByRole("button", { name: "Looked at" }).click();
  await page.getByRole("group", { name: "Look in Spam." }).getByRole("button", { name: "Skipped" }).click();
  await expect(page.getByText("2 of 2 marked.")).toBeVisible();
  await press(page, "Yes, that helped");
  await expect(page.getByText(/I haven’t checked your account/).first()).toBeVisible();
});

test("talks like a person: off-topic, upset and two-part messages, and a follow-up that keeps its subject", async ({ page }) => {
  const seen = await mock(page, {
    "/answers": (r) => {
      const { question } = r.request().postDataJSON() as { question: string };
      return ok(r, question.includes("joke") ? { type: "UNVERIFIED", outside: true, guides: [], incident: false } : question.includes("free") ? { ...ANSWER, also: "plans" } : ANSWER);
    },
  });
  await open(page);
  await ask(page, "tell me a joke");
  await expect(page.locator('[data-answer="OUTSIDE"]')).toContainText("I can only help with questions about Zoiko Mail");
  await ask(page, "you are useless");
  await expect(page.locator('[data-answer="TALK"]')).toContainText("I’m sorry this hasn’t helped");
  await ask(page, "can I use it on my phone and is it free");
  await expect(page.locator('[data-also="plans"]')).toContainText("I can’t quote prices in this chat");
  await expect(page.locator('[data-also="plans"]').getByRole("button", { name: "See plans" })).toBeVisible();
  await newChat(page);
  let asked = 0;
  for (const text of ["how do I add my signature", "can I have two of them", "where is that setting"]) {
    await ask(page, text);
    asked += 1;
    await expect(page.locator("[data-turn] [data-answer]")).toHaveCount(asked);
  }
  expect(sent(seen, "/answers").slice(-3).map((x) => x.body!.earlier ?? null)).toEqual([null, "how do I add my signature", "how do I add my signature can I have two of them"]);
});

test("the header switches between the light and the dark theme, and every screen can be read in both", async ({ page }) => {
  test.setTimeout(90_000);
  await mock(page);
  await open(page);
  const surface = () => page.getByRole("group", { name: "Assistant content" }).evaluate((el) => getComputedStyle(el).backgroundColor);
  const check = async (screen: string) => {
    const found = await new AxeBuilder({ page }).include("[data-public-alet]").analyze();
    expect(found.violations.map((v) => `${screen}: ${v.id} ${v.nodes[0]?.html}`)).toEqual([]);
  };
  expect(await surface()).toBe("rgb(255, 255, 255)");
  await press(page, "Use dark theme");
  expect(await surface()).toBe("rgb(13, 24, 40)");
  await expect(page.getByRole("button", { name: "Use light theme" })).toBeFocused();
  // A new conversation is started from the menu only.
  await expect(page.getByRole("button", { name: "New conversation" })).toHaveCount(0);
  await check("welcome");
  for (const name of ["Menu", "Display & language", "Privacy", /^Compare plans/, /^Something not working/, /^Contact the team/, /^Connect, move or host/]) {
    await press(page, name);
    await check(String(name));
    await press(page, "Back");
  }
  await ask(page);
  await expect(page.locator("[data-answer]")).toBeVisible();
  await check("answer");
  // In the narrowest window, a long name stays clear of the buttons.
  for (const width of [320, 375, 1100]) {
    await page.setViewportSize({ width, height: 740 });
    await press(page, "Display & language");
    const words = await page.locator("[data-public-alet] h2").first().evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getBoundingClientRect().right;
    });
    const bar = (await page.getByRole("navigation", { name: "Chat menu" }).boundingBox())!;
    expect(words, `at ${width}`).toBeLessThanOrEqual(bar.x);
    await press(page, "Back");
  }
  // It stays for a new conversation, and changes this chat only.
  await newChat(page);
  expect(await surface()).toBe("rgb(13, 24, 40)");
  // And for the next visit.
  await open(page);
  expect(await surface()).toBe("rgb(13, 24, 40)");
  await press(page, "Use light theme");
  expect(await surface()).toBe("rgb(255, 255, 255)");
});

const newChat = async (page: Page) => {
  await press(page, "Menu");
  await press(page, "New conversation");
};

test("a new conversation starts empty and keeps the earlier one, which opens again without asking twice", async ({ page }) => {
  const seen = await mock(page);
  await open(page);
  // Nothing to keep yet, so nothing is listed.
  await newChat(page);
  await expect(page.getByRole("heading", { name: /I’m Alet/ })).toBeFocused();
  await expect(page.locator("[data-chats]")).toHaveCount(0);

  await ask(page);
  await expect(page.locator("[data-answer]")).toHaveCount(1);
  await newChat(page);
  await expect(page.getByRole("heading", { name: /I’m Alet/ })).toBeFocused();
  await expect(page.locator("[data-turn]")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Earlier conversations" })).toBeVisible();

  // A question here does not follow on from the other conversation.
  await ask(page, "How do I share a calendar?");
  await expect(page.locator("[data-answer]")).toHaveCount(1);
  await expect.poll(() => sent(seen, "/answers").length).toBe(2);
  expect(JSON.stringify(sent(seen, "/answers")[1]!.body)).not.toContain("add a domain");

  await press(page, "Menu");
  await expect(page.getByRole("heading", { name: "Menu" })).toBeFocused();
  await expect(page.getByRole("button", { name: /Open now.*share a calendar/ })).toBeVisible();
  await page.locator("[data-chats]").getByRole("button", { name: /How do I add a domain\?.*1 question/ }).click();
  await expect(page.locator("[data-turn]")).toHaveCount(1);
  await expect(page.locator("[data-turn]")).toContainText("How do I add a domain?");
  await expect(page.locator("[data-answer]")).toHaveCount(1);
  expect(sent(seen, "/answers")).toHaveLength(2);
  expect(sent(seen, "/sessions")).toHaveLength(1);

  // The other one took its place in the list, once.
  await press(page, "Menu");
  await expect(page.locator("[data-chats] button")).toHaveCount(1);
  await expect(page.locator("[data-chats]")).toContainText("share a calendar");
  await press(page, "Menu");
  await expect(page.getByRole("button", { name: "Menu", exact: true })).toBeFocused();
});

test("a question left unanswered is asked again with the same key, and never lands in the new conversation", async ({ page }) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let first = true;
  const seen = await mock(page, {
    "/answers": async (r) => {
      if (first) {
        first = false;
        await held;
      }
      await ok(r, ANSWER).catch(() => {});
    },
  });
  await open(page);
  await ask(page);
  await expect.poll(() => sent(seen, "/answers").length).toBe(1);
  await newChat(page);
  release();
  await page.waitForTimeout(300);
  await expect(page.locator("[data-turn]")).toHaveCount(0);
  await page.locator("[data-chats] button").click();
  await expect(page.locator("[data-answer]")).toHaveCount(1);
  const [one, two] = sent(seen, "/answers");
  expect(two!.key).toBe(one!.key);
});

test("a half-filled form stays with its conversation", async ({ page }) => {
  await mock(page);
  await open(page);
  await toReview(page);
  await newChat(page);
  await press(page, /Contact the team/);
  await press(page, /^Request support/);
  await expect(page.getByLabel(/Where should the team reply/)).toHaveValue("");
  await press(page, "Menu");
  await page.locator("[data-chats]").getByRole("button", { name: /Guides and forms you opened/ }).click();
  await expect(page.getByRole("heading", { name: "Review before sending" })).toBeVisible();
});

const HISTORY = "zoiko-alet-history";
const history = (page: Page) => page.evaluate((key) => localStorage.getItem(key) ?? "", HISTORY);

test("conversations are still there after a reload, for a year, until they are cleared", async ({ page }) => {
  const seen = await mock(page);
  await open(page);
  await ask(page);
  await expect(page.locator("[data-answer]")).toHaveCount(1);
  await expect.poll(() => history(page)).toContain("How do I add a domain?");
  // Neither the session's code nor anything made with it.
  expect(await history(page)).not.toMatch(/pa_|"ref"/);

  await open(page);
  await page.locator("[data-chats]").getByRole("button", { name: /How do I add a domain\?.*1 question/ }).click();
  await expect(page.locator("[data-answer]")).toHaveCount(1);
  await expect(page.getByText("Today", { exact: true })).toBeVisible();
  expect(sent(seen, "/answers")).toHaveLength(1);
  // It goes on where it was, as the same conversation.
  await ask(page, "and for two?");
  await expect(page.locator("[data-answer]")).toHaveCount(2);
  expect(sent(seen, "/answers")[1]!.body!.earlier).toBe("How do I add a domain?");
  await expect.poll(() => history(page)).toContain("and for two?");
  expect((JSON.parse(await history(page)) as { chats: unknown[] }).chats).toHaveLength(1);

  // One last used 300 days ago is listed with its date. After 366 it is gone.
  const age = (days: number) =>
    page.evaluate(([key, ms]) => {
      const held = JSON.parse(localStorage.getItem(key as string)!);
      for (const chat of held.chats) {
        chat.at = Date.now() - (ms as number);
        for (const turn of chat.turns) turn.at = chat.at;
      }
      sessionStorage.setItem("aged", JSON.stringify(held));
    }, [HISTORY, days * 86_400_000] as const);
  // Put back as the next page starts, after this one has written its last.
  await page.addInitScript((key) => {
    const aged = sessionStorage.getItem("aged");
    if (aged) localStorage.setItem(key, aged);
    sessionStorage.removeItem("aged");
  }, HISTORY);
  await age(300);
  await open(page);
  await expect(page.locator("[data-chats] button")).toContainText(/\w+ \d+, \d{4} • 2 questions/);
  await age(366);
  await open(page);
  await expect(page.locator("[data-chats]")).toHaveCount(0);
  await expect.poll(() => history(page)).toBe("");

  await ask(page);
  await expect(page.locator("[data-answer]")).toHaveCount(1);
  await newChat(page);
  await expect.poll(() => history(page)).toContain("domain");
  await press(page, "Menu");
  await expect(page.getByText(/for one year after your last question/)).toBeVisible();
  await press(page, "End and clear this chat");
  await press(page, "End and clear");
  await expect(page.locator("[data-chats]")).toHaveCount(0);
  await page.waitForTimeout(500);
  expect(await history(page)).toBe("");
  await open(page);
  await expect(page.locator("[data-chats]")).toHaveCount(0);
});

test("the chat works when the browser refuses to keep anything, or holds something unreadable", async ({ page }) => {
  await mock(page);
  await page.addInitScript((key) => localStorage.setItem(key, '{"shape":1,"chats":[{"uid":1},null,"x"]}'), HISTORY);
  await open(page);
  await expect(page.locator("[data-chats]")).toHaveCount(0);
  await page.evaluate(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException("full", "QuotaExceededError");
    };
  });
  await ask(page);
  await expect(page.locator("[data-answer]")).toHaveCount(1);
  await newChat(page);
  await expect(page.locator("[data-chats] button")).toHaveCount(1);
});

test("clearing removes drafts, marks and answers, and starts a new session", async ({ page }) => {
  const seen = await mock(page);
  await open(page);
  await toReview(page);
  await press(page, "Privacy");
  // Said before anything is typed, with the whole account one press away.
  await expect(page.getByText(/processed by an AI provider/)).toBeVisible();
  await page.getByText("How we use data").click();
  await expect(page.getByText(/sent to an AI provider/)).toBeVisible();
  await press(page, /^End and clear this chat/);
  await press(page, "End and clear");
  await press(page, /Contact the team/);
  await press(page, /^Request support/);
  await expect(page.getByLabel(/Where should the team reply/)).toHaveValue("");
  await expect.poll(() => sent(seen, "/sessions/current").length).toBe(1);
  await expect.poll(() => sent(seen, "/sessions").length).toBe(2);
});

test("a conversation keeps both questions, and an answer from a withdrawn source is not shown again", async ({ page }) => {
  let current = true;
  const seen = await mock(page, { "/help/current": (r) => ok(r, { current: current ? r.request().postDataJSON().refs : [] }) });
  await open(page);
  await ask(page);
  await expect(question(page)).toHaveValue("");
  await ask(page, "And for a second domain?");
  await expect(page.locator('[data-answer="ANSWER"]')).toHaveCount(2);
  await expect(page.locator("[data-turn]").nth(1)).toContainText("And for a second domain?");
  expect(new Set(sent(seen, "/answers").map((x) => x.key)).size).toBe(2);
  expect(sent(seen, "/answers").map((x) => x.body!.earlier)).toEqual([undefined, "How do I add a domain?"]);
  current = false;
  await press(page, "Support");
  await press(page, "Back");
  await expect(page.getByRole("heading", { name: "This reference is no longer available" })).toHaveCount(2);
  await expect(page.locator('[data-answer="ANSWER"]')).toHaveCount(0);
});

test("a question can be tied to one guide", async ({ page }) => {
  const seen = await mock(page);
  await open(page);
  await ask(page);
  await press(page, /Source 01 Domain guide 1/);
  await press(page, "Ask about this guide");
  await expect(question(page)).toBeFocused();
  await expect(page.getByText("About “Domain guide 1” only")).toBeVisible();
  await ask(page, "How long does it take?");
  await expect(page.locator('[data-answer="ANSWER"]')).toHaveCount(2);
  expect(sent(seen, "/answers")[1]!.body).toMatchObject({ guide: { key: "guide-1", version: 3 } });
});

test("a question is never cut short, and Shift+Enter starts a new line", async ({ page }) => {
  const seen = await mock(page);
  await open(page);
  await question(page).fill("word ".repeat(500));
  await expect(page.locator("#alet-left")).toContainText("too many");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert").filter({ hasText: "too long" })).toBeVisible();
  expect(sent(seen, "/answers")).toHaveLength(0);
  await press(page, "Clear the text");
  await question(page).pressSequentially("one");
  await page.keyboard.press("Shift+Enter");
  await question(page).pressSequentially("two");
  await expect(question(page)).toHaveValue("one\ntwo");
});

test("AI being unavailable is said plainly, apart from the chat being down", async ({ page }) => {
  await mock(page, { "/answers": (r) => fail(r, 503, "AI_UNAVAILABLE"), "/help/search": (r) => r.fulfill({ json: { success: true, data: { results: [], hasMore: false } } }) });
  await open(page);
  await ask(page);
  await expect(page.getByRole("heading", { name: "Alet is temporarily unavailable" })).toBeVisible();
});

test("the review names the notice, and the hidden box is sent empty", async ({ page }) => {
  const seen = await mock(page);
  await open(page);
  await toReview(page);
  const review = page.locator('[data-phase="review"]');
  await expect(review).toContainText("privacy notice version 2026-12");
  await expect(review.getByRole("link", { name: /Privacy policy/ })).toBeVisible();
  await expect(page.getByRole("textbox")).toHaveCount(1); // only the question box can be reached
  await page.getByRole("checkbox").check();
  await press(page, "Submit support request");
  await expect(page.getByText("ZM-SUP-TEST")).toBeVisible();
  expect(sent(seen, "/requests")[0]!.body).toMatchObject({ leaveEmpty: "" });
});

test("an unlisted market and different currencies are explained, and sales hears which plans", async ({ page }) => {
  const seen = await mock(page);
  await open(page);
  await press(page, /Compare plans|Review published pricing/);
  await page.getByLabel("Country or region").selectOption({ label: "My country or region is not listed" });
  await expect(page.locator("p", { hasText: /No plan is published for your country/ })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: /No plan is published for your country/ })).toHaveCount(1);
  await page.getByLabel("Country or region").selectOption("US");
  for (const name of ["Team", "Business"]) await page.getByRole("checkbox", { name: compare(name) }).check();
  await press(page, "Ask about plans");
  await page.getByLabel("What is this about?").selectOption("sales-question");
  await page.getByLabel(/Where should the team reply/).fill("visitor@example.com");
  await press(page, "Review");
  await expect(page.locator('[data-phase="review"]')).toContainText("Team@2, Business@2");
  expect(sent(seen, "/requests/preview")[0]!.body!.about).toEqual(["Team@2", "Business@2"]);
});

test("a connecting problem asks which provider, and an incident is pointed out", async ({ page }) => {
  await mock(page, {
    "/problems": (r) =>
      ok(r, {
        routes: [{ id: "connecting", title: "I can’t connect a mailbox", description: "Setup", guideKey: "guide-1", incident: true }],
        providers: [{ provider: "gmail", label: "Gmail", state: "NOT_VERIFIED", caveats: [], reviewedAt: null }],
        phishingGuideKey: null,
      }),
  });
  await open(page);
  await press(page, /Something not working/);
  await expect(page.locator("[data-incident]")).toContainText("published incident");
  await press(page, /I can’t connect a mailbox/);
  await page.getByLabel(/Which provider/).selectOption("gmail");
  await expect(page.locator("[data-provider-check]")).toContainText("no confirmed guidance");
  await press(page, "No, contact the team");
  await expect(page.getByRole("heading", { name: "Ask the support team" })).toBeVisible();
});

test("moving answers stay in the chat and are offered to sales as editable text", async ({ page }) => {
  const seen = await mock(page);
  await open(page);
  await press(page, /Connect, move or host/);
  await press(page, /Move email history/);
  await expect(page.getByText("Guidance only • No migration has been started")).toBeVisible();
  await page.getByLabel("How many mailboxes?").selectOption("11–50");
  await expect(page.locator("[data-summary]")).toContainText("11–50");
  const before = seen.length;
  await press(page, "Ask the sales team");
  await expect(page.getByRole("heading", { name: "Ask the sales team" })).toBeVisible();
  expect(seen).toHaveLength(before);
});

for (const [name, size] of [["desktop", { width: 1280, height: 800 }], ["320px", { width: 320, height: 640 }]] as const) {
  test(`new screens pass the accessibility check and fit at ${name}`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize(size);
    await mock(page);
    const check = async (screen: string) => {
      const found = await new AxeBuilder({ page }).include("[data-public-alet]").analyze();
      expect(found.violations.map((v) => `${screen}: ${v.id} ${v.nodes[0]?.html}`)).toEqual([]);
      const area = page.getByRole("group", { name: "Assistant content" });
      expect(await area.evaluate((el) => el.scrollWidth - el.clientWidth), `${screen} is wider than the panel`).toBeLessThanOrEqual(0);
    };
    await open(page);
    await ask(page);
    await expect(page.locator('[data-answer="ANSWER"]')).toBeVisible();
    await check("answer");
    await press(page, "Report a problem with this");
    await check("report");
    await press(page, "Back");
    await press(page, "Back");
    await toReview(page);
    await check("review");
    await press(page, "Change something");
    await press(page, "Back");
    await press(page, "Back");
    await press(page, /Compare plans/);
    await page.getByLabel("Country or region").selectOption("US");
    for (const plan of ["Team", "Business", "Quote"]) await page.getByRole("checkbox", { name: compare(plan) }).check();
    await check("plans");
    await press(page, "Back");
    await press(page, /published service status/);
    await expect(page.locator("[data-notice]")).toBeVisible();
    await check("status");
    await press(page, "Back");
    await press(page, /Connect, move or host/);
    await press(page, /Connect an existing/);
    await page.getByLabel("Where is your email now?").selectOption("gmail");
    await check("moving");
    await press(page, "Read the preparation checklist");
    await expect(page.getByText("0 of 2 marked.")).toBeVisible();
    await check("steps");
  });
}

test("a refusal that is certain never becomes a check, and shows another way", async ({ page }) => {
  const seen = await mock(page, { "/requests": (r) => fail(r, 503, "NOT_ACCEPTED") });
  await open(page);
  await toReview(page);
  await page.getByLabel(/I agree to share/).check();
  await press(page, "Submit support request");
  await expect(page.getByRole("alert").filter({ hasText: "Nothing was sent. Requests can’t be accepted" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Review before sending" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Email support@zoikomail.com" })).toBeVisible();
  expect(sent(seen, "/requests")).toHaveLength(1);
});

test("when nobody can find out any more, a new request can be started with the words kept", async ({ page }) => {
  await mock(page, { "/requests": (r) => r.abort(), "/outcome": (r) => fail(r, 401) });
  await open(page);
  await toReview(page);
  await page.getByLabel(/I agree to share/).check();
  await press(page, "Submit support request");
  await press(page, "Check whether it arrived");
  await expect(page.getByText(/the team will get it twice/)).toBeVisible();
  await press(page, "Start a new request");
  await expect(page.getByLabel(/What would you like to say/)).toHaveValue("How do folders work?");
  await expect(page.getByRole("heading", { name: "Ask the support team" })).toBeFocused();
});

test("an answer keeps its limits, its background apart, and points out an incident", async ({ page }) => {
  await mock(page, {
    "/answers": (r) => ok(r, {
      ...ANSWER, incident: true,
      sentences: [{ text: "SPF lists servers.", source: 1, general: true }, { text: "Zoiko Mail shows the records.", source: 1, general: false }],
      sources: [{ ...ANSWER.sources[0], appliesTo: "Enterprise plan", setupOff: true }],
    }),
  });
  await open(page);
  await ask(page);
  const area = page.locator('[data-answer="ANSWER"]');
  await expect(area).toContainText("General guidance, not about Zoiko Mail: SPF lists servers.");
  await expect(area).toContainText("In Zoiko Mail: Zoiko Mail shows the records.");
  await expect(area).toContainText("Applies to: Enterprise plan");
  await expect(area).toContainText("Setup for this is not available from here right now.");
  await expect(area.locator("[data-incident]")).toBeVisible();
  await press(page, "Explore published features");
  await expect(page.getByRole("heading", { name: "Alet • public product guidance" })).toHaveCount(0);
});

test("a lost question says so, and an earlier answer is checked again when another is asked", async ({ page }) => {
  let lose = false;
  let live = true;
  await mock(page, {
    "/answers": (r) => (lose ? r.abort() : ok(r, ANSWER)),
    "/help/current": (r) => ok(r, { current: live ? r.request().postDataJSON().refs : [] }),
  });
  await open(page);
  await ask(page);
  await expect(page.locator('[data-answer="ANSWER"]')).toHaveCount(1);
  lose = true;
  live = false;
  await ask(page, "And for a second one?");
  await expect(page.getByRole("heading", { name: "We couldn’t confirm that your question arrived" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "This reference is no longer available" })).toBeVisible();
  await expect(page.locator('[data-answer="ANSWER"]')).toHaveCount(0);
});

test("Back from a report or from Privacy returns to the same place", async ({ page }) => {
  await mock(page);
  await open(page);
  for (const text of ["How do I add a domain?", "And for a second one?"]) {
    await ask(page, text);
    await expect(page.locator("[data-turn]", { hasText: text }).locator('[data-answer="ANSWER"]')).toBeVisible();
  }
  const second = page.locator("[data-turn]", { hasText: "And for a second one?" });
  await second.getByRole("button", { name: "Report a problem with this" }).click();
  await expect(page.getByRole("heading", { name: "What needs attention?" })).toBeFocused();
  await press(page, "Back");
  await expect(second.getByRole("heading", { name: "Alet • public product guidance" })).toBeFocused();
  await press(page, "Privacy");
  await press(page, "Back");
  await expect(page.getByRole("button", { name: "Privacy", exact: true })).toBeFocused();
  await question(page).fill("Half a question");
  await press(page, "Privacy");
  await press(page, "Back");
  await expect(question(page)).toBeFocused();
  await expect(question(page)).toHaveValue("Half a question");
});

test("status says when it was checked, numbers its updates and announces how far a notice has got", async ({ page }) => {
  await mock(page);
  await open(page);
  await press(page, /Check the published service status/);
  await expect(page.getByText(/^Checked /)).toBeVisible();
  await expect(page.locator("[data-notice]")).toContainText("Update 2");
  await expect(page.getByRole("status").filter({ hasText: "Slow sending: Cause identified, update 2." })).toHaveCount(1);
});

test("with no plan published it still says what the chat cannot do, and a choice is announced", async ({ page }) => {
  let plans: object = { revision: "none", plans: [] };
  await mock(page, { "/plans": (r) => ok(r, plans) });
  await open(page);
  await press(page, /Compare plans/);
  await expect(page.getByText(/can’t see or change an existing subscription/)).toBeVisible();
  await expect(page.getByRole("link", { name: /Sign in to Zoiko Mail/ })).toBeVisible();
  plans = PLANS;
  await press(page, "Back");
  await press(page, /Compare plans/);
  await page.getByLabel("Country or region").selectOption("US");
  await expect(page.getByRole("status").filter({ hasText: "4 plans" })).toHaveCount(1);
});

test("a link that was withdrawn while on screen is checked before it is used", async ({ page }) => {
  await page.clock.install();
  const seen = await mock(page);
  await open(page);
  await press(page, /Contact the team/);
  const email = page.getByRole("link", { name: "Email support@zoikomail.com" });
  await email.focus();
  expect(sent(seen, "/links/contact_support")).toHaveLength(0);
  await page.getByRole("button", { name: "Back" }).focus();
  await page.clock.fastForward(61_000);
  await email.focus();
  await expect(page.getByText("That link is not available any more.")).toBeVisible();
  await expect(email).toHaveCount(0);
});

test("a link that is not a safe address is never shown, and a reference can be copied", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await mock(page, { "/config": (r) => ok(r, { ...CONFIG, links: { ...CONFIG.links, help: link("help_center", "Bad link", "javascript:alert(1)") } }) });
  await open(page);
  await toReview(page);
  await page.getByLabel(/I agree to share/).check();
  await press(page, "Submit support request");
  await press(page, "Copy");
  await expect(page.getByRole("status").filter({ hasText: "Copied" })).toHaveCount(1);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("ZM-SUP-TEST");
  await press(page, "Done");
  await expect(page.getByText("Bad link")).toHaveCount(0);
});

test("a greeting gets a greeting, without asking the AI, and a question with one in it is still a question", async ({ page }) => {
  const seen = await mock(page);
  await open(page);
  const replies: Array<[string, RegExp]> = [["hii", /Hello! I’m Alet/], ["Good morning, Alet!", /Hello! I’m Alet/], ["who are you?", /automated assistant, not a person/], ["help", /What do you need help with/], ["ok thanks 🙏", /You’re welcome/], ["Bye!", /Goodbye/]];
  for (let i = 0; i < replies.length; i++) {
    const [words, reply] = replies[i]!;
    await ask(page, words);
    await expect(page.locator('[data-answer="TALK"]')).toHaveCount(i + 1);
    await expect(page.locator('[data-answer="TALK"]').last()).toContainText(reply);
    await expect(question(page)).toHaveValue("");
  }
  await expect(page.getByText("can’t verify")).toHaveCount(0);
  expect(sent(seen, "/answers")).toHaveLength(0);
  await ask(page, "Hi, how do I add a domain?");
  await expect(page.locator('[data-answer="ANSWER"]')).toBeVisible();
  // What came before was not a question, so it is not sent as one.
  expect(sent(seen, "/answers")[0]!.body).toEqual({ question: "Hi, how do I add a domain?" });
});

test("a message nothing is published about gets one question back and few choices", async ({ page }) => {
  await mock(page, { "/answers": (r) => ok(r, { type: "UNVERIFIED", guides: [], incident: false }) });
  await open(page);
  await ask(page, "zebra crossing recipes");
  const reply = page.locator('[data-answer="UNVERIFIED"]');
  await expect(reply).toContainText("I can’t verify that from the published Zoiko Mail information available to me.");
  await expect(reply).toContainText("Which part of Zoiko Mail is your question about?");
  await expect(reply.locator("button, a")).toHaveCount(3);
});

test("when the AI cannot write an answer, the closest guide answers in the chat", async ({ page }) => {
  await mock(page, { "/answers": (r) => r.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ success: false, error: { code: "SERVICE_TEMP_UNAVAILABLE", message: "x", details: { reason: "AI_UNAVAILABLE" } } }) }) });
  await open(page);
  await ask(page);
  const reply = page.locator('[data-answer="FOUND"]');
  await expect(reply).toContainText("The closest published guide, “Domain guide 1”, says:");
  await expect(reply.getByRole("listitem").filter({ hasText: "Check the address." })).toBeVisible();
  await reply.getByRole("button", { name: /Domain guide 1/ }).click();
  await expect(page.getByText("Check the address.")).toBeVisible();
});

test("when the AI's wording is refused, the guide's own steps are shown on the website too", async ({ page }) => {
  const guide = { key: "guide-1", topic: "features", title: "Sign in to Zoiko Mail", summary: "Open your mailbox.", version: 1 };
  await mock(page, { "/answers": (r) => ok(r, { type: "UNVERIFIED", near: true, guides: [guide] }) });
  await open(page);
  await ask(page, "how to sign in");
  const reply = page.locator('[data-answer="FOUND"]');
  await expect(reply.getByRole("listitem").filter({ hasText: "Check the address." })).toBeVisible();
  await expect(page.getByText(/can’t verify/)).toHaveCount(0);
  expect((await new AxeBuilder({ page }).include("[data-public-alet]").analyze()).violations).toEqual([]);
});

test("asked to write an email, it says it can't and shows how to do it", async ({ page }) => {
  const alet = { ...guide(2), key: "what-alet-ai-does", title: "What Alet AI does" };
  await mock(page, { "/answers": (r) => ok(r, { type: "UNVERIFIED", near: true, writing: true, guides: [guide(1), alet] }) });
  await open(page);
  await ask(page, "how to write the mail for sick leave");
  const area = page.locator('[data-answer="FOUND"]');
  await expect(area).toContainText("I can’t write the email itself in this public chat. Alet AI");
  await expect(area.getByRole("listitem").filter({ hasText: "Check the address." })).toBeVisible();
  await expect(area.getByRole("button", { name: /What Alet AI does/ })).toBeVisible();
});

test("a long conversation keeps the header, the newest answer and the box in place", async ({ page }) => {
  await mock(page);
  await open(page);
  for (let i = 0; i < 6; i += 1) {
    await ask(page, `How do I add domain ${i}?`);
    await expect(page.locator("[data-answer]")).toHaveCount(i + 1);
  }
  const panel = page.getByRole("complementary", { name: /Alet/ });
  const frame = (await panel.boundingBox())!;
  const header = (await panel.getByRole("button", { name: /^Close/ }).boundingBox())!;
  const box = (await question(page).boundingBox())!;
  const newest = (await page.locator("[data-answer]").last().boundingBox())!;
  expect(await panel.evaluate((e) => e.scrollTop)).toBe(0);
  expect(header.y).toBeGreaterThan(frame.y);
  expect(newest.y).toBeLessThan(box.y);
  // The question and the start of its answer are at the top, not cut off at the foot.
  expect(newest.y).toBeLessThan(frame.y + frame.height / 2);
  // The box sits at the foot of the panel, with only its notes under it.
  expect(frame.y + frame.height - (box.y + box.height)).toBeLessThan(110);
});

test("the website chat does not offer to write", async ({ page }) => {
  const seen = await mock(page);
  await open(page);
  await expect(page.getByRole("heading", { name: "Hi, I’m Alet, the Zoiko Mail virtual assistant." })).toBeVisible();
  await expect(page.getByText(/I use AI to answer from published Zoiko Mail information/)).toBeVisible();
  await expect(page.getByText(/write emails/)).toHaveCount(0);
  await ask(page);
  await expect(page.locator("[data-answer]")).toBeVisible();
  expect(sent(seen, "/answers")[0]!.body).not.toHaveProperty("helper");
});

test("contact, help topics and a lost connection follow the design", async ({ page }) => {
  let lose = false;
  const topics = ["features", "getting-started", "connections", "domains", "mail", "calendar", "security", "troubleshooting"].map((id) => ({ id, label: `Topic ${id}`, description: "About it" }));
  const seen = await mock(page, { "/help/topics": (r) => ok(r, { topics }), "/answers": (r) => (lose ? r.abort() : ok(r, ANSWER)) });
  await open(page);
  await press(page, /Contact the team/);
  const next = page.getByRole("list", { name: "Choose the next step" });
  await expect(next.getByRole("button")).toHaveText([/^Request support/, /^Talk to sales/, /^Browse help articles/]);
  await expect(page.getByText("Live chat isn’t available here.")).toBeVisible();
  // Everything there is to see comes before any question about the visitor.
  await press(page, /^Talk to sales/);
  await expect(page.getByRole("list", { name: "Choose your next step" }).getByRole("button")).toHaveText([/^Compare published plans/, /^See how Zoiko Mail works/, /^Request a product demo/, /^Explore migration questions/]);
  await expect(page.getByLabel(/email address/)).toHaveCount(0);
  expect((await new AxeBuilder({ page }).include("[data-public-alet]").analyze()).violations).toEqual([]);
  await press(page, "Back");
  await press(page, /^Browse help articles/);
  const tiles = page.getByRole("button", { name: /^Topic / });
  await expect(tiles).toHaveCount(6);
  await expect(tiles.first()).toContainText("getting-started");
  await press(page, "Show all 8 topics");
  await expect(tiles).toHaveCount(8);
  const find = page.getByRole("textbox", { name: "Search published guides" });
  await find.fill("my password is hunter22");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert").filter({ hasText: "looks like a password" })).toBeVisible();
  expect(sent(seen, "/help/search")).toHaveLength(0);
  expect((await new AxeBuilder({ page }).include("[data-public-alet]").analyze()).violations).toEqual([]);
  await press(page, "Clear the search");
  await expect(find).toBeFocused();
  await find.fill("domain");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: /Domain guide 1/ })).toBeVisible();
  await ask(page);
  await expect(page.locator('[data-answer="ANSWER"]')).toBeVisible();
  lose = true;
  await ask(page, "And for a second one?");
  // The whole of it can be read without scrolling.
  const problem = page.locator("[data-problem]");
  await expect(problem.getByRole("heading", { name: /couldn’t confirm/ })).toBeInViewport({ ratio: 1 });
  await expect(problem.getByRole("button", { name: "Check for the answer" })).toBeInViewport({ ratio: 1 });
  expect((await new AxeBuilder({ page }).include("[data-public-alet]").analyze()).violations).toEqual([]);
  await problem.getByRole("button", { name: "Close chat" }).click();
  await page.getByRole("button", { name: "Open Alet assistant" }).click();
  await expect(question(page)).toHaveValue("And for a second one?");
});

test("T33: going offline keeps what was typed, on this page only, and sends it once when back", async ({ page, context }) => {
  let offline = false;
  const whenOnline = (answer: Answer): Answer => (route) => (offline ? route.abort("internetdisconnected") : answer(route));
  const seen = await mock(page, {
    "/answers": whenOnline((r) => ok(r, ANSWER)),
    "/requests/preview": whenOnline((r) => ok(r, { input: r.request().postDataJSON(), recipient: "support@zoikomail.com", consent: SUPPORT.consent, noticeVersion: "2026-12", about: [], reviewToken: "reviewed" })),
  });
  const cut = async (value: boolean) => { offline = value; await context.setOffline(value); };
  await open(page);
  // A question.
  await cut(true);
  await ask(page, "How do I add a domain?");
  await expect(page.getByRole("heading", { name: "Connection interrupted" })).toBeVisible();
  await expect(page.locator("[data-answer]")).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Assistant content" })).toContainText("How do I add a domain?");
  await cut(false);
  await press(page, "Try again");
  await expect(page.locator('[data-answer="ANSWER"]')).toBeVisible();

  // A request.
  await press(page, "Back");
  await press(page, /Contact the team/);
  await press(page, /^Request support/);
  await page.getByLabel("What is this about?").selectOption("using");
  await page.getByLabel(/Where should the team reply/).fill("visitor@example.com");
  await cut(true);
  const message = page.getByLabel(/What would you like to say/);
  await message.fill("How do folders work?");
  await press(page, "Review");
  await expect(page.getByRole("alert").first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Review before sending" })).toHaveCount(0);
  await expect(message).toHaveValue("How do folders work?");
  // Still there after leaving the form, and nowhere that outlives the page.
  await press(page, "Back");
  await press(page, /^Request support/);
  await expect(message).toHaveValue("How do folders work?");
  await expect(page.getByLabel(/Where should the team reply/)).toHaveValue("visitor@example.com");
  expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie, location.href]))).not.toMatch(/folders|visitor@/);

  await cut(false);
  await press(page, "Review");
  await expect(page.getByRole("heading", { name: "Review before sending" })).toBeFocused();
  expect(sent(seen, "/requests")).toHaveLength(0);
  await page.getByRole("checkbox").check();
  await press(page, "Submit support request");
  await expect(page.getByRole("heading", { name: "Your request was received" })).toBeVisible();
  expect(sent(seen, "/requests")).toHaveLength(1);
});

test("T37: the whole journey can be made with the keyboard alone", async ({ page }) => {
  const seen = await mock(page);
  await page.goto("/help");
  /** Tab, as a person would, until something is reached; and it can be seen that it was. */
  const reach = async (target: Locator, back = false) => {
    for (let i = 0; i < 80; i += 1) {
      if ((await target.count()) === 1 && (await target.evaluate((el) => el === document.activeElement))) {
        expect(await target.evaluate((el) => el.matches(":focus-visible"))).toBe(true);
        return;
      }
      await page.keyboard.press(back ? "Shift+Tab" : "Tab");
    }
    throw new Error(`Not reached with Tab: ${target}`);
  };
  const button = (name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });
  const use = async (target: Locator, key = "Enter") => { await reach(target); await page.keyboard.press(key); };

  await use(button("Open Alet assistant"));
  await expect(page.getByRole("heading", { name: /I’m Alet/ })).toBeFocused();
  // Ask, read the answer, open its source and come back.
  await reach(question(page));
  await page.keyboard.type("How do I add a domain?");
  await page.keyboard.press("Enter");
  await expect(page.locator('[data-answer="ANSWER"]')).toBeVisible();
  await reach(button(/Source 01 Domain guide 1/), true);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Domain guide 1" })).toBeVisible();
  await reach(button("Back"), true);
  await page.keyboard.press("Enter");
  await expect(page.locator('[data-answer="ANSWER"]')).toBeVisible();
  await reach(button("Back"), true);
  await page.keyboard.press("Enter");
  await expect(button(/Contact the team/)).toBeVisible();

  // Ask the team: fill in, review, agree, send.
  await use(button(/Contact the team/));
  await use(button(/^Request support/));
  await reach(page.getByLabel("What is this about?"));
  await page.keyboard.press("ArrowDown");
  await expect(page.getByLabel("What is this about?")).toHaveValue("using");
  await reach(page.getByLabel(/Where should the team reply/));
  await page.keyboard.type("visitor@example.com");
  await reach(page.getByLabel(/What would you like to say/));
  await page.keyboard.type("How do folders work?");
  await use(button("Review"));
  await expect(page.getByRole("heading", { name: "Review before sending" })).toBeFocused();
  await use(page.getByRole("checkbox"), "Space");
  await expect(page.getByRole("checkbox")).toBeChecked();
  await use(button("Submit support request"));
  await expect(page.getByRole("heading", { name: "Your request was received" })).toBeFocused();
  expect(sent(seen, "/requests")).toHaveLength(1);

  // Leave the way anyone would, back to where it began.
  await page.keyboard.press("Escape");
  await expect(button("Open Alet assistant")).toBeFocused();
});

test("every step of a form takes focus, also the second time round", async ({ page }) => {
  await mock(page);
  await open(page);
  await toReview(page);
  await press(page, "Change something");
  await expect(page.getByRole("heading", { name: "Ask the support team" })).toBeFocused();
  await press(page, "Review");
  await expect(page.getByRole("heading", { name: "Review before sending" })).toBeFocused();
  await press(page, "Back");
  await press(page, "Back");

  await ask(page);
  await press(page, "Report a problem with this");
  await page.getByRole("radio", { name: "Incorrect information" }).check();
  await press(page, "Review");
  await expect(page.getByRole("heading", { name: "Review your report" })).toBeFocused();
  await press(page, "Change something");
  await expect(page.getByRole("heading", { name: "What needs attention?" })).toBeFocused();
  await press(page, "Review");
  await expect(page.getByRole("heading", { name: "Review your report" })).toBeFocused();
});

for (const [name, size] of [["a desktop", { width: 1280, height: 900 }], ["a small laptop", { width: 1024, height: 768 }], ["a phone", { width: 390, height: 844 }]] as const) {
  test(`the header names each screen as designed on ${name}`, async ({ page }) => {
    const phone = size.width < 600;
    await page.setViewportSize(size);
    await mock(page);
    await open(page);
    const head = async (title: string, desktop: string, small = desktop) => {
      const heading = page.locator("[data-public-alet] h2").first();
      await expect(heading).toHaveText(title);
      const under = heading.locator("+ p");
      await expect(under).toHaveText(phone ? small : desktop);
      // The logo is always there, and the line under the name stays one line.
      await expect(page.locator("[data-public-alet] img").first()).toBeVisible();
      expect(await under.evaluate((el) => el.getClientRects().length && el.clientHeight / parseFloat(getComputedStyle(el).lineHeight))).toBeLessThan(1.5);
    };
    const home = async () => {
      const back = page.getByRole("button", { name: "Back", exact: true });
      while (await back.count()) await back.click();
    };
    const alet = "Ask Alet™";
    const screens: Array<[Array<string | RegExp>, string, string, string?]> = [
      [[], alet, "Zoiko Mail virtual assistant"],
      [[/^Compare plans/], alet, "Zoiko Mail public guide", "Public product guide"],
      [[/^Contact the team/], alet, "Zoiko Mail virtual assistant"],
      [[/^Contact the team/, /^Request support/], alet, "Support request • review", "Review support request"],
      [[/^Contact the team/, /^Talk to sales/], alet, "Public product guide"],
      [[/^Contact the team/, /^Talk to sales/, /^Request a product demo/], alet, "Demo request • review"],
      [["Display & language"], "Accessibility & language", "Alet settings"],
      [["Privacy"], alet, "Public AI assistant", "Privacy & data"],
      [[/^Something not working/], alet, "Public AI assistant", "Technical help"],
      [[/^Something not working/, /I can’t send email/], alet, "Public AI assistant", "Technical help"],
      [[/published service status/], alet, "Public AI assistant", "Service updates"],
      [[/^Connect, move or host/], alet, "Public AI assistant", "Migration guidance"],
    ];
    for (const [path, title, desktop, small] of screens) {
      for (const step of path) await press(page, step);
      await head(title, desktop, small);
      await home();
    }
    // The strip and its button share one line, as designed.
    const strip = await page.getByText("Public chat • No inbox access").boundingBox();
    const button = await page.getByRole("button", { name: "Display & language" }).boundingBox();
    expect(Math.abs(strip!.y + strip!.height / 2 - button!.y - button!.height / 2)).toBeLessThan(4);
  });
}

test("planned maintenance says how to prepare, and an incident does not", async ({ page }) => {
  let type = "maintenance";
  await mock(page, {
    "/status": (r) => ok(r, { verified: true, confirmedAt: "2026-12-28T09:00:00Z", validUntil: "2099-12-28T21:00:00Z", components: component("DEGRADED"), notices: [{ ...NOTICE, type, state: type === "incident" ? "INVESTIGATING" : "PLANNED" }] }),
  });
  await open(page);
  await press(page, /published service status/);
  await expect(page.locator("[data-prepare]")).toContainText("Do not change DNS or credentials.");
  type = "incident";
  await press(page, "Back");
  await press(page, /published service status/);
  await expect(page.locator("[data-notice]")).toContainText("Incident");
  await expect(page.locator("[data-prepare]")).toHaveCount(0);
});

/** A stand-in for the browser's microphone and voice: `hear` says something, `spoken` is what was read out. */
async function voices(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    const spoken: string[] = [];
    let ear: { onresult?: (e: unknown) => void; onerror?: (e: unknown) => void; onend?: () => void } | null = null;
    w.SpeechRecognition = class {
      start() { ear = this as never; w.started = ((w.started as number) ?? 0) + 1; }
      stop() { setTimeout(() => (this as never as { onend?: () => void }).onend?.()); }
      abort() { ear = null; w.aborted = true; }
    };
    w.hear = (words: string, end = true) => {
      if (words) ear?.onresult?.({ results: [Object.assign([{ transcript: words }], { isFinal: end })] });
      if (end) ear?.onend?.();
    };
    w.wrong = (error: string) => { ear?.onerror?.({ error }); ear?.onend?.(); };
    w.spoken = spoken;
    Object.defineProperty(window, "speechSynthesis", { value: { getVoices: () => ["David", "Zira", "Mark"].map((n) => ({ name: `Microsoft ${n} - English (United States)`, lang: "en-US", localService: true })), cancel: () => void (w.cancelled = true), speak: (u: { text: string; voice?: { name: string } }) => { spoken.push(u.text); w.voice = u.voice?.name; } } });
    w.SpeechSynthesisUtterance = class { constructor(public text: string) {} };
  });
}
const inPage = <T,>(page: Page, name: string, ...args: unknown[]) =>
  page.evaluate(([n, a]) => { const v = (window as unknown as Record<string, unknown>)[n as string]; return typeof v === "function" ? (v as (...x: unknown[]) => unknown)(...(a as unknown[])) : v; }, [name, args] as const) as Promise<T>;

test("voice: says where the sound goes first, then asks what was spoken and reads the answer aloud", async ({ page }) => {
  await voices(page);
  const seen = await mock(page);
  await open(page);
  await press(page, "Speak your question");
  await expect(page.getByText(/may send the sound to the browser’s maker/)).toBeVisible();
  // Nothing listens before that has been read and accepted.
  expect(await inPage(page, "started")).toBeUndefined();
  expect((await new AxeBuilder({ page }).include("[data-public-alet]").analyze()).violations.map((v) => v.id)).toEqual([]);
  await press(page, "Not now");
  await press(page, "Speak your question");
  await press(page, "Start speaking");
  await expect(page.getByText("Listening… ask your question now.")).toBeVisible();
  await inPage(page, "hear", "how do I add", false);
  await expect(question(page)).toHaveValue("how do I add");
  expect(sent(seen, "/answers")).toHaveLength(0);
  await inPage(page, "hear", "how do I add a domain");
  await expect(page.locator('[data-answer="ANSWER"]')).toBeVisible();
  expect(sent(seen, "/answers")[0]!.body).toMatchObject({ question: "how do I add a domain" });
  // The answer's words only: no heading, label or source number.
  await expect.poll(() => inPage<string[]>(page, "spoken")).toHaveLength(1);
  expect((await inPage<string[]>(page, "spoken"))[0]).toMatch(/^Zoiko Mail shows the DNS records to add\./);
  // The female voice, though a male one is first in the list.
  expect(await inPage(page, "voice")).toContain("Zira");
  await press(page, "Stop reading");
  await expect(page.getByRole("button", { name: "Read aloud" })).toBeVisible();
  expect((await new AxeBuilder({ page }).include("[data-public-alet]").analyze()).violations.map((v) => v.id)).toEqual([]);
  // Asked for once is enough.
  await press(page, "Speak your question");
  await expect(page.getByText("Listening… ask your question now.")).toBeVisible();
});

test("voice: a spoken password is not sent, a typed question is not read aloud, and closing stops it all", async ({ page }) => {
  await voices(page);
  const seen = await mock(page);
  await open(page);
  await press(page, "Speak your question");
  await press(page, "Start speaking");
  await inPage(page, "hear", "my password is hunter22");
  await expect(page.locator("#alet-problem")).toContainText("looks like a password");
  expect(sent(seen, "/answers")).toHaveLength(0);
  // Stopped before saying anything, or typed instead: neither is an error.
  await question(page).fill("");
  await press(page, "Speak your question");
  await press(page, "Stop listening");
  await expect(page.getByRole("button", { name: "Speak your question" })).toBeVisible();
  await expect(page.locator("#alet-problem")).toHaveCount(0);
  await press(page, "Speak your question");
  await question(page).fill("typed");
  await expect(page.getByText("Listening… ask your question now.")).toHaveCount(0);
  await inPage(page, "hear", "something else");
  await expect(question(page)).toHaveValue("typed");
  await press(page, "Speak your question");
  await inPage(page, "wrong", "not-allowed");
  await expect(page.locator("#alet-problem")).toContainText("The microphone is blocked");
  await ask(page);
  await expect(page.locator('[data-answer="ANSWER"]')).toBeVisible();
  await page.waitForTimeout(200);
  expect(await inPage(page, "spoken")).toEqual([]);
  await press(page, "Read aloud");
  await expect.poll(() => inPage(page, "spoken")).toHaveLength(1);
  await press(page, "Speak your question");
  await expect(page.getByRole("button", { name: "Read aloud" })).toBeVisible();
  await page.getByRole("button", { name: /^Close/ }).click();
  expect(await inPage(page, "aborted")).toBe(true);
});

test("voice: the server's clear voice reads in order, stops when told, and gives way to the browser's", async ({ page }) => {
  await voices(page);
  // Stands in for the loudspeaker: `heard` is what was played, by length.
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    const heard: string[] = [];
    Object.assign(w, { heard, halted: 0 });
    w.AudioContext = class {
      state = "running"; destination = {};
      get currentTime() { return performance.now() / 1000; }
      async resume() {}
      async decodeAudioData(data: ArrayBuffer) { return { duration: 0.2, text: new TextDecoder().decode(data) }; }
      createBufferSource() {
        const part = { buffer: null as { text: string } | null, onended: null as (() => void) | null, connect() {}, start(at: number) { heard.push(part.buffer!.text); setTimeout(() => part.onended?.(), (at - performance.now() / 1000 + 0.2) * 1000); }, stop() { (w.halted as number)++; } };
        return part;
      }
    };
  });
  let working = true;
  const long = { ...ANSWER, sentences: [{ text: "Open Settings and choose Domains from the list on the left. Then choose Add domain and type its name there.", source: 1 }] };
  const seen = await mock(page, {
    "/config": (route) => ok(route, { ...CONFIG, clearVoice: true }),
    "/answers": (route) => ok(route, long),
    "/speech": (route) => {
      const { text } = route.request().postDataJSON();
      if (!text) return route.fulfill({ status: 204 });
      return working || text.startsWith("Open") ? route.fulfill({ contentType: "audio/wav", body: text }) : fail(route, 503);
    },
  });
  await open(page);
  await press(page, "Speak your question");
  // With this voice the answer's text goes to no one, so nothing says it does.
  await expect(page.getByText(/may send the sound to the browser’s maker/)).toBeVisible();
  await expect(page.getByText(/send an answer’s text/)).toHaveCount(0);
  await press(page, "Start speaking");
  await inPage(page, "hear", "how do I add a domain");
  await expect.poll(async () => (await inPage<string[]>(page, "heard")).join("|")).toMatch(/^Open Settings .* left\.\|Then choose Add domain/);
  expect(await inPage(page, "spoken")).toEqual([]);
  expect(sent(seen, "/speech").every((s) => !s.session)).toBe(true);
  // It says so itself when it has finished.
  await expect(page.getByRole("button", { name: "Read aloud" })).toBeVisible();
  await press(page, "Read aloud");
  await press(page, "Stop reading");
  await expect(page.getByRole("button", { name: "Read aloud" })).toBeVisible();
  // What the server cannot say, the browser does, from that sentence on.
  working = false;
  await press(page, "Read aloud");
  await expect.poll(async () => (await inPage<string[]>(page, "spoken")).join("|")).toMatch(/^Then choose Add domain/);
  expect(await inPage(page, "voice")).toContain("Zira");
});

test("voice: is not offered when it is switched off, and there is no microphone where the browser cannot listen", async ({ page }) => {
  await page.addInitScript(() => {
    for (const name of ["SpeechRecognition", "webkitSpeechRecognition"]) Object.defineProperty(window, name, { value: undefined, configurable: true });
  });
  let voice = true;
  await mock(page, { "/config": (r) => ok(r, { ...CONFIG, voice }) });
  await open(page);
  await expect(page.getByRole("button", { name: "Speak your question" })).toHaveCount(0);
  await ask(page);
  await expect(page.getByRole("button", { name: "Read aloud" })).toBeVisible();
  voice = false;
  await page.reload();
  await open(page);
  await ask(page);
  await expect(page.locator('[data-answer="ANSWER"]')).toBeVisible();
  await expect(page.getByRole("button", { name: "Read aloud" })).toHaveCount(0);
});

test("a question whose answer was lost is checked first, and not sent twice", async ({ page }) => {
  let outcome: object = { state: "DONE", answer: ANSWER };
  const seen = await mock(page, { "/answers": (r) => r.abort(), "/answer-outcome": (r) => ok(r, outcome) });
  await open(page);
  await ask(page);
  await expect(page.getByRole("heading", { name: /couldn’t confirm that your question arrived/ })).toBeVisible();
  await expect(page.locator("[data-delivery]")).toHaveText("Not confirmed");
  await press(page, "Check for the answer");
  await expect(page.locator('[data-answer="ANSWER"]')).toBeVisible();
  await expect(page.locator("[data-delivery]")).toHaveCount(0);
  expect(sent(seen, "/answers")).toHaveLength(1);
  // Never received: the same words typed again use the same key and the same place.
  outcome = { state: "NOT_RECEIVED" };
  await ask(page, "Can I use two domains?");
  await expect(page.locator("[data-delivery]")).toHaveText("Not confirmed");
  await ask(page, "Can I use two domains?");
  await expect.poll(() => sent(seen, "/answers").length).toBe(3);
  const [, first, again] = sent(seen, "/answers");
  expect(again!.key).toBe(first!.key);
  await expect(page.locator("[data-turn]")).toHaveCount(2);
});

test("Stop tells the server, so that nobody goes on writing", async ({ page }) => {
  const seen = await mock(page, { "/answers": () => {} });
  await open(page);
  await ask(page);
  await press(page, "Stop");
  await expect.poll(() => seen.filter((x) => x.path.startsWith("/answers/by-key/")).length).toBe(1);
  expect(seen.find((x) => x.path.startsWith("/answers/by-key/"))!.path).toContain(sent(seen, "/answers")[0]!.key);
});

test("End and clear in one tab empties every other tab", async ({ page, context }) => {
  await mock(page);
  await open(page);
  await ask(page);
  await expect(page.locator('[data-answer="ANSWER"]')).toBeVisible();
  const other = await context.newPage();
  const seen = await mock(other);
  await open(other);
  await ask(other, "A question in the other tab?");
  await expect(other.locator('[data-answer="ANSWER"]')).toBeVisible();
  await page.bringToFront();
  await press(page, "Menu");
  await press(page, "End and clear this chat");
  await press(page, "End and clear");
  await expect(other.locator("[data-turn]")).toHaveCount(0);
  await expect(other.getByRole("heading", { name: /I’m Alet/ })).toBeVisible();
  await expect(other.locator("[data-chats]")).toHaveCount(0);
  expect(sent(seen, "/sessions/current")).toHaveLength(1);
  await other.waitForTimeout(600);
  expect(await other.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("zoiko-alet-history")))).toEqual([]);
});

test("a question about a certificate, a provider or the status shows the published record at once", async ({ page }) => {
  let route = "trust";
  await mock(page, {
    "/answers": (r) => ok(r, { type: "ROUTE", route }),
    "/claims": (r) => ok(r, { topics: [{ id: "security-controls", label: "Security controls", status: "PUBLISHED", claims: [] }, { id: "assurance", label: "Certifications and reports", status: "UNVERIFIED", claims: [] }] }),
  });
  await open(page);
  await ask(page, "Are you SOC 2 certified?");
  await expect(page.locator('[data-trust-record="UNVERIFIED"]')).toContainText("I can’t verify anything about “Certifications and reports” from approved public evidence.");
  await press(page, "Open “Certifications and reports”");
  await expect(page.locator('[data-claim-topic="assurance"]')).toBeVisible();
  await expect(page.getByText("They are not legal, audit or contractual assurances.")).toBeVisible();
  await page.getByRole("button", { name: "Security controls" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Security controls: published" })).toHaveCount(1);

  route = "moving";
  await ask(page, "Can I connect my Gmail account?");
  await expect(page.locator("[data-moving-record]").last()).toContainText("Connect an existing mailbox, Gmail: Published as available, with limits.");
  await expect(page.locator("[data-moving-record]").last()).toContainText("This chat can’t move or open your email.");
  await press(page, "Open “Connect an existing mailbox”");
  await expect(page.getByLabel("Where is your email now?")).toHaveValue("gmail");

  route = "status";
  await ask(page, "Is Zoiko Mail down?");
  await expect(page.locator("[data-live-status]").last()).toContainText("Slow sending: Cause identified.");
  await expect(page.locator("[data-live-status]").last()).toContainText("Confirmed by the Zoiko Mail team");
});

test("status can be checked again, marks what it cannot confirm, and says when a notice is withdrawn", async ({ page }) => {
  let down = false;
  let notices: object[] = [{ ...NOTICE, summary: "Sending is slow for some people.", nextUpdateAt: "2026-12-28T12:00:00Z" }];
  await mock(page, { "/status": (r) => (down ? fail(r, 503) : ok(r, { verified: true, sample: true, confirmedAt: "2026-12-28T09:00:00Z", validUntil: "2099-12-28T21:00:00Z", components: component("DEGRADED"), notices })) });
  await open(page);
  await press(page, "Check the published service status");
  await expect(page.locator("[data-sample]")).toContainText("SAMPLE");
  await expect(page.locator("[data-notice]")).toContainText("Next update expected");
  await expect(page.locator("[data-notice]")).toContainText("Sending is slow for some people.");
  await expect(page.getByRole("status").filter({ hasText: "Not working normally: Sending email, slower or limited." })).toHaveCount(1);
  down = true;
  await press(page, "Check again");
  await expect(page.locator("[data-doubt]")).toBeVisible();
  await expect(page.locator('[data-component="sending"]')).toHaveAttribute("data-state", "UNKNOWN");
  down = false;
  notices = [];
  await page.locator("[data-doubt]").getByRole("button", { name: "Check again" }).click();
  await expect(page.getByText("A notice that was shown here before has been withdrawn.").first()).toBeVisible();
  await expect(page.locator("[data-doubt]")).toHaveCount(0);
});

test("going offline is said at once, and so is coming back", async ({ page, context }) => {
  await mock(page);
  await open(page);
  await context.setOffline(true);
  await expect(page.locator("[data-offline]")).toContainText("You’re offline.");
  await context.setOffline(false);
  await expect(page.locator("[data-offline]")).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: "Connection restored." })).toHaveCount(1);
});

test("a question put in a form is pointed out and can be taken out, and the receipt lists what was sent", async ({ page }) => {
  await mock(page, { "/answers": (r) => ok(r, { type: "UNVERIFIED", guides: [] }), "/outcome": (r) => ok(r, { saved: true, receipt: { reference: "ZM-SUP-TEST" }, progress: "IN_PROGRESS" }) });
  await open(page);
  await ask(page, "Can it sort my stamps?");
  await press(page, "Ask the team this question");
  const message = page.getByLabel(/What would you like to say/);
  await expect(message).toHaveValue("Can it sort my stamps?");
  await page.locator("[data-prefilled]").getByRole("button", { name: "Remove it" }).click();
  await expect(message).toHaveValue("");
  await expect(message).toBeFocused();
  await message.fill("How do folders work?");
  await page.getByLabel("What is this about?").selectOption("using");
  await page.getByLabel(/Where should the team reply/).fill("visitor@example.com");
  await press(page, "Review");
  const submit = page.getByRole("button", { name: "Submit support request" });
  await expect(submit).toHaveAttribute("aria-disabled", "true");
  await page.getByLabel(SUPPORT.consent).check();
  await expect(submit).toHaveAttribute("aria-disabled", "false");
  await submit.click();
  const receipt = page.locator('[data-phase="done"]');
  await expect(receipt).toContainText("How do folders work?");
  await expect(receipt).toContainText("visitor@example.com");
  await press(page, "See how far it has got");
  await expect(receipt).toContainText("The team is working on it.");
});

test("a guided problem is named, asks one thing, numbers its steps and leads on when one still fails", async ({ page }) => {
  await mock(page, { "/problems": (r) => ok(r, { routes: [{ id: "connecting", title: "Account or email app connection", description: "Connection", guideKey: "guide-1" }], providers: [{ provider: "gmail", label: "Gmail", state: "NOT_VERIFIED", caveats: [], reviewedAt: null }] }) });
  await open(page);
  await press(page, /Something not working/);
  await press(page, /Account or email app connection/);
  await expect(page.getByText("Your problem: Account or email app connection")).toBeVisible();
  await expect(page.getByText("General guidance • No account diagnosis")).toBeVisible();
  await page.getByLabel(/Are you already signed in/).selectOption("No");
  await expect(page.getByText("Sign in to Zoiko Mail first.").first()).toBeVisible();
  await expect(page.getByText("Step 2 of 2")).toBeVisible();
  await page.getByRole("group", { name: /Look in Spam/ }).getByRole("button", { name: "Still a problem" }).click();
  await expect(page.locator("[data-still]")).toBeVisible();
  await press(page, "Choose another problem");
  await expect(page.getByRole("heading", { name: "What do you need help with?" })).toBeVisible();
});

test("warnings: no record for a provider, an answer from other guides, and a question not in English", async ({ page }) => {
  let reply: object = { ...ANSWER, beyond: true, sources: [{ ...ANSWER.sources[0], notConfirmed: true }] };
  await mock(page, { "/answers": (r) => ok(r, reply) });
  await open(page);
  await press(page, /Something not working/);
  await press(page, /I can’t send email/);
  await press(page, "Ask about this guide");
  await ask(page, "And for a domain?");
  await expect(page.locator("[data-beyond]")).toContainText("The guide “Domain guide 1” doesn’t say");
  await expect(page.locator("[data-answer] [data-not-confirmed]")).toContainText("No approved record confirms yet");
  reply = { type: "UNVERIFIED", guides: [] };
  await ask(page, "¿Cómo puedo conectar el correo?");
  await expect(page.locator("[data-language]")).toContainText("I can answer in English only");
  await ask(page, "Can it sort my stamps?");
  await expect(page.locator("[data-turn]").last().locator("[data-language]")).toHaveCount(0);
});

test("use is counted by name only, and only where the server allows it", async ({ page }) => {
  let counts = false;
  const seen = await mock(page, { "/config": (r) => ok(r, { ...CONFIG, counts }) });
  await open(page);
  await ask(page, "How do I add a canaryword domain?");
  await expect(page.locator('[data-answer="ANSWER"]')).toBeVisible();
  expect(sent(seen, "/usage")).toHaveLength(0);
  counts = true;
  await open(page);
  await ask(page, "How do I add a canaryword domain?");
  await expect(page.locator('[data-answer="ANSWER"]')).toBeVisible();
  await expect.poll(() => sent(seen, "/usage").map((x) => x.body!.event)).toEqual(expect.arrayContaining(["widget_open", "question_sent", "answer_grounded"]));
  for (const x of sent(seen, "/usage")) {
    expect(Object.keys(x.body!)).toEqual(["event"]);
    expect(x.session).toBeUndefined();
  }
});

test("Escape leaves a report for the answer, and a serious reason points to what to do now", async ({ page }) => {
  await mock(page);
  await open(page);
  await ask(page);
  await press(page, "Report a problem with this");
  await expect(page.getByText("This is about this one answer, not the whole chat.")).toBeVisible();
  await page.getByLabel("Unsafe or misleading guidance").check();
  await expect(page.locator("[data-serious]")).toContainText("not for emergencies");
  await page.keyboard.press("Escape");
  await expect(page.locator('[data-answer="ANSWER"]')).toBeVisible();
});
