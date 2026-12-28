import { createServer, type Server } from "node:http";
import { readFileSync } from "node:fs";
import { expect, test, type Page, type Route } from "@playwright/test";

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
  defaultLocale: "en-US",
  locales: [{ tag: "en-US", label: "English (United States)", direction: "ltr" }],
  links: {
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
    if (path === "/help/topics") return ok(route, { topics: [{ id: "connections", label: "Connecting email", description: "How mailboxes connect", guideCount: 1 }] });
    if (path === "/help/topics/connections") return ok(route, { guides: [guide(1)] });
    if (path === "/help/search") return ok(route, { results: Array.from({ length: 8 }, (_, i) => guide(i + 1)), hasMore: false });
    if (path.startsWith("/help/articles/")) return ok(route, ARTICLE);
    if (path === "/claims")
      return ok(route, { topics: [{ id: "assurance", label: "Certifications and reports", status: "UNVERIFIED", claims: [] }] });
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

test("sends no sign-in token, and never a secret", async ({ page }) => {
  const seen = await mock(page);
  await page.addInitScript(() => {
    for (const key of ["zoiko.access_token", "zoiko.platform_token"]) localStorage.setItem(key, "signed-in-secret");
  });
  await openChat(page);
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
  await expect(page.getByRole("heading", { name: "This guide is no longer available" })).toBeVisible();
  await expect(page.getByText("Your mailbox stays")).toHaveCount(0);
});

test("claims nothing it has no source for", async ({ page }) => {
  await mock(page, { "/help/search": (route) => ok(route, { results: [], hasMore: false }) });
  await openChat(page);
  await page.getByRole("button", { name: /Security and privacy/ }).click();
  await expect(page.locator('[data-claim-topic="assurance"]')).toContainText("I can’t confirm this from approved public sources.");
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
  await expect(page.locator('[data-route="create_workspace"]').getByRole("link")).toHaveAttribute("href", /step=register/);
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
  for (const name of [/how to get started/, /Read the steps.*organization/]) {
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

for (const path of ["/login", "/login/admin"]) {
  test(`never covers a control on ${path} on a phone`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await mock(page);
    await page.goto(path);
    await launcher(page).scrollIntoViewIfNeeded();
    const covered = await launcher(page).evaluate((el) => {
      const a = el.getBoundingClientRect();
      return Array.from(document.querySelectorAll<HTMLElement>("button, a, input"))
        .filter((x) => x !== el && x.offsetParent)
        .map((x) => ({ text: x.textContent, r: x.getBoundingClientRect() }))
        .filter(({ r }) => r.width && r.left < a.right && r.right > a.left && r.top < a.bottom && r.bottom > a.top)
        .map((x) => x.text);
    });
    expect(covered).toEqual([]);
    await launcher(page).click();
    await expect(page.getByRole("dialog", { name: /Ask Alet/ })).toBeVisible();
  });
}

test("text and controls have enough contrast", async ({ page }) => {
  await mock(page);
  await openChat(page);
  await page.getByRole("button", { name: /how to get started/ }).click();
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

test("is absent when switched off, when it cannot load, and inside the product", async ({ page }) => {
  await mock(page, { "/config": (route) => ok(route, { ...CONFIG, enabled: false }) });
  await page.goto("/help");
  await page.waitForResponse("**/public/alet/config");
  await expect(launcher(page)).toHaveCount(0);

  await page.unroute("**/api/v1/public/alet/**");
  const refused = await mock(page, { "/config": (route) => route.abort() });
  await page.goto("/privacy");
  await expect.poll(() => refused.length).toBeGreaterThan(0);
  await page.waitForTimeout(500);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(launcher(page)).toHaveCount(0);

  await page.unroute("**/api/v1/public/alet/**");
  const seen = await mock(page);
  // A page of the product, not one of the listed public pages.
  await page.goto("/invitation/accept");
  await page.waitForTimeout(1500);
  expect(new URL(page.url()).pathname).toBe("/invitation/accept");
  expect(seen).toEqual([]);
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

  test("leaves a contact link when the chat is unavailable", async ({ page }) => {
    await mock(page, { "/config": (route) => route.abort() });
    await page.goto(`http://localhost:${PORT}/`);
    await expect(page.getByRole("link", { name: "Contact Zoiko Mail" })).toHaveAttribute("href", "mailto:support@zoikomail.com");
    await expect(page.locator("iframe")).toHaveCount(0);
  });

  test("a website that is not on the list may not show it", async ({ request }) => {
    const res = await request.get("/alet/embed");
    const policy = res.headers()["content-security-policy"]!;
    expect(policy).toMatch(/^frame-ancestors 'self'/);
    expect(policy).not.toContain("*");
  });
});

test("the two copies of the secret check are the same", () => {
  const patterns = (path: string) => readFileSync(path, "utf8").split("const PATTERNS")[1];
  expect(patterns("components/public-alet/secret-screen.ts")).toBe(patterns("../Backend/src/modules/public-alet/secret-screen.ts"));
});
