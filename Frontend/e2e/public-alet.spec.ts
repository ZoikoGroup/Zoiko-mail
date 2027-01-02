import { openWebmail } from "./webmail-harness";
import { createServer, type Server } from "node:http";
import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page, type Route } from "@playwright/test";

/**
 * The public chatbot in a browser: what a visitor sees, with the API mocked so
 * failures can be produced on demand. Backend rules are in
 * Backend/tests/public-alet.test.ts.
 */
const link = (key: string, label: string, url: string) => ({ key, label, url });
const CONFIG = {
  enabled: true,
  name: "Alet™",
  aiAnswers: false,
  sessions: false,
  feedback: false,
  reportReasons: [],
  reportVersion: null,
  noticeVersion: "2026-12",
  topics: [{ id: "connections", label: "Connecting email" }, { id: "domains", label: "Domains" }],
  screens: ["plans", "status", "moving", "problems", "start"],
  forms: [],
  defaultLocale: "en-US",
  locales: [{ tag: "en-US", label: "English (United States)", direction: "ltr" }],
  links: {
    signIn: link("sign_in", "Sign in to Zoiko Mail", "http://localhost:3000/login"),
    support: link("contact_support", "Email support@zoikomail.com", "mailto:support@zoikomail.com"),
    sales: null,
    pricing: null,
    help: link("help_center", "Zoiko Mail help page", "http://localhost:3000/help"),
    privacy: link("privacy_notice", "Privacy policy", "http://localhost:3000/privacy"),
    accessibility: null,
  },
};
const guide = (n: number) => ({ key: `guide-${n}`, topic: "connections", title: `Connect mailbox ${n}`, summary: "How connecting works.", version: 3 });
const ARTICLE = {
  ...guide(1),
  paragraphs: ["Your mailbox stays with your provider.", "<img src=x onerror=window.__xss=1>"],
  background: [],
  steps: ["Sign in to your workspace.", "Open Connected accounts."],
  warning: "Never type a password in this chat.",
  links: [link("sign_in", "Sign in to Zoiko Mail", "http://localhost:3000/login")],
  publishedAt: "2026-12-01T00:00:00.000Z",
  reviewedAt: "2026-11-30T00:00:00.000Z",
};

interface Seen {
  path: string;
  headers: Record<string, string>;
  body: string | null;
}
type Answer = (route: Route) => Promise<void> | void;
const ok = (route: Route, data: unknown) => route.fulfill({ json: { success: true, data } });
const fail = (route: Route, status: number, code: string) => route.fulfill({ status, json: { success: false, error: { code, message: code } } });

async function mock(page: Page, over: Record<string, Answer> = {}): Promise<Seen[]> {
  const seen: Seen[] = [];
  await page.route("**/api/v1/public/alet/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.split("/public/alet")[1]!;
    seen.push({ path, headers: request.headers(), body: request.postData() });
    const custom = over[path];
    if (custom) return custom(route);
    if (path === "/config") return ok(route, CONFIG);
    if (path === "/help/current") return ok(route, { current: request.postDataJSON().refs });
    if (path === "/help/topics") return ok(route, { topics: [{ id: "connections", label: "Connecting email", description: "How mailboxes connect", guideCount: 1 }] });
    if (path === "/help/topics/connections") return ok(route, { guides: [guide(1)] });
    if (path === "/help/search") return ok(route, { results: Array.from({ length: 8 }, (_, i) => guide(i + 1)), hasMore: false });
    if (path.startsWith("/help/articles/")) return ok(route, ARTICLE);
    if (path === "/plans") return ok(route, { revision: "none", plans: [] });
    if (path === "/claims")
      return ok(route, { topics: ["assurance:Certifications and reports", "privacy:Privacy"].map((x) => ({ id: x.split(":")[0], label: x.split(":")[1], status: "UNVERIFIED", claims: [] })) });
    if (path === "/capabilities")
      return ok(route, {
        routes: [
          { id: "create_workspace", title: "Create an organization workspace", description: "New team", guideKey: "guide-1", action: link("create_workspace", "Open secure sign-up", "http://localhost:3000/login/admin?step=register") },
          { id: "use_domain", title: "Use a custom domain", description: "Before you start", guideKey: "guide-1", action: null },
        ],
      });
    return fail(route, 404, "NOT_FOUND");
  });
  return seen;
}

const launcher = (page: Page) => page.getByRole("button", { name: "Open Alet assistant" });
const field = (page: Page) => page.getByRole("textbox", { name: "Search Zoiko Mail help" });
async function openChat(page: Page, path = "/help") {
  await page.goto(path);
  await launcher(page).click();
  await expect(page.getByRole("heading", { name: /I’m Alet/ })).toBeFocused();
}

test("opens with its identity, limits and four choices, and closes back to the launcher", async ({ page }) => {
  await mock(page);
  await openChat(page);
  const panel = page.getByRole("complementary", { name: /public assistant/ });
  await expect(panel).toContainText("Zoiko Mail virtual assistant");
  await expect(panel).toContainText("Public chat • No inbox access");
  await expect(panel).toContainText("Do not share passwords or sensitive information.");
  await expect(panel).not.toHaveAttribute("aria-modal", /.*/);
  expect(await panel.locator("[data-action]").evaluateAll((els) => els.map((e) => e.getAttribute("data-action")))).toEqual([
    "explore_features", "compare_plans", "security_privacy", "contact_team",
  ]);
  await expect(launcher(page)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(launcher(page)).toBeFocused();
});

test("reaches a guide with the keyboard alone, and Back restores the results and place", async ({ page }) => {
  const seen = await mock(page);
  await openChat(page);
  await field(page).fill("connect outlook");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: /Results for/ })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "8 matching guides" })).toHaveCount(1);
  const last = page.getByRole("button", { name: /Connect mailbox 8/ });
  await last.focus();
  const area = page.getByRole("group", { name: "Assistant content" });
  const before = await area.evaluate((el) => el.scrollTop);
  expect(before).toBeGreaterThan(0);
  await page.keyboard.press("Enter");

  await expect(page.getByRole("heading", { name: "Connect mailbox 1" })).toBeVisible();
  await expect(page.getByText("version 3")).toContainText("Reviewed November 30, 2026");
  await expect(page.getByText("Public chat • No inbox access")).toBeVisible();
  // Article text is shown as text, whatever is in it.
  await expect(page.getByText("<img src=x")).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();

  const searches = seen.filter((s) => s.path === "/help/search").length;
  await page.getByRole("button", { name: "Back" }).click();
  await expect(last).toBeVisible();
  expect(Math.abs((await area.evaluate((el) => el.scrollTop)) - before)).toBeLessThan(3);
  await expect(field(page)).toHaveValue("connect outlook");
  expect(seen.filter((s) => s.path === "/help/search")).toHaveLength(searches);
});

for (const width of [1366, 390]) {
  test(`is in the signed-in app too, without the account's token, and covers no button (${width}px)`, async ({ page }) => {
    await openWebmail(page);
    await page.setViewportSize({ width, height: 768 });
    const seen = await mock(page);
    for (const path of ["/mail", "/mail/calendar", "/mail/tasks", "/mail/contacts", "/mail/storage", "/mail/help"]) {
      await page.goto(path);
      await expect(launcher(page), path).toBeVisible({ timeout: 30_000 });
      expect(new URL(page.url()).pathname).toBe(path);
    }
    await page.goto("/mail");
    await expect(page.getByText("Project update").first()).toBeVisible({ timeout: 30_000 });
    // Clear of the row of tabs and the round Compose button on a phone.
    const box = (await launcher(page).boundingBox())!;
    const compose = page.getByRole("button", { name: /^Compose/ }).or(page.getByRole("link", { name: /^Compose/ }));
    for (const button of await compose.all()) {
      const b = await button.boundingBox();
      if (b) expect(b.x + b.width <= box.x || b.x >= box.x + box.width || b.y + b.height <= box.y || b.y >= box.y + box.height).toBe(true);
    }
    await launcher(page).click();
    await expect(page.getByText("Public chat • No inbox access")).toBeVisible();
    // The app's own top bar stays in reach beside it.
    if (width > 1023) expect((await page.getByRole("complementary", { name: /Alet/ }).last().boundingBox())!.y).toBeGreaterThan(60);
    // It follows the app's own theme until another one is chosen in the chat,
    // which is still there after a reload and changes nothing in the app.
    const surface = () => page.locator("[data-public-alet]").evaluate((el) => getComputedStyle(el).getPropertyValue("--alet-surface").trim());
    const light = await surface();
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    await expect(page.getByRole("button", { name: "Use light theme" })).toBeVisible();
    expect(await surface()).not.toBe(light);
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
    await page.getByRole("button", { name: "Use dark theme" }).click();
    expect(await surface()).not.toBe(light);
    expect(await page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(false);
    await page.reload();
    await launcher(page).click();
    await page.getByRole("button", { name: "Use light theme" }).click();
    expect(await surface()).toBe(light);
    const found = await new AxeBuilder({ page }).include("[data-public-alet]").analyze();
    expect(found.violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
    expect(seen.length).toBeGreaterThan(0);
    for (const request of seen) expect(request.headers.authorization).toBeUndefined();

    // In the corner, but clear of Create task under a message, and of Send in
    // the workspace's own Alet AI, which is a chat of its own.
    const clear = async (button: Locator) => {
      await expect(button).toBeVisible({ timeout: 30_000 });
      await expect(launcher(page)).toBeVisible({ timeout: 30_000 });
      const a = (await launcher(page).boundingBox())!;
      const b = (await button.boundingBox())!;
      expect(b.x + b.width <= a.x || b.x >= a.x + a.width || b.y + b.height <= a.y || b.y >= a.y + a.height).toBe(true);
      // 16 to 24 pixels from the edge, as designed.
      if (width > 1023) expect(768 - a.y - a.height).toBe(16);
    };
    await page.goto("/mail");
    await page.getByText("Project update").first().click();
    await clear(page.getByRole("button", { name: "Create task" }));
    await clear(page.getByRole("button", { name: "Forward", exact: true }));
    await page.route("**/api/v1/assistant/conversations", (route) => route.fulfill({ json: { success: true, data: [] } }));
    await page.goto("/mail/alet");
    await clear(page.getByRole("button", { name: "Send", exact: true }));
  });
}

test("in the signed-in app, a chat that cannot start leaves nothing in its place", async ({ page }) => {
  await openWebmail(page);
  await mock(page, { "/config": (r) => r.abort() });
  await page.goto("/mail");
  await expect(page.getByText("Project update").first()).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1000);
  await expect(page.locator("[data-public-alet], [data-alet-fallback]")).toHaveCount(0);
});

test("sends no sign-in token, and never a secret", async ({ page }) => {
  const seen = await mock(page);
  await page.addInitScript(() => {
    for (const key of ["zoiko.access_token", "zoiko.platform_token"]) localStorage.setItem(key, "signed-in-secret");
  });
  await openChat(page);
  await field(page).fill("From: Ann <ann@example.com>\nTo: bob@example.com\nSubject: Hello");
  // Said while typing, before anything is sent.
  await expect(page.getByRole("alert").filter({ hasText: "It was not sent" })).toBeVisible();
  await page.keyboard.press("Enter");
  expect(seen.some((s) => s.path === "/help/search")).toBe(false);
  await field(page).fill("my password is Hunter2!");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert").filter({ hasText: "It was not sent" })).toBeVisible();
  await expect(field(page)).toBeFocused();
  expect(seen.some((s) => s.path === "/help/search")).toBe(false);

  await field(page).fill("connect");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: /Results for/ })).toBeVisible();
  for (const request of seen) {
    expect(request.headers.authorization).toBeUndefined();
    expect(request.headers.cookie).toBeUndefined();
  }
  // The words go in the body, not the address.
  expect(seen.find((s) => s.path === "/help/search")!.body).toContain("connect");
});

test("says what failed, keeps the words typed, and retries only when asked", async ({ page }) => {
  let status = 503;
  const seen = await mock(page, {
    "/help/search": (route) => (status ? fail(route, status, "X") : ok(route, { results: [guide(1)], hasMore: false })),
  });
  await openChat(page);
  await field(page).fill("connect");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Chat help is not available right now" })).toBeVisible();
  await expect(field(page)).toHaveValue("connect");
  await expect(page.getByRole("link", { name: "Email support@zoikomail.com" })).toBeVisible();
  const count = () => seen.filter((s) => s.path === "/help/search").length;
  const after = count();
  await page.waitForTimeout(1500);
  expect(count()).toBe(after);

  status = 429;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { name: "Too many requests" })).toBeVisible();
  status = 0;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { name: /Results for/ })).toBeVisible();
});

test("a guide withdrawn while the chat is open is not shown again", async ({ page }) => {
  let gone = false;
  await mock(page, { "/help/articles/guide-1": (route) => (gone ? fail(route, 410, "SOURCE_WITHDRAWN") : ok(route, ARTICLE)) });
  await openChat(page);
  await page.getByRole("button", { name: /Explore Zoiko Mail/ }).click();
  await page.getByRole("button", { name: /Connecting email/ }).click();
  await page.getByRole("button", { name: /Connect mailbox 1/ }).click();
  await expect(page.getByText("Your mailbox stays")).toBeVisible();
  await page.getByRole("button", { name: "Back" }).click();
  gone = true;
  await page.getByRole("button", { name: /Connect mailbox 1/ }).click();
  await expect(page.getByRole("heading", { name: "This reference is no longer available" })).toBeVisible();
  await expect(page.getByText("Your mailbox stays")).toHaveCount(0);
});

test("claims nothing it has no source for", async ({ page }) => {
  await mock(page, { "/help/search": (route) => ok(route, { results: [], hasMore: false }) });
  await openChat(page);
  await page.getByRole("button", { name: /Security and privacy/ }).click();
  await expect(page.locator('[data-claim-topic="assurance"]')).toContainText("I can’t confirm this from approved public sources.");
  // One topic at a time, as designed.
  await page.getByRole("button", { name: "Privacy", exact: true }).first().click();
  await expect(page.locator("[data-claim-topic]")).toHaveCount(1);
  await expect(page.locator('[data-claim-topic="privacy"]')).toBeVisible();
  await page.getByRole("button", { name: "Back" }).click();
  await page.getByRole("button", { name: /Compare plans/ }).click();
  await expect(page.getByText("I can’t verify any published plans or prices yet")).toBeVisible();
  await page.getByRole("button", { name: "Back" }).click();
  await page.getByRole("button", { name: /Contact the team/ }).click();
  await expect(page.getByText("Live chat isn’t available here")).toBeVisible();
  await field(page).fill("SOC 2");
  await page.keyboard.press("Enter");
  await expect(page.getByText("I couldn’t find a matching published guide")).toBeVisible();
});

test("offers no start button for something that is off", async ({ page }) => {
  await mock(page);
  await openChat(page);
  await page.getByRole("button", { name: /how to get started/ }).click();
  await page.getByRole("button", { name: /organization/ }).click();
  await expect(page.locator('[data-route="create_workspace"]').getByRole("link")).toHaveAttribute("href", /step=register/);
  await page.getByRole("button", { name: "Back" }).click();
  await page.getByRole("button", { name: /domain/i }).click();
  await expect(page.locator('[data-route="use_domain"]')).toContainText("can’t be started from here");
  await expect(page.locator('[data-route="use_domain"]').getByRole("link")).toHaveCount(0);
});

test("clearing asks first, then ignores a reply still on its way", async ({ page }) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await mock(page, {
    "/help/search": async (route) => {
      await held;
      await ok(route, { results: [guide(1)], hasMore: false }).catch(() => {});
    },
  });
  await openChat(page);
  await field(page).fill("connect");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Searching published guides…")).toBeVisible();
  await page.getByRole("button", { name: "Privacy", exact: true }).click();
  await page.getByRole("button", { name: "End and clear this chat" }).click();
  await expect(page.getByText("It is not a request to delete data held elsewhere.")).toBeVisible();
  await page.getByRole("button", { name: "End and clear", exact: true }).click();
  await expect(page.getByRole("heading", { name: /I’m Alet/ })).toBeFocused();
  await expect(field(page)).toHaveValue("");
  release();
  await page.waitForTimeout(400);
  await expect(page.getByRole("heading", { name: /Results for/ })).toHaveCount(0);
  expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]))).not.toContain("connect");
});

test("on a phone it is a true dialog that fits at 320px", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await mock(page);
  await openChat(page);
  const dialog = page.getByRole("dialog", { name: /Ask Alet/ });
  await expect(dialog).toHaveAttribute("aria-modal", "true");
  expect(await page.locator("main").first().evaluate((el) => el.closest("[inert]") !== null)).toBe(true);
  for (let i = 0; i < 20; i += 1) {
    await page.keyboard.press(i % 5 === 4 ? "Shift+Tab" : "Tab");
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest("[data-public-alet]")))).toBe(true);
  }
  const box = (await field(page).boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(568);
  for (const name of [/how to get started/, /organization/, /Read the steps.*organization/]) {
    await page.getByRole("button", { name }).click();
    const overflow = await dialog.evaluate((el) =>
      [el, ...Array.from(el.querySelectorAll("[role=group]"))].some((x) => x.scrollWidth > x.clientWidth + 1)
    );
    expect(overflow).toBe(false);
  }
  const small = await dialog.locator("button:visible, a:visible, input:visible").evaluateAll((els) =>
    els.map((e) => ({ t: e.textContent, w: e.getBoundingClientRect().width, h: e.getBoundingClientRect().height })).filter((r) => r.w < 24 || r.h < 24)
  );
  expect(small).toEqual([]);
  await page.keyboard.press("Escape");
  expect(await page.locator("main").first().evaluate((el) => el.closest("[inert]") !== null)).toBe(false);
});

for (const width of [1366, 390, 320]) {
  test(`the welcome page before sign-in shows the chat, and so does the sign-in it leads to (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 768 });
    const seen = await mock(page);
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1, name: "Turn email into clearer next steps." })).toBeVisible();
    await expect(launcher(page)).toBeVisible();
    expect(new URL(page.url()).pathname).toBe("/");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    // The button lies over none of the page's own links.
    const box = (await launcher(page).boundingBox())!;
    for (const link of await page.getByRole("link").all()) {
      const b = (await link.boundingBox())!;
      expect(b.x + b.width <= box.x || b.x >= box.x + box.width || b.y + b.height <= box.y || b.y >= box.y + box.height).toBe(true);
    }
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await launcher(page).click();
    await expect(page.getByText("Public chat • No inbox access")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(launcher(page)).toBeFocused();
    for (const request of seen) expect(request.headers.authorization).toBeUndefined();
    await page.getByRole("link", { name: "Sign in to Zoiko Mail" }).click();
    await page.waitForURL(/\/login/);
    await expect(launcher(page)).toHaveCount(1);
  });
}

test("somebody signed in gets their dashboard at /, with one chat", async ({ page }) => {
  await openWebmail(page);
  await mock(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: /Welcome back/ })).toBeVisible({ timeout: 30_000 });
  await expect(launcher(page)).toHaveCount(1);
});

test("each person signed in has a history of their own, apart from the public one", async ({ page }) => {
  const chat = (title: string) => JSON.stringify({ shape: 1, chats: [{ uid: title, title, at: Date.now(), turns: [{ question: title, at: Date.now(), answer: { type: "UNVERIFIED", guides: [] } }] }] });
  const token = (sub: string) => `x.${Buffer.from(JSON.stringify({ sub })).toString("base64url")}.x`;
  await openWebmail(page);
  await mock(page);
  await page.addInitScript(([ann, bob, open]) => {
    localStorage.setItem("zoiko-alet-history:ann", ann!);
    localStorage.setItem("zoiko-alet-history:bob", bob!);
    localStorage.setItem("zoiko-alet-history", open!);
    localStorage.setItem("zoiko.access_token", sessionStorage.getItem("as")!);
  }, [chat("Asked by Ann"), chat("Asked by Bob"), chat("Asked in public")]);
  for (const [who, title] of [["ann", "Asked by Ann"], ["bob", "Asked by Bob"]] as const) {
    await page.evaluate((t) => sessionStorage.setItem("as", t), token(who));
    await page.goto("/mail");
    await launcher(page).click();
    await expect(page.locator("[data-chats] button")).toHaveCount(1);
    await expect(page.locator("[data-chats]")).toContainText(title);
  }
  await page.goto("/help");
  await launcher(page).click();
  await expect(page.locator("[data-chats]")).toContainText("Asked in public");
});

for (const path of ["/login", "/login/admin"]) {
  test(`${path} shows the chat, which never covers a sign-in control at any width`, async ({ page }) => {
    const seen = await mock(page);
    for (const [width, height] of [[1917, 920], [1440, 900], [1280, 720], [1024, 700], [820, 1100], [768, 1024], [640, 800], [601, 800], [390, 844], [320, 640]] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(path);
      await expect(launcher(page)).toBeVisible();
      // Wherever the page and the form's own column are scrolled to.
      const covered = await launcher(page).evaluate(async (el) => {
        const card = document.querySelector<HTMLElement>("[data-auth-card]")!;
        const found = new Set<string>();
        for (let step = 0; step <= 20; step += 1) {
          for (const area of [document.scrollingElement as HTMLElement, card.parentElement!]) area.scrollTop = ((area.scrollHeight - area.clientHeight) * step) / 20;
          await new Promise(requestAnimationFrame);
          const a = el.getBoundingClientRect();
          for (const x of Array.from(card.querySelectorAll<HTMLElement>("button, a, input"))) {
            const r = x.getBoundingClientRect();
            if (r.width && r.left < a.right && r.right > a.left && r.top < a.bottom && r.bottom > a.top) found.add(x.textContent || x.id);
          }
        }
        return Array.from(found);
      });
      expect(covered, `${width}px`).toEqual([]);
      // The chat makes the page no wider than it is without it.
      const [withChat, without] = await page.locator("[data-public-alet]").evaluate((el: HTMLElement) => {
        const wide = document.documentElement.scrollWidth;
        el.style.display = "none";
        const plain = document.documentElement.scrollWidth;
        el.style.display = "";
        return [wide, plain];
      });
      expect(withChat, `${width}px`).toBe(without);
    }
    await launcher(page).click();
    await expect(page.getByRole("dialog", { name: /Ask Alet/ })).toBeVisible();
    await page.keyboard.press("Escape");
    // What is typed into the form stays in the form.
    await page.getByLabel("Email address").fill("someone@acme.test");
    await page.getByLabel("Password", { exact: true }).fill("Not-for-the-chat-1");
    await launcher(page).click();
    await expect(field(page)).toHaveValue("");
    expect(JSON.stringify(seen)).not.toMatch(/Not-for-the-chat|someone@acme/);
  });
}

test("is on no step after the password, for joining or confirming who somebody is", async ({ page }) => {
  await mock(page);
  for (const path of ["/staff/login", "/accept-invitation", "/invitation/accept", "/auth-status?state=ACCOUNT_SUSPENDED"]) {
    await page.goto(path);
    await page.waitForLoadState("load");
    await page.waitForTimeout(700);
    expect(new URL(page.url()).pathname).toBe(path.split("?")[0]);
    await expect(page.locator("[data-public-alet]"), path).toHaveCount(0);
    await expect(page.locator("[data-alet-fallback]"), path).toHaveCount(0);
  }
});

test("text and controls have enough contrast", async ({ page }) => {
  await mock(page);
  await openChat(page);
  await page.getByRole("button", { name: /how to get started/ }).click();
  await page.getByRole("button", { name: /organization/ }).click();
  await page.getByRole("button", { name: /Read the steps.*organization/ }).click();
  await expect(page.getByText("Your mailbox stays")).toBeVisible();
  const poor = await page.locator("[data-public-alet]").evaluate((root) => {
    const rgb = (c: string) => (c.match(/[\d.]+/g) ?? []).map(Number);
    const lum = ([r, g, b]: number[]) => {
      const f = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      return 0.2126 * f(r!) + 0.7152 * f(g!) + 0.0722 * f(b!);
    };
    const out: string[] = [];
    for (const el of Array.from(root.querySelectorAll<HTMLElement>("*"))) {
      const text = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent!.trim());
      if (!text || !el.offsetParent) continue;
      let at: HTMLElement | null = el;
      let bg = [0, 0, 0, 0];
      while (at) {
        const c = rgb(getComputedStyle(at).backgroundColor);
        if (c.length === 3 || c[3] === 1) { bg = c; break; }
        at = at.parentElement;
      }
      const [a, b] = [lum(rgb(getComputedStyle(el).color)), lum(bg)].sort((x, y) => y - x);
      const ratio = (a! + 0.05) / (b! + 0.05);
      if (ratio < 4.5) out.push(`${el.textContent!.slice(0, 40)}: ${ratio.toFixed(2)}`);
    }
    return out;
  });
  expect(poor).toEqual([]);
});

for (const width of [1280, 320]) {
  test(`every screen passes the accessibility checker at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 });
    await mock(page);
    await openChat(page);
    // The entrance animation is part transparent, which reads as low contrast.
    await page.waitForTimeout(300);
    const check = async (screen: string) => {
      const { violations } = await new AxeBuilder({ page })
        .include("[data-public-alet]")
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"])
        .analyze();
      expect(violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`), screen).toEqual([]);
    };
    const button = (name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });
    await check("welcome");
    for (const [open, shown] of [
      [/how to get started/, "How would you like to begin?"],
      [/Explore Zoiko Mail/, "What can I help you find?"],
      [/Compare plans/, "Compare Zoiko Mail plans"],
      [/Security and privacy/, "Security and privacy"],
      [/Contact the team/, "Contact the team"],
      ["Privacy", "Your privacy in this chat"],
      ["Display & language", "Display preferences"],
      ["Menu", "Menu"],
    ] as const) {
      await button(open).click();
      await expect(page.getByRole("heading", { name: shown, exact: true })).toBeVisible();
      await check(shown);
      await button("Back").click();
    }
    await field(page).fill("connect");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: /Results for/ })).toBeVisible();
    await check("results");
    await button(/Connect mailbox 1/).click();
    await expect(page.getByText("Your mailbox stays")).toBeVisible();
    await check("guide");
    await field(page).fill("my password is Hunter2!");
    await page.keyboard.press("Enter");
    await check("refused search");
  });
}

test("a guest session starts on opening, stays out of browser storage and ends on clearing", async ({ page }) => {
  const token = `pa_${"a".repeat(43)}`;
  let started = 0;
  const seen = await mock(page, {
    "/config": (route) => ok(route, { ...CONFIG, sessions: true }),
    "/sessions": async (route) => {
      started += 1;
      // Slow, so the first is still being created when the chat is cleared.
      if (started === 1) await new Promise((done) => setTimeout(done, 1500));
      await ok(route, { token, expiresAt: "2030-01-01T00:00:00.000Z" });
    },
    "/sessions/current": (route) => ok(route, { ended: true }),
  });
  const to = (path: string) => seen.filter((s) => s.path === path);
  await page.goto("/help");
  await expect(launcher(page)).toBeVisible();
  expect(to("/sessions")).toHaveLength(0);
  await launcher(page).click();
  await expect.poll(() => to("/sessions").length).toBe(1);

  await page.getByRole("button", { name: "Privacy", exact: true }).click();
  await page.getByText("How we use data").click();
  await expect(page.getByText("random session code that says nothing about you")).toBeVisible();
  await page.getByRole("button", { name: "End and clear this chat" }).click();
  await page.getByRole("button", { name: "End and clear", exact: true }).click();
  await expect.poll(() => to("/sessions/current").length).toBe(1);
  expect(to("/sessions/current")[0]!.headers["x-alet-session"]).toBe(token);
  await expect.poll(() => to("/sessions").length).toBe(2);
  expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie]))).not.toContain("pa_");
});

test("help works when a guest session cannot be started", async ({ page }) => {
  await mock(page, {
    "/config": (route) => ok(route, { ...CONFIG, sessions: true }),
    "/sessions": (route) => fail(route, 503, "SERVICE_TEMP_UNAVAILABLE"),
  });
  await openChat(page);
  await field(page).fill("connect");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: /Results for/ })).toBeVisible();
});

test("is absent when switched off, when it cannot load, and inside the product", async ({ page }) => {
  await mock(page, { "/config": (route) => ok(route, { ...CONFIG, enabled: false }) });
  await page.goto("/help");
  await page.waitForResponse("**/public/alet/config");
  await expect(launcher(page)).toHaveCount(0);
  await expect(page.locator("[data-alet-fallback]")).toHaveCount(0);

  await page.unroute("**/api/v1/public/alet/**");
  const refused = await mock(page, { "/config": (route) => route.abort() });
  await page.goto("/privacy");
  await expect.poll(() => refused.length).toBeGreaterThan(0);
  await page.waitForTimeout(500);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(launcher(page)).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Help and contact" })).toHaveAttribute("href", "/help");

  // Nobody has to reload the page: the icon comes back when the API does.
  await page.unroute("**/api/v1/public/alet/**");
  await mock(page);
  await expect(launcher(page)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("link", { name: "Help and contact" })).toHaveCount(0);

  await page.unroute("**/api/v1/public/alet/**");
  const seen = await mock(page);
  // A page of the product, not one of the listed public pages.
  await page.goto("/invitation/accept");
  await page.waitForTimeout(1500);
  expect(new URL(page.url()).pathname).toBe("/invitation/accept");
  expect(seen).toEqual([]);
});

test("a chat whose code cannot load leaves the page working, with a contact link", async ({ page, request }) => {
  await mock(page);
  // The page's own scripts are named in its HTML. The chat's are asked for later.
  const html = await (await request.get("/help")).text();
  await page.route("**/_next/static/chunks/**", (route) => (html.includes(new URL(route.request().url()).pathname.split("/_next/")[1]!) ? route.continue() : route.abort()));
  await page.goto("/help");
  await expect(page.getByRole("link", { name: "Help and contact" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
});

test("focus is kept through a retry, and a wait is honoured", async ({ page }) => {
  let wait = true;
  const seen = await mock(page, {
    "/help/search": (route) =>
      wait
        ? route.fulfill({ status: 429, json: { success: false, error: { code: "X", message: "X", details: { retryAfterSeconds: 2 } } } })
        : ok(route, { results: [guide(1)], hasMore: false }),
  });
  await openChat(page);
  await field(page).fill("connect");
  await page.keyboard.press("Enter");
  const again = page.getByRole("button", { name: "Try again" });
  await expect(again).toHaveAttribute("aria-disabled", "true");
  await again.click({ force: true });
  expect(seen.filter((s) => s.path === "/help/search")).toHaveLength(1);
  wait = false;
  await expect(again).toHaveAttribute("aria-disabled", "false");
  await again.click();
  await expect(page.getByRole("button", { name: /Connect mailbox 1/ })).toBeVisible();
  expect(await page.evaluate(() => Boolean(document.activeElement?.closest("[data-public-alet]")))).toBe(true);
});

test("a very short screen can still reach everything", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 256 });
  await mock(page);
  await openChat(page);
  const dialog = page.getByRole("dialog");
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  await page.getByRole("button", { name: /Contact the team/ }).click();
  await expect(page.getByRole("heading", { name: "Contact the team" })).toBeInViewport();
  await field(page).scrollIntoViewIfNeeded();
  await expect(field(page)).toBeInViewport();
});

test("a phone's Back button closes the chat and stays on the page", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 700 });
  await mock(page);
  await openChat(page);
  await page.goBack();
  await expect(launcher(page)).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/help");
  // Closing it any other way leaves nothing behind to go back through.
  const before = await page.evaluate(() => (history.state as { alet?: boolean } | null)?.alet ?? false);
  expect(before).toBe(false);
  await launcher(page).click();
  await page.keyboard.press("Escape");
  await expect.poll(() => page.evaluate(() => (history.state as { alet?: boolean } | null)?.alet ?? false)).toBe(false);
});

test("results say what was corrected, show the right screen and narrow by topic", async ({ page }) => {
  const seen = await mock(page, {
    "/help/search": (route) => ok(route, { results: [guide(1)], hasMore: false, corrected: "domain", route: "security" }),
  });
  await openChat(page);
  await field(page).fill("domian");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Showing results for “domain”.")).toBeVisible();
  await page.getByLabel("Show only").selectOption("domains");
  await expect.poll(() => seen.filter((s) => s.path === "/help/search").length).toBe(2);
  expect(JSON.parse(seen.filter((s) => s.path === "/help/search")[1]!.body!)).toMatchObject({ topic: "domains" });
  await page.locator("[data-route-hint]").getByRole("button").click();
  await expect(page.getByRole("heading", { name: "If your account may be at risk" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Sign in to Zoiko Mail/ })).toBeVisible();
});

test("a screen that staff stopped is not offered", async ({ page }) => {
  await mock(page, { "/config": (route) => ok(route, { ...CONFIG, screens: ["plans", "problems", "start"] }) });
  await openChat(page);
  await expect(page.getByRole("button", { name: /how to get started/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /published service status/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Connect, move or host/ })).toHaveCount(0);
});

test.describe("in a browser set to another language", () => {
  test.use({ locale: "ja-JP" });
  test("says that help is in English", async ({ page }) => {
    await mock(page);
    await openChat(page);
    await expect(page.getByText(/Only English has been reviewed/)).toBeVisible();
  });
});

test("the screens are only fetched when somebody is about to open the chat", async ({ page }) => {
  await mock(page);
  const scripts: string[] = [];
  page.on("request", (r) => r.resourceType() === "script" && scripts.push(r.url()));
  await page.goto("/help");
  await expect(launcher(page)).toBeVisible();
  await page.waitForLoadState("networkidle");
  const before = scripts.length;
  await launcher(page).click();
  await expect(page.getByRole("heading", { name: /I’m Alet/ })).toBeFocused();
  expect(scripts.length).toBeGreaterThan(before);
});

test("larger text makes the words bigger and still fits", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await mock(page);
  await openChat(page);
  const size = () => page.getByRole("heading", { level: 3 }).first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  const before = await size();
  const settings = page.getByRole("button", { name: "Display & language" });
  await settings.click();
  await page.getByRole("checkbox", { name: /Larger text/ }).check();
  await page.getByRole("button", { name: "Back" }).click();
  await expect(settings).toBeFocused();
  expect(await size()).toBeGreaterThan(before * 1.2);
  const area = page.getByRole("group", { name: "Assistant content" });
  expect(await area.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
});

test.describe("on another website", () => {
  // The address the running app was told it may be shown on:
  // ALET_EMBED_ORIGINS=http://localhost:3300
  const PORT = 3300;
  let site: Server;
  let app: string;
  test.describe.configure({ mode: "serial" }); // one website, on one port
  test.beforeAll(async ({}, info) => {
    app = info.project.use.baseURL!;
    site = createServer((_req, res) => {
      res.setHeader("Content-Type", "text/html");
      res.end(`<!doctype html><html lang="en"><title>Website</title><body style="background:#fde">
        <main><h1>A website</h1><button>Website button</button></main>
        <script async src="${app}/alet-widget.js" data-contact="mailto:support@zoikomail.com"></script></body></html>`);
    });
    await new Promise<void>((resolve) => site.listen(PORT, resolve));
  });
  test.afterAll(async () => {
    await new Promise((resolve) => site.close(resolve));
  });

  test("opens, searches and closes inside its own frame", async ({ page }) => {
    await mock(page);
    await page.goto(`http://localhost:${PORT}/`);
    const frame = page.frameLocator('iframe[title="Zoiko Mail assistant"]');
    const start = frame.getByRole("button", { name: "Open Alet assistant" });
    await expect(start).toBeVisible();
    const element = page.locator("iframe");
    expect((await element.boundingBox())!.width).toBe(80);
    await start.click();
    await expect.poll(async () => (await element.boundingBox())!.width).toBeGreaterThanOrEqual(360);
    // Speaking a question works inside the website too, for this frame only.
    expect(await element.getAttribute("allow")).toMatch(/^microphone http/);
    await expect(frame.getByRole("heading", { name: /I’m Alet/ })).toBeFocused();
    await expect(frame.getByRole("complementary")).toBeVisible();
    await frame.getByRole("button", { name: /Contact the team/ }).click();
    await frame.getByRole("button", { name: "Privacy", exact: true }).click();
    await expect(frame.getByRole("link", { name: /Privacy policy \(opens a new tab\)/ })).toHaveAttribute("target", "_blank");
    await page.keyboard.press("Escape");
    await expect.poll(async () => (await element.boundingBox())!.width).toBe(80);
    await page.getByRole("button", { name: "Website button" }).click();
  });

  test("fills a phone screen and puts the website out of reach while open", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 700 });
    await mock(page);
    await page.goto(`http://localhost:${PORT}/`);
    const frame = page.frameLocator("iframe");
    await frame.getByRole("button", { name: "Open Alet assistant" }).click();
    await expect(frame.getByRole("dialog")).toHaveAttribute("aria-modal", "true");
    await expect.poll(async () => page.locator("iframe").boundingBox()).toMatchObject({ x: 0, y: 0, width: 390, height: 700 });
    expect(await page.locator("main").evaluate((el) => (el as HTMLElement).inert)).toBe(true);
    await frame.getByRole("button", { name: "Close assistant" }).click();
    await expect.poll(() => page.locator("main").evaluate((el) => (el as HTMLElement).inert)).toBe(false);
  });

  test("leaves a contact link while the chat cannot start, and shows the icon as soon as it can", async ({ page }) => {
    let down = true;
    await mock(page, { "/config": (route) => (down ? fail(route, 429, "X") : ok(route, CONFIG)) });
    await page.goto(`http://localhost:${PORT}/`);
    const contact = page.getByRole("link", { name: "Contact Zoiko Mail" });
    await expect(contact).toHaveAttribute("href", "mailto:support@zoikomail.com");
    const icon = page.frameLocator("iframe").getByRole("button", { name: "Open Alet assistant" });
    await expect(icon).toHaveCount(0);
    down = false;
    await expect(icon).toBeVisible({ timeout: 15_000 });
    await expect(contact).toHaveCount(0);
  });

  test("tries again when the app's own address was out of reach", async ({ page }) => {
    test.setTimeout(60_000);
    await mock(page);
    let down = true;
    await page.route("**/alet/embed", (route) => (down ? route.abort() : route.continue()));
    await page.goto(`http://localhost:${PORT}/`);
    await expect(page.getByRole("link", { name: "Contact Zoiko Mail" })).toBeVisible({ timeout: 20_000 });
    // The mocked API does not reach a frame that began as an error page, so
    // this only shows that the page is asked for again, and arrives.
    const arrives = page.waitForResponse((r) => r.url().endsWith("/alet/embed") && r.ok(), { timeout: 30_000 });
    down = false;
    await arrives;
  });

  test("goes away when staff have switched the chat off", async ({ page }) => {
    await mock(page, { "/config": (route) => ok(route, { ...CONFIG, enabled: false }) });
    await page.goto(`http://localhost:${PORT}/`);
    await expect(page.getByRole("link", { name: "Contact Zoiko Mail" })).toBeVisible();
    await expect(page.locator("iframe")).toHaveCount(0);
  });

  test("still appears when the app was slow to start, in place of the contact link", async ({ page }) => {
    await mock(page);
    let start!: () => void;
    const slow = new Promise<void>((resolve) => (start = resolve));
    await page.route("**/alet/embed", async (route) => {
      await slow;
      await route.continue();
    });
    await page.goto(`http://localhost:${PORT}/`, { waitUntil: "commit" });
    const contact = page.getByRole("link", { name: "Contact Zoiko Mail" });
    await expect(contact).toBeVisible({ timeout: 20_000 });
    start();
    await expect(page.frameLocator("iframe").getByRole("button", { name: "Open Alet assistant" })).toBeVisible();
    await expect(contact).toHaveCount(0);
  });

  test("gives the page back when the chat is stopped while it fills a phone", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 700 });
    let on = true;
    await mock(page, { "/config": (r) => ok(r, { ...CONFIG, enabled: on }), "/help/search": (r) => fail(r, 503, "X") });
    await page.goto(`http://localhost:${PORT}/`);
    const frame = page.frameLocator("iframe");
    await frame.getByRole("button", { name: "Open Alet assistant" }).click();
    await expect.poll(() => page.locator("main").evaluate((el) => (el as HTMLElement).inert)).toBe(true);
    on = false;
    await frame.getByRole("textbox").fill("connect");
    await page.keyboard.press("Enter");
    await expect(page.locator("iframe")).toHaveCount(0);
    expect(await page.locator("main").evaluate((el) => (el as HTMLElement).inert)).toBe(false);
    await expect(page.getByRole("link", { name: "Contact Zoiko Mail" })).toBeVisible();
    await page.getByRole("button", { name: "Website button" }).click();
  });

  test("on a phone the frame stays above the keyboard", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 700 });
    await mock(page);
    await page.goto(`http://localhost:${PORT}/`);
    await page.frameLocator("iframe").getByRole("button", { name: "Open Alet assistant" }).click();
    await expect.poll(async () => (await page.locator("iframe").boundingBox())!.height).toBe(700);
    await page.evaluate(() => {
      const view = window.visualViewport!;
      Object.defineProperty(view, "height", { value: 380, configurable: true });
      Object.defineProperty(view, "offsetTop", { value: 20, configurable: true });
      view.dispatchEvent(new Event("resize"));
    });
    await expect.poll(async () => page.locator("iframe").boundingBox()).toMatchObject({ y: 20, height: 380 });
  });

  test("a website that is not on the list may not show it", async ({ request }) => {
    const res = await request.get("/alet/embed");
    const policy = res.headers()["content-security-policy"]!;
    expect(policy).toMatch(/^frame-ancestors 'self'/);
    expect(policy).not.toContain("*");
    for (const rule of ["default-src 'self'", "connect-src 'self' http", "object-src 'none'", "base-uri 'none'", "form-action 'none'"]) expect(policy).toContain(rule);
    expect(policy).not.toContain("unsafe-eval");
  });
});

test("the chat window's wording is only in text.ts", () => {
  for (const file of ["views.tsx", "PublicAlet.tsx", "parts.tsx", "answer.tsx", "forms.tsx", "facts.tsx", "ChatBoundary.tsx"]) {
    const source = readFileSync(`components/public-alet/${file}`, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    const loose = [...Array.from(source.matchAll(/(?<!=)>\s*([A-Z][a-z’]+[^<>{}=;()]*)</g)), ...Array.from(source.matchAll(/(?:aria-label|title|placeholder|waiting)="([^"]+)"/g))];
    expect(loose.map((m) => m[1]), file).toEqual([]);
  }
});
