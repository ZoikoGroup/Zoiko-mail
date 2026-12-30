import { test, expect, type Page } from "@playwright/test";
import { API, ADMIN_CAPABILITIES, deny, json, signInAsAdmin } from "./admin-harness";

/**
 * The two sign-in pages, end to end in the browser.
 *
 *   /login        the Member sign-in: every method asks for the Member
 *                 workspace and ends in webmail or in a refusal, never in a
 *                 console. No registration (that creates an Owner).
 *   /login/admin  the console sign-in for Owners, Admins and Zoiko staff,
 *                 with registration.
 *
 * The API is stubbed: the server's side — a MEMBER request answered with a
 * Member session or 403 MEMBER_ACCESS_DENIED — is covered by
 * Backend/tests/member-login.test.ts. What only a browser shows is the
 * client's half: what each page offers and sends, where it lands, that a
 * non-Member answer to a Member sign-in is refused and never stored (even if
 * the server were to send one), the retired /login/member addresses, and the
 * admin's copy of the link.
 */

const LINK_KEY = "0123456789abcdef0123456789abcdef";

const CONSOLE_LINK = "Owner, admin or Zoiko staff? Admin console sign-in";
const MEMBER_LINK = "Just need your mailbox? Member sign-in";

function signedIn(workspace: string, role = workspace) {
  const session = {
    accessToken: "stub-access-token",
    refreshToken: "stub-refresh-token",
    expiresIn: "12h",
    user: { id: "u1", email: "sam@acme.test", displayName: "Sam" },
    tenant: { id: "t-acme", name: "Acme", planCode: "starter" },
    membership: { id: "m1", role },
    workspace,
  };
  return { state: "SIGNED_IN", session, ...session };
}

/** What a Member-scoped shell reads once the session exists. */
async function stubMemberShell(page: Page) {
  await page.route(`${API}/**`, (route) => {
    if (route.request().url().includes("/auth/")) return route.fallback();
    return route.fulfill(json({ items: [], count: 0 }));
  });
  await page.route(`${API}/auth/me`, (route) =>
    route.fulfill(
      json({
        id: "u1",
        email: "sam@acme.test",
        displayName: "Sam",
        tenant: { id: "t-acme", name: "Acme", planCode: "starter" },
        membership: { id: "m1", role: "MEMBER" },
        workspace: "MEMBER",
      })
    )
  );
}

/** Captures every /auth/login body and answers with `answer` (a Member session by default). */
async function captureLogin(
  page: Page,
  answer: () => ReturnType<typeof json> | ReturnType<typeof deny> = () => json(signedIn("MEMBER"))
): Promise<Array<Record<string, unknown>>> {
  const bodies: Array<Record<string, unknown>> = [];
  await page.route(`${API}/auth/login`, (route) => {
    bodies.push(route.request().postDataJSON() as Record<string, unknown>);
    return route.fulfill(answer());
  });
  return bodies;
}

/** Captures the revocations a refused sign-in sends for the session it will not keep. */
async function captureLogout(page: Page): Promise<unknown[]> {
  const revoked: unknown[] = [];
  await page.route(`${API}/auth/logout`, (route) => {
    revoked.push(route.request().postDataJSON());
    return route.fulfill(json({}));
  });
  return revoked;
}

async function fillAndSubmit(page: Page, email = "sam@acme.test", password = "Password123!") {
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Log In", exact: true }).click();
}

/** Every token this browser could be holding: none, after a refused sign-in. */
function storedTokens(page: Page) {
  return page.evaluate(() => ({
    access: localStorage.getItem("zoiko.access_token"),
    refresh: localStorage.getItem("zoiko.refresh_token"),
    platform: localStorage.getItem("zoiko.platform_token"),
  }));
}

/** The form's own message: other alerts can be on the page, such as a provider that is not set up. */
const refusal = (page: Page, text: RegExp) => page.getByRole("alert").filter({ hasText: text });

const NO_TOKENS = { access: null, refresh: null, platform: null };

test.describe("the Member sign-in page (/login)", () => {
  test("is the Member sign-in, with registration in place and a link to the console sign-in", async ({ page }) => {
    await page.goto("/login");
    await expect(page.getByRole("heading", { name: "Welcome back!" })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText("Sign in to your Zoiko Mail mailbox.")).toBeVisible();
    await expect(page).toHaveTitle("Sign In | Zoiko Mail");

    await expect(page.getByLabel("Email address")).toBeVisible();
    await expect(page.getByLabel("Password", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Log In", exact: true })).toBeVisible();

    // All three tabs, switching in place on the same card.
    await expect(page.getByRole("tab", { name: "Login" })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Register" })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Reset Password" })).toBeVisible();

    // Google and Microsoft stay, and ask for the Member workspace like the password does.
    // Without a Google client id, as on a test build, the page says so instead.
    await expect(page.getByText(/^(Continue with Google|Google sign-in is not configured\.)$/).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Continue with Microsoft" })).toBeVisible();

    await expect(page.getByRole("link", { name: CONSOLE_LINK })).toHaveAttribute("href", "/login/admin");
    await expect(page.getByRole("heading", { name: "Admin console" })).toHaveCount(0);
  });

  test("signs in for the Member workspace and lands in webmail", async ({ page }) => {
    await stubMemberShell(page);
    const bodies = await captureLogin(page);

    await page.goto("/login");
    await fillAndSubmit(page);

    await expect(page).toHaveURL(/\/mail$/, { timeout: 60_000 });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ email: "sam@acme.test", workspace: "MEMBER" });
    expect(bodies[0]!.tenantId).toBeUndefined();
  });

  test("checks the form before sending anything", async ({ page }) => {
    const bodies = await captureLogin(page);
    await page.goto("/login");
    await page.getByRole("button", { name: "Log In", exact: true }).click();
    await expect(page.getByText("Email is required.")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText("Password is required.")).toBeVisible();
    expect(bodies).toHaveLength(0);
  });

  test("an account without Member access is refused with the server's reason", async ({ page }) => {
    const bodies = await captureLogin(page, () =>
      deny(
        "MEMBER_ACCESS_DENIED",
        "This account doesn't have access to the Member workspace. Ask your workspace administrator to enable it. Owners and admins can sign in to their console from the admin sign-in page."
      )
    );

    await page.goto("/login");
    await fillAndSubmit(page);

    await expect(refusal(page, /doesn.t have access to the Member workspace/)).toBeVisible({ timeout: 60_000 });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ workspace: "MEMBER" });
    await expect(page).toHaveURL(/\/login$/);
    expect(await storedTokens(page)).toEqual(NO_TOKENS);
  });

  // Belt and braces: the server answers a MEMBER request with Member or a 403,
  // but should it ever answer with anything else, the browser refuses it too.
  for (const workspace of ["ADMIN", "OWNER", "SUPPORT"] as const) {
    test(`a ${workspace} session answering a Member sign-in is refused, revoked and never stored`, async ({ page }) => {
      await captureLogin(page, () => json(signedIn(workspace)));
      const revoked = await captureLogout(page);

      await page.goto("/login");
      await fillAndSubmit(page);

      await expect(refusal(page, /doesn.t have access to the Member workspace/)).toBeVisible({ timeout: 60_000 });
      await expect(page).toHaveURL(/\/login$/);
      expect(await storedTokens(page)).toEqual(NO_TOKENS);
      await expect.poll(() => revoked).toEqual([{ refreshToken: "stub-refresh-token" }]);
    });
  }

  test("a Zoiko staff answer to a Member sign-in is refused and never stored", async ({ page }) => {
    await captureLogin(page, () =>
      json({ state: "STAFF_CONSOLE", platformToken: "stub-platform-token", user: { id: "s1", email: "jordan@zoikosupport.test" } })
    );

    await page.goto("/login");
    await fillAndSubmit(page, "jordan@zoikosupport.test");

    await expect(refusal(page, /Zoiko staff accounts can.t sign in to the Member workspace/)).toBeVisible({ timeout: 60_000 });
    await expect(page).toHaveURL(/\/login$/);
    expect(await storedTokens(page)).toEqual(NO_TOKENS);
  });

  test.describe("someone in more than one workspace", () => {
    const selection = {
      state: "WORKSPACE_SELECTION",
      selectionToken: "stub-selection-token",
      workspaces: [
        { id: "t-acme", name: "Acme", planCode: "starter", role: "MEMBER", membershipId: "m1", membershipStatus: "ACTIVE", tenantStatus: "ACTIVE", selectable: true },
        { id: "t-globex", name: "Globex", planCode: "starter", role: "MEMBER", membershipId: "m2", membershipStatus: "ACTIVE", tenantStatus: "ACTIVE", selectable: true },
      ],
    };

    test("picks a workspace and lands in its webmail", async ({ page }) => {
      await stubMemberShell(page);
      const bodies = await captureLogin(page, () => json(selection));
      const picks: unknown[] = [];
      await page.route(`${API}/auth/select-workspace`, (route) => {
        picks.push(route.request().postDataJSON());
        return route.fulfill(json(signedIn("MEMBER")));
      });

      await page.goto("/login");
      await fillAndSubmit(page);
      await expect(page).toHaveURL(/\/select-workspace$/, { timeout: 60_000 });
      expect(bodies[0]).toMatchObject({ workspace: "MEMBER" });

      await page.getByRole("button", { name: /^Acme/ }).click();
      await expect(page).toHaveURL(/\/mail$/, { timeout: 60_000 });
      expect(picks).toEqual([{ selectionToken: "stub-selection-token", tenantId: "t-acme" }]);
    });

    test("a pick that comes back as a console is refused and sent back to /login with the reason", async ({ page }) => {
      await captureLogin(page, () => json(selection));
      const revoked = await captureLogout(page);
      await page.route(`${API}/auth/select-workspace`, (route) => {
        const answer = signedIn("ADMIN");
        // /auth/select-workspace returns the state verbatim, the session nested.
        return route.fulfill(json({ state: answer.state, session: answer.session }));
      });

      await page.goto("/login");
      await fillAndSubmit(page);
      await expect(page).toHaveURL(/\/select-workspace$/, { timeout: 60_000 });
      await page.getByRole("button", { name: /^Acme/ }).click();

      await expect(page).toHaveURL(/\/login$/, { timeout: 60_000 });
      await expect(page.getByRole("status").filter({ hasText: /doesn.t have access to the Member workspace/ })).toBeVisible();
      expect(await storedTokens(page)).toEqual(NO_TOKENS);
      await expect.poll(() => revoked).toEqual([{ refreshToken: "stub-refresh-token" }]);
    });
  });
});

test.describe("the console sign-in page (/login/admin)", () => {
  test("is the console sign-in, with registration and a link back to the Member sign-in", async ({ page }) => {
    await page.goto("/login/admin");
    await expect(page.getByRole("heading", { name: "Admin console" })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText("Sign in as a workspace owner, admin or Zoiko staff.")).toBeVisible();
    await expect(page).toHaveTitle("Admin Sign In | Zoiko Mail");
    await expect(page.getByRole("tab", { name: "Register" })).toBeVisible();
    await expect(page.getByRole("link", { name: MEMBER_LINK })).toHaveAttribute("href", "/login");
  });

  test("each sign-in page leads to the other", async ({ page }) => {
    await page.goto("/login");
    await page.getByRole("link", { name: CONSOLE_LINK }).click();
    await expect(page).toHaveURL(/\/login\/admin$/, { timeout: 60_000 });
    await expect(page.getByRole("heading", { name: "Admin console" })).toBeVisible();

    await page.getByRole("link", { name: MEMBER_LINK }).click();
    await expect(page).toHaveURL(/\/login$/, { timeout: 60_000 });
    await expect(page.getByRole("heading", { name: "Welcome back!" })).toBeVisible();
  });

  test("Register opens in place on the Member page, and Log in comes back, without navigating", async ({ page }) => {
    await page.goto("/login");
    await expect(page.getByRole("heading", { name: "Welcome back!" })).toBeVisible({ timeout: 60_000 });

    // The text button under the form and the tab do the same thing.
    await page.getByRole("button", { name: "Register", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Create your account" })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Register" })).toHaveAttribute("aria-selected", "true");
    await expect(page).toHaveURL(/\/login$/);
    for (const label of ["Full name", "Email address", "Password", "Confirm password"]) {
      await expect(page.getByLabel(label, { exact: true })).toBeVisible();
    }
    // Only the admin page creates workspaces, so only it asks for a name.
    await expect(page.getByLabel("Workspace name (optional)", { exact: true })).toHaveCount(0);

    await page.getByRole("button", { name: "Log in", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Welcome back!" })).toBeVisible();
    await page.getByRole("tab", { name: "Register" }).click();
    await expect(page.getByRole("heading", { name: "Create your account" })).toBeVisible();
    await expect(page).toHaveURL(/\/login$/);
  });

  test("?step=register opens the Register tab on either page", async ({ page }) => {
    for (const path of ["/login?step=register", "/login/admin?step=register"]) {
      await page.goto(path);
      await expect(page.getByRole("tab", { name: "Register" })).toHaveAttribute("aria-selected", "true", { timeout: 60_000 });
    }
    // The admin page is the one that creates a workspace.
    await expect(page.getByLabel("Workspace name (optional)", { exact: true })).toBeVisible();
  });

  test("asks for a console and opens the one the session is for", async ({ page }) => {
    await page.route(`${API}/**`, (route) => route.fulfill(json({ items: [], count: 0 })));
    const bodies = await captureLogin(page, () => json(signedIn("ADMIN")));
    await page.route(`${API}/auth/me`, (route) =>
      route.fulfill(
        json({
          id: "u1",
          email: "sam@acme.test",
          displayName: "Sam",
          tenant: { id: "t-acme", name: "Acme", planCode: "starter" },
          membership: { id: "m1", role: "ADMIN" },
          workspace: "ADMIN",
        })
      )
    );
    await page.route(`${API}/users/me/capabilities`, (route) =>
      route.fulfill(json({ capabilities: ADMIN_CAPABILITIES, decisions: [] }))
    );

    await page.goto("/login/admin");
    await fillAndSubmit(page);

    await expect(page).toHaveURL(/\/\/[^/]+\/admin$/, { timeout: 60_000 });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ email: "sam@acme.test", workspace: "CONSOLE" });
  });

  test("a console removed by an admin signs the session out with the reason", async ({ page }) => {
    await page.route(`${API}/**`, (route) => {
      if (route.request().url().includes("/auth/")) return route.fallback();
      return route.fulfill(json({ items: [], count: 0 }));
    });
    await captureLogin(page, () => json(signedIn("ADMIN")));
    await page.route(`${API}/auth/me`, (route) =>
      route.fulfill(
        deny(
          "WORKSPACE_ACCESS_NOT_ASSIGNED",
          "Your access to this workspace was removed by an administrator. Sign in again to continue in the Member workspace."
        )
      )
    );

    await page.goto("/login/admin");
    await fillAndSubmit(page);

    // Back on the sign-in the console belongs to, saying why.
    await expect(page).toHaveURL(/\/login\/admin$/, { timeout: 60_000 });
    await expect(page.getByText(/Your access to this workspace was removed by an administrator/)).toBeVisible();
  });
});

test.describe("the retired /login/member addresses", () => {
  test("/login/member redirects to the Member sign-in at /login", async ({ page }) => {
    await page.goto("/login/member");
    await expect(page).toHaveURL(/\/login$/, { timeout: 60_000 });
    await expect(page.getByRole("heading", { name: "Welcome back!" })).toBeVisible();
  });

  test("a retired per-mailbox link lands on the plain Member sign-in, without the key", async ({ page }) => {
    let resolved = 0;
    await page.route(`${API}/auth/member-login/**`, (route) => {
      resolved += 1;
      return route.abort();
    });

    await page.goto(`/login/member/${LINK_KEY}`);
    await expect(page).toHaveURL(/\/login$/, { timeout: 60_000 });
    await expect(page.getByRole("heading", { name: "Welcome back!" })).toBeVisible();
    await expect(page.getByLabel("Email address")).toHaveValue("");
    expect(page.url()).not.toContain(LINK_KEY);
    expect(resolved).toBe(0);
  });
});

test.describe("admin Mailboxes page", () => {
  const mailboxes = [
    {
      id: "mb-sam",
      membershipId: "m-sam",
      address: "sam@acme.test",
      type: "USER",
      storageUsed: 0,
      storageLimit: 1_073_741_824,
      sendSuspendedAt: null,
      sendSuspensionReason: null,
      aiEnabled: true,
      workspaces: ["MEMBER"],
    },
  ];

  test("shows the one plain Member login link, with nothing to replace", async ({ page }) => {
    await signInAsAdmin(page, { capabilities: ["workspace.mailboxes.manage", "people.invite.member"] });
    await page.route(`${API}/mail/admin/mailboxes`, (route) => route.fulfill(json(mailboxes)));

    await page.goto("/admin/mailboxes");
    await page.getByRole("row", { name: /sam@acme\.test/ }).getByRole("button", { name: "Member login" }).click();
    const dialog = page.getByRole("dialog", { name: "Member login link" });
    await expect(dialog).toBeVisible();
    // /login is the Member sign-in; /login/member still redirects there, so a
    // link copied either way reaches it.
    await expect(dialog.getByLabel("Member login link")).toHaveValue(/^https?:\/\/[^/]+\/login(\/member)?$/);
    await expect(dialog.getByText("sam@acme.test")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Generate a new link" })).toHaveCount(0);
  });
});
