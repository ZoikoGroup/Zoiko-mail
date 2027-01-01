import { test, expect, type Locator, type Page, type Request, type Route } from "@playwright/test";
import { json } from "./admin-harness";

/**
 * The composer's recipient fields, suggestion list and upload failures, in
 * the browser, against a stubbed API — so the server can answer exactly what
 * each case needs: a match on a name it doesn't return, more people than fit,
 * an answer that arrives late, a full mailbox, an upload still on its way
 * when Send is pressed, a refusal of access rather than of the file. The real
 * server and database are covered by compose-zip-autocomplete-real.spec.ts
 * and Backend/tests/mail.*.test.ts.
 */

const ME = "management@temveris.com";
const COLLEAGUE = "info@temveris.com";
const now = new Date("2026-10-17T10:00:00Z").toISOString();

const SENT = {
  id: "item-1",
  messageId: "m1",
  folder: "SENT",
  isRead: true,
  isStarred: false,
  createdAt: now,
  updatedAt: now,
  labels: [],
  message: {
    id: "m1",
    subject: "Quarterly figures",
    textBody: "See below.",
    htmlBody: "<p>See below.</p>",
    status: "SENT",
    sentAt: now,
    scheduledAt: null,
    threadId: null,
    authorUserId: "u1",
    fromAddress: ME,
    fromName: null,
    createdAt: now,
    recipients: [{ id: "r1", email: COLLEAGUE, type: "TO", deliveryStatus: "DELIVERED" }],
    attachments: [],
    author: { id: "u1", email: "sam@temveris.com", displayName: "Sam" },
  },
};

const summary = () => {
  const { textBody: _t, htmlBody: _h, attachments: _a, ...rest } = SENT.message;
  void _t;
  void _h;
  void _a;
  return { ...SENT, message: { ...rest, snippet: "See below.", updatedAt: now, hasAttachments: false, attachmentCount: 0 } };
};

const draft = { ...SENT, id: "item-d1", messageId: "d1", folder: "DRAFTS", message: { ...SENT.message, id: "d1", status: "DRAFT" } };

type Suggestion = { email: string; name: string | null; lastContactedAt: string };
const person = (email: string, name: string | null = null): Suggestion => ({ email, name, lastContactedAt: now });

type GroupMember = { email: string; name: string | null; external: boolean; suppressed: boolean };
const member = (email: string, name: string | null = null, extra: Partial<GroupMember> = {}): GroupMember => ({
  email,
  name,
  external: true,
  suppressed: false,
  ...extra,
});

interface Stub {
  /** The caller's contact groups, and what the mailbox may still send. */
  groups?: Record<string, GroupMember[]>;
  allowance?: { externalToday: number; thisWindow: number };
  /** Files on the Sent message, and how its attachment routes answer. */
  attachments?: Array<Record<string, unknown>>;
  attachmentRoute?: (path: string, route: Route) => Promise<void>;
  /** Stop on the open message rather than opening a reply. */
  readOnly?: boolean;
  /** What GET /mail/recipient-suggestions answers for a query; `delayMs` holds the answer back. */
  suggest?: (q: string) => { items: Suggestion[]; delayMs?: number };
  /**
   * How POST /mail/drafts/d1/attachments answers, by the uploaded file's name.
   * `store` answers as the server does when it keeps the file: it is then on
   * the draft until a DELETE takes it off. Left out, every file is stored.
   */
  upload?: (fileName: string, route: Route, store: () => Promise<void>) => Promise<void>;
}

interface Call {
  method: string;
  path: string;
  search: string;
  /** An upload's file name, and whether the stub has answered it yet. */
  file?: string;
  answered?: boolean;
}

interface Calls {
  all: Call[];
  /** The files on draft d1 each time it was sent, as the stubbed server held them. */
  sentWith: string[][];
}

interface StoredAttachment {
  id: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  createdAt: string;
}

const failure = (status: number, code: string, message: string, details?: Record<string, unknown>) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify({ success: false, error: { code, message, ...(details ? { details } : {}) } }),
});

/** The server refusing a file for what it is: a program renamed to look like a document. */
const renamedProgram = (fileName: string) =>
  failure(422, "ATTACHMENT_BLOCKED", `${fileName} is a program renamed to look like a document.`, {
    fileName,
    check: "EXECUTABLE_CONTENT",
  });

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function openReply(page: Page, stub: Stub): Promise<Calls> {
  const calls: Calls = { all: [], sentWith: [] };
  // What the stubbed server holds on draft d1: the files it stored, less the
  // ones deleted. GET /mail/d1 reads it back, as the composer does after a
  // failed Send, and each send records it.
  const onDraft: StoredAttachment[] = [];
  await page.route(
    (url) => url.pathname.startsWith("/api/v1/"),
    async (route) => {
      const request: Request = route.request();
      const url = new URL(request.url());
      const path = url.pathname.replace("/api/v1", "");
      const method = request.method();
      const call: Call = { method, path, search: url.search };
      calls.all.push(call);

      const session = {
        accessToken: "stub-access-token",
        refreshToken: "stub-refresh-token",
        expiresIn: "12h",
        user: { id: "u1", email: "sam@temveris.com", displayName: "Sam" },
        tenant: { id: "t1", name: "Temveris", planCode: "starter" },
        membership: { id: "m1", role: "MEMBER" },
        workspace: "MEMBER",
      };
      if (path === "/auth/login") return route.fulfill(json({ state: "SIGNED_IN", session, ...session }));
      if (path === "/auth/me")
        return route.fulfill(json({ ...session.user, tenant: session.tenant, membership: session.membership, workspace: "MEMBER" }));
      if (path === "/mail/send-as")
        return route.fulfill(json({ mailboxes: [{ id: "mb1", address: ME, type: "USER", shared: false, sendSuspended: false }] }));
      if (path === "/mail/signature") return route.fulfill(json({ signature: null }));
      if (path === "/mail/mailbox") return route.fulfill(json({ id: "mb1", address: ME }));
      if (path === "/mail/recipient-suggestions") {
        const answer = stub.suggest?.(url.searchParams.get("q") ?? "") ?? { items: [] };
        if (answer.delayMs) await new Promise((resolve) => setTimeout(resolve, answer.delayMs));
        return route.fulfill(json(answer.items)).catch(() => undefined);
      }
      if (path === "/contacts/summary" && stub.groups)
        return route.fulfill(json({ groups: Object.entries(stub.groups).map(([name, m]) => ({ name, count: m.length })) }));
      if (path === "/contacts/groups/members" && stub.groups) {
        const name = url.searchParams.get("name") ?? "";
        const members = stub.groups[name] ?? [];
        return route.fulfill(
          json({ name, total: members.length, members, allowance: stub.allowance ?? { externalToday: 100, thisWindow: 100 } })
        );
      }
      if (path === "/mail" && method === "GET")
        return route.fulfill(json({ items: [summary()], pagination: { folder: "SENT", starredOnly: false, page: 1, limit: 25, total: 1, totalPages: 1 } }));
      if (path === "/mail/m1" && method === "GET")
        return route.fulfill(json({ ...SENT, message: { ...SENT.message, attachments: stub.attachments ?? [] } }));
      if (path.startsWith("/mail/m1/attachments/") && stub.attachmentRoute) return stub.attachmentRoute(path, route);
      if (path === "/mail/d1" && method === "GET")
        return route.fulfill(json({ ...draft, message: { ...draft.message, attachments: onDraft } }));
      if (path === "/mail/m1/reply" && method === "POST") return route.fulfill(json(draft));
      if (path === "/mail/drafts/d1" && method === "PATCH") return route.fulfill(json(draft));
      if (path === "/mail/drafts/d1/attachments" && method === "POST") {
        const name = /filename="([^"]+)"/.exec(request.postDataBuffer()?.toString("latin1") ?? "")?.[1] ?? "";
        call.file = name;
        const store = async () => {
          const attachment = { id: `up-${name}`, fileName: name, contentType: "text/plain", sizeBytes: 5, createdAt: now };
          onDraft.push(attachment);
          await route.fulfill(json(attachment));
        };
        await (stub.upload ? stub.upload(name, route, store) : store());
        call.answered = true;
        return;
      }
      if (path.startsWith("/mail/drafts/d1/attachments/") && method === "DELETE") {
        const id = decodeURIComponent(path.slice("/mail/drafts/d1/attachments/".length));
        const at = onDraft.findIndex((attachment) => attachment.id === id);
        if (at >= 0) onDraft.splice(at, 1);
        return route.fulfill(json({ deleted: true }));
      }
      if (path === "/mail/drafts/d1/send") {
        calls.sentWith.push(onDraft.map((attachment) => attachment.fileName));
        return route.fulfill(json({ ...draft, status: "SENT" }));
      }
      return route.fulfill(json({ items: [], count: 0, counts: {}, labels: [] }));
    }
  );

  await page.goto("/login");
  await page.getByLabel("Email address").fill(ME);
  await page.getByLabel("Password", { exact: true }).fill("Password123!");
  await page.getByRole("button", { name: "Log In", exact: true }).click();
  await expect(page).toHaveURL(/\/mail$/, { timeout: 60_000 });
  await page.getByText("Quarterly figures").first().click();
  if (stub.readOnly) return calls;
  await page.getByTitle("Reply", { exact: true }).click({ timeout: 60_000 });
  await expect(page.getByRole("dialog", { name: "Reply" })).toBeVisible();
  return calls;
}

/** Waits for the server's answer to exactly this query. */
function answered(page: Page, q: string) {
  return page.waitForResponse(
    (r) => r.url().includes("/mail/recipient-suggestions") && new URL(r.url()).searchParams.get("q") === q,
    { timeout: 30_000 }
  );
}

/** Pastes `text` into the field: a paste event carrying it in clipboardData, where the field reads it. */
function paste(input: Locator, text: string) {
  return input.evaluate((element, pasted) => {
    const data = new DataTransfer();
    data.setData("text/plain", pasted);
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
}

/** How many times draft d1 was sent. */
const sendCount = (calls: Calls) => calls.all.filter((c) => c.method === "POST" && c.path === "/mail/drafts/d1/send").length;

/** The upload of this file, once the composer has started it. */
const uploadOf = (calls: Calls, fileName: string) => calls.all.find((c) => c.file === fileName);

// ── Suggestions ────────────────────────────────────────────────────────────

test("a person the server matched by a name it doesn't show is still offered", async ({ page }) => {
  // The server found Priya by her surname in the directory; it returns the
  // shorter name she sent mail under. Neither contains what was typed.
  await openReply(page, { suggest: (q) => ({ items: "sharma".startsWith(q) ? [person("p.s@client.example", "Priya S")] : [] }) });
  const dialog = page.getByRole("dialog", { name: "Reply" });
  const cc = dialog.getByTestId("compose-cc").locator("input");
  await cc.click();
  const response = answered(page, "sharma");
  await cc.pressSequentially("sharma", { delay: 30 });
  await response;
  const option = dialog.getByRole("listbox", { name: "Cc suggestions" }).getByRole("option");
  await expect(option).toHaveCount(1);
  await expect(option).toHaveAttribute("data-email", "p.s@client.example");
  await cc.press("Enter");
  await expect(dialog.getByTestId("compose-cc").getByTestId("recipient-chip")).toHaveText(["p.s@client.example"]);
});

test("people already on the message don't use up the eight places", async ({ page }) => {
  const team = Array.from({ length: 12 }, (_, i) => person(`team${String(i + 1).padStart(2, "0")}@x.example`));
  const calls = await openReply(page, { suggest: (q) => ({ items: team.filter((p) => p.email.startsWith(q)) }) });
  const dialog = page.getByRole("dialog", { name: "Reply" });

  // The two best matches go on Cc first.
  const cc = dialog.getByTestId("compose-cc").locator("input");
  for (const address of ["team01@x.example", "team02@x.example"]) {
    await cc.fill(address);
    await cc.press("Enter");
  }
  await expect(dialog.getByTestId("compose-cc").getByTestId("recipient-chip")).toHaveText(["team01@x.example", "team02@x.example"]);

  const to = dialog.getByTestId("compose-to").locator("input");
  await to.click();
  const response = answered(page, "team");
  await to.pressSequentially("team", { delay: 30 });
  await response;
  const options = dialog.getByRole("listbox", { name: "To suggestions" }).getByRole("option");
  // Eight still shown, starting after the two already on the message.
  await expect(options).toHaveCount(8);
  await expect(options.first()).toHaveAttribute("data-email", "team03@x.example");
  await expect(options.last()).toHaveAttribute("data-email", "team10@x.example");
  const asked = calls.all.filter((c) => c.path === "/mail/recipient-suggestions").pop()!;
  expect(new URLSearchParams(asked.search).get("limit")).toBe("20");
});

test("the highlight stays on the person moved to when a late answer reorders the list", async ({ page }) => {
  const one = person("al.one@x.example");
  const two = person("al.two@x.example");
  const three = person("al.three@x.example");
  await openReply(page, {
    suggest: (q) =>
      q === "a" ? { items: [one, two, three] } : q === "al" ? { items: [three, one, two], delayMs: 2_000 } : { items: [] },
  });
  const dialog = page.getByRole("dialog", { name: "Reply" });
  const cc = dialog.getByTestId("compose-cc").locator("input");
  await cc.click();
  const first = answered(page, "a");
  await cc.pressSequentially("a");
  await first;
  const options = dialog.getByRole("listbox", { name: "Cc suggestions" }).getByRole("option");
  await expect(options).toHaveCount(3);

  // "al" is asked for; while it is on its way the list for "a" stays, and
  // the person moves down to the second person in it.
  const late = answered(page, "al");
  await cc.pressSequentially("l");
  await page.waitForTimeout(400);
  await cc.press("ArrowDown");
  await expect(dialog.locator('[role="option"][aria-selected="true"]')).toHaveAttribute("data-email", two.email);

  // The answer arrives in another order; the highlight follows the person.
  await late;
  await expect(options.first()).toHaveAttribute("data-email", three.email);
  await expect(dialog.locator('[role="option"][aria-selected="true"]')).toHaveAttribute("data-email", two.email);
  await expect(options.nth(2)).toHaveAttribute("aria-selected", "true");
  await cc.press("Enter");
  await expect(dialog.getByTestId("compose-cc").getByTestId("recipient-chip")).toHaveText([two.email]);
});

test("a right-click on a suggestion, or Shift+Tab, adds no one; Shift+Tab moves back a field", async ({ page }) => {
  const noor = person("noor@client.example", "Noor Haddad");
  await openReply(page, { suggest: (q) => ({ items: "noor".startsWith(q) ? [noor] : [] }) });
  const dialog = page.getByRole("dialog", { name: "Reply" });
  const field = dialog.getByTestId("compose-cc");
  const cc = field.locator("input");
  const chips = field.getByTestId("recipient-chip");
  await cc.click();
  const response = answered(page, "noor");
  await cc.pressSequentially("noor", { delay: 30 });
  await response;
  const list = dialog.getByRole("listbox", { name: "Cc suggestions" });
  const option = list.getByRole("option");
  await expect(option).toHaveAttribute("data-email", noor.email);
  await expect(option).toHaveAttribute("aria-selected", "true");

  // A right-click, say to copy the address, leaves the field and the list as
  // they were.
  await option.click({ button: "right" });
  await expect(cc).toBeFocused();
  await expect(cc).toHaveValue("noor");
  await expect(option).toBeVisible();
  await expect(chips).toHaveCount(0);

  // Shift+Tab with Noor highlighted only moves back, to To. What was typed
  // stays, and is pointed out now that the field has been left.
  await cc.press("Shift+Tab");
  await expect(dialog.getByTestId("compose-to").locator("input")).toBeFocused();
  await expect(cc).not.toBeFocused();
  await expect(list).toHaveCount(0);
  await expect(chips).toHaveCount(0);
  await expect(cc).toHaveValue("noor");
  await expect(field.getByTestId("recipient-invalid")).toHaveText('"noor" isn\'t a complete email address.');
});

test("the Enter that confirms an IME composition adds no one; the next Enter adds the person", async ({ page }) => {
  const mai = person("mai.tanaka@client.example", "Mai Tanaka");
  await openReply(page, { suggest: (q) => ({ items: "tanaka".startsWith(q) ? [mai] : [] }) });
  const dialog = page.getByRole("dialog", { name: "Reply" });
  const field = dialog.getByTestId("compose-cc");
  const cc = field.locator("input");
  const chips = field.getByTestId("recipient-chip");
  await cc.click();
  const response = answered(page, "tan");
  await cc.pressSequentially("tan", { delay: 30 });
  await response;
  const option = dialog.getByRole("listbox", { name: "Cc suggestions" }).getByRole("option");
  await expect(option).toHaveAttribute("data-email", mai.email);
  await expect(option).toHaveAttribute("aria-selected", "true");

  // Safari ends a composition before the keydown of the Enter that confirms
  // it, so that keydown gives itself away only by keyCode 229.
  await cc.evaluate((element) => {
    const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    Object.defineProperty(event, "keyCode", { get: () => 229 });
    element.dispatchEvent(event);
  });
  await expect(chips).toHaveCount(0);
  await expect(cc).toHaveValue("tan");
  await expect(option).toHaveAttribute("aria-selected", "true");

  await cc.press("Enter");
  await expect(chips).toHaveText([mai.email]);
  await expect(cc).toHaveValue("");
});

// ── What is typed ──────────────────────────────────────────────────────────

test("a name with a space in it stays as typed and is searched for whole", async ({ page }) => {
  const sam = person("sam.stone@client.example", "Sam Stone");
  const calls = await openReply(page, { suggest: (q) => ({ items: "sam stone".startsWith(q) ? [sam] : [] }) });
  const dialog = page.getByRole("dialog", { name: "Reply" });
  const field = dialog.getByTestId("compose-cc");
  const cc = field.locator("input");
  await cc.click();
  const response = answered(page, "sam stone");
  await cc.pressSequentially("Sam Stone", { delay: 30 });
  await response;

  // The space after "Sam" ended nothing: no chip, nothing dropped, and
  // nothing pointed out while the person is still typing.
  await expect(cc).toHaveValue("Sam Stone");
  await expect(field.getByTestId("recipient-chip")).toHaveCount(0);
  await expect(cc).not.toHaveAttribute("aria-invalid", "true");
  const asked = calls.all
    .filter((c) => c.path === "/mail/recipient-suggestions")
    .map((c) => new URLSearchParams(c.search).get("q"));
  expect(asked).toContain("sam stone");

  // Found by the whole name, and taken with Enter.
  const option = dialog.getByRole("listbox", { name: "Cc suggestions" }).getByRole("option");
  await expect(option).toHaveAttribute("data-email", sam.email);
  await cc.press("Enter");
  await expect(field.getByTestId("recipient-chip")).toHaveText([sam.email]);
  await expect(cc).toHaveValue("");
});

test("a pasted list of names and addresses gives exactly its addresses", async ({ page }) => {
  await openReply(page, {});
  const dialog = page.getByRole("dialog", { name: "Reply" });
  const field = dialog.getByTestId("compose-cc");
  const cc = field.locator("input");
  await cc.click();
  // The comma inside the quoted name doesn't split it, and the names aren't
  // left behind in the field.
  await paste(cc, 'John Smith <john@x.com>, "Doe, Jane" <jane@y.com>');
  await expect(field.getByTestId("recipient-chip")).toHaveText(["john@x.com", "jane@y.com"]);
  await expect(cc).toHaveValue("");
  await expect(field.getByTestId("recipient-invalid")).toHaveCount(0);
});

test("text that isn't an address is pointed out once the field is left, and Send stops for it", async ({ page }) => {
  const calls = await openReply(page, { suggest: () => ({ items: [] }) });
  const dialog = page.getByRole("dialog", { name: "Reply" });
  const field = dialog.getByTestId("compose-cc");
  const cc = field.locator("input");
  const send = dialog.getByRole("button", { name: "Send", exact: true });
  await cc.click();
  const response = answered(page, "jo");
  await cc.pressSequentially("jo", { delay: 30 });
  await response;

  // Leaving the field keeps the text, rather than dropping it unseen, and
  // points it out.
  await dialog.getByLabel("Subject").click();
  await expect(cc).toHaveValue("jo");
  await expect(field.getByTestId("recipient-chip")).toHaveCount(0);
  await expect(cc).toHaveAttribute("aria-invalid", "true");
  await expect(field.getByTestId("recipient-invalid")).toHaveText('"jo" isn\'t a complete email address.');

  // Send stops before anything is saved, rather than go out without whoever
  // "jo" was meant to be. The notice is put up as Send stops, so by now
  // nothing more is on its way.
  await send.click();
  await expect(
    dialog.getByText('"jo" in Cc isn\'t a complete email address. Finish it or clear it.', { exact: true })
  ).toBeVisible();
  await expect(cc).toHaveValue("jo");
  expect(sendCount(calls)).toBe(0);
  expect(calls.all.some((c) => c.path === "/mail/m1/reply")).toBe(false);

  // Cleared, it goes.
  await cc.fill("");
  await expect(field.getByTestId("recipient-invalid")).toHaveCount(0);
  await send.click();
  await expect(dialog).toBeHidden({ timeout: 30_000 });
  expect(sendCount(calls)).toBe(1);
});

// ── Upload failures ────────────────────────────────────────────────────────

test("a full mailbox keeps the file on the message; a refused file is taken off; both are said", async ({ page }) => {
  const calls = await openReply(page, {
    upload: async (name, route) => {
      if (name === "evil.txt") return route.fulfill(renamedProgram(name));
      return route.fulfill(failure(413, "VALIDATION_ERROR", "Mailbox storage quota exceeded", { reason: "MAILBOX_STORAGE_FULL" }));
    },
  });
  const dialog = page.getByRole("dialog", { name: "Reply" });
  const uploads = () => calls.all.filter((c) => c.method === "POST" && c.path === "/mail/drafts/d1/attachments").length;
  const patches = () => calls.all.filter((c) => c.method === "PATCH" && c.path === "/mail/drafts/d1").length;

  await dialog.getByTestId("compose-file-input").setInputFiles([
    { name: "evil.txt", mimeType: "text/plain", buffer: Buffer.from("MZ not really text") },
    { name: "big.txt", mimeType: "text/plain", buffer: Buffer.from("large figures") },
  ]);
  const attachments = dialog.getByTestId("compose-attachments");
  // The file waiting for room says so on its own tile, not only in the notice.
  const held = attachments.getByTestId("compose-attachment").filter({ hasText: "big.txt" });
  await expect(attachments).toContainText("big.txt");

  // Autosave uploads both: one refused, one with no room for it.
  await expect.poll(uploads, { timeout: 20_000 }).toBe(2);
  await expect(dialog.getByText(/Couldn't attach evil\.txt: evil\.txt is a program/)).toBeVisible();
  await expect(dialog.getByText(/It has been removed from this message\./)).toBeVisible();
  await expect(dialog.getByText(/Your mailbox is full, so big\.txt couldn't be attached\. It stays on this message/)).toBeVisible();
  await expect(attachments).not.toContainText("evil.txt");
  await expect(attachments).toContainText("big.txt");
  await expect(held.getByTestId("attachment-note")).toHaveText("No room in mailbox");

  // A later autosave doesn't send the same file up again…
  const before = patches();
  await dialog.getByLabel("Subject").fill("Re: Quarterly figures (with the file)");
  await expect.poll(patches, { timeout: 20_000 }).toBeGreaterThan(before);
  expect(uploads()).toBe(2);

  // …but Send does, and stops rather than going out without it.
  await dialog.getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(uploads, { timeout: 20_000 }).toBe(3);
  await expect(dialog.getByText(/Your mailbox is full, so big\.txt couldn't be attached/)).toBeVisible();
  await expect(dialog).toBeVisible();
  await expect(attachments).toContainText("big.txt");
  await expect(held.getByTestId("attachment-note")).toHaveText("No room in mailbox");
  expect(calls.all.some((c) => c.path === "/mail/drafts/d1/send")).toBe(false);
});

test("a refusal during an autosave stops a Send pressed while it still uploads, once; the next Send goes", async ({ page }) => {
  const calls = await openReply(page, {
    upload: async (name, route, store) => {
      if (name === "evil.txt") return route.fulfill(renamedProgram(name));
      // Long enough to still be on its way when Send is pressed.
      await pause(3_000);
      return store().catch(() => undefined);
    },
  });
  const dialog = page.getByRole("dialog", { name: "Reply" });
  const attachments = dialog.getByTestId("compose-attachments");
  const send = dialog.getByRole("button", { name: "Send", exact: true });

  await dialog.getByTestId("compose-file-input").setInputFiles([
    { name: "evil.txt", mimeType: "text/plain", buffer: Buffer.from("MZ not really text") },
    { name: "slow.txt", mimeType: "text/plain", buffer: Buffer.from("figures") },
  ]);

  // The autosave (AUTOSAVE_DEBOUNCE_MS after the pick) has had evil.txt
  // refused and is uploading slow.txt.
  await expect
    .poll(() => Boolean(uploadOf(calls, "evil.txt")?.answered && uploadOf(calls, "slow.txt")), {
      timeout: 20_000,
      intervals: [100],
    })
    .toBe(true);

  // Send waits for that upload, then stops to say what was refused, rather
  // than go out with one file fewer than the person picked. It is busy until
  // then, so once Send can be pressed again it has done all it will do.
  await send.click();
  await expect(send).toBeEnabled({ timeout: 20_000 });
  expect(sendCount(calls)).toBe(0);
  await expect(dialog.getByText(/Couldn't attach evil\.txt: .*It has been removed from this message\./)).toBeVisible();
  await expect(dialog).toBeVisible();
  await expect(attachments).toContainText("slow.txt");
  await expect(attachments).not.toContainText("evil.txt");

  // Said once: the next Send goes, with slow.txt, which isn't uploaded again.
  await send.click();
  await expect(dialog).toBeHidden({ timeout: 30_000 });
  expect(sendCount(calls)).toBe(1);
  expect(calls.sentWith).toEqual([["slow.txt"]]);
  expect(calls.all.filter((c) => c.file === "slow.txt")).toHaveLength(1);
});

test("a file taken off while another is uploading is never sent", async ({ page }) => {
  const calls = await openReply(page, {
    upload: async (name, _route, store) => {
      // extra.txt waits its turn behind this one.
      if (name === "slow.txt") await pause(3_000);
      return store().catch(() => undefined);
    },
  });
  const dialog = page.getByRole("dialog", { name: "Reply" });
  const attachments = dialog.getByTestId("compose-attachments");

  await dialog.getByTestId("compose-file-input").setInputFiles([
    { name: "slow.txt", mimeType: "text/plain", buffer: Buffer.from("figures") },
    { name: "extra.txt", mimeType: "text/plain", buffer: Buffer.from("not this one") },
  ]);

  // The autosave is uploading slow.txt, with extra.txt next; extra.txt is
  // taken off meanwhile.
  await expect.poll(() => Boolean(uploadOf(calls, "slow.txt")), { timeout: 20_000, intervals: [100] }).toBe(true);
  await attachments.getByRole("button", { name: "Remove extra.txt" }).click();
  await expect(attachments).not.toContainText("extra.txt");

  // slow.txt lands, and the upload is over.
  await expect.poll(() => uploadOf(calls, "slow.txt")?.answered ?? false, { timeout: 20_000 }).toBe(true);
  await expect(attachments).not.toContainText(/uploading/, { timeout: 20_000 });
  await expect(attachments).toContainText("slow.txt");

  await dialog.getByRole("button", { name: "Send", exact: true }).click();
  await expect(dialog).toBeHidden({ timeout: 30_000 });
  expect(sendCount(calls)).toBe(1);
  // extra.txt never went up, or was taken off the draft again: either way,
  // it wasn't on the message that was sent.
  const extraUploaded = calls.all.some((c) => c.file === "extra.txt");
  const extraDeleted = calls.all.some((c) => c.method === "DELETE" && c.path === "/mail/drafts/d1/attachments/up-extra.txt");
  expect(!extraUploaded || extraDeleted, "extra.txt was uploaded and never taken off the draft").toBe(true);
  expect(calls.sentWith).toEqual([["slow.txt"]]);
});

// ── Blocked on opening ─────────────────────────────────────────────────────

test("an archive the server blocks when it is first opened is shown blocked, with no download", async ({ page }) => {
  // Stored before archives were checked, so it is listed as an ordinary file
  // until the server opens it and refuses it.
  const calls = await openReply(page, {
    readOnly: true,
    attachments: [{ id: "a-old", fileName: "old-bundle.zip", contentType: "application/zip", sizeBytes: 4096, createdAt: now, scanStatus: "PENDING", threatCategory: null }],
    attachmentRoute: async (_path, route) =>
      route.fulfill(
        failure(403, "ATTACHMENT_BLOCKED", "Attachment is blocked by security controls", { check: "DANGEROUS_ENTRY" })
      ),
  });
  const card = page.getByTestId("attachment-card").filter({ hasText: "old-bundle.zip" });
  await expect(card).toBeVisible({ timeout: 60_000 });

  // The tile asks for the archive's listing; the answer is the server's
  // verdict on the file itself.
  await expect(card.getByTestId("attachment-blocked")).toBeVisible({ timeout: 20_000 });
  await expect(card).toHaveAttribute("data-blocked", "true");
  await expect(card.getByText("Blocked", { exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: "Download old-bundle.zip" })).toHaveCount(0);

  await card.getByRole("button", { name: "Open preview of old-bundle.zip" }).click();
  const viewer = page.getByTestId("file-preview");
  await expect(viewer.getByText("This attachment was blocked for your safety")).toBeVisible();
  await expect(viewer.getByText("The archive holds a file type that can run code on your computer.")).toBeVisible();
  await expect(viewer.getByRole("button", { name: /^Download/ })).toHaveCount(0);
  expect(calls.all.some((c) => c.path === "/mail/m1/attachments/a-old/preview")).toBe(true);
});

test("a refusal of access to an archive is an ordinary error, not a blocked file", async ({ page }) => {
  // FORBIDDEN says who may open the file (a quarantined message, a shared
  // inbox one can no longer read), not what the file is: once access
  // returns, the file opens again.
  const calls = await openReply(page, {
    readOnly: true,
    attachments: [{ id: "a-shared", fileName: "shared-bundle.zip", contentType: "application/zip", sizeBytes: 4096, createdAt: now, scanStatus: "CLEAN", threatCategory: null }],
    attachmentRoute: async (_path, route) =>
      route.fulfill(failure(403, "FORBIDDEN", "This mailbox is assigned to you without read permission")),
  });
  const card = page.getByTestId("attachment-card").filter({ hasText: "shared-bundle.zip" });
  await expect(card).toBeVisible({ timeout: 60_000 });

  // The tile asks for the archive's listing and is refused: no picture, but
  // nothing blocked, and the download is still offered.
  await expect(card.getByText("Preview unavailable")).toBeVisible({ timeout: 20_000 });
  await expect(card.getByTestId("attachment-blocked")).toHaveCount(0);
  await expect(card).not.toHaveAttribute("data-blocked", "true");
  await expect(card.getByText("Blocked", { exact: true })).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Download shared-bundle.zip" })).toBeVisible();

  // The viewer says what the server said, and offers Retry and Download.
  await card.getByRole("button", { name: "Open preview of shared-bundle.zip" }).click();
  const viewer = page.getByTestId("file-preview");
  const error = viewer.getByTestId("preview-error");
  await expect(error).toContainText("This mailbox is assigned to you without read permission", { timeout: 20_000 });
  await expect(error.getByRole("button", { name: "Retry" })).toBeVisible();
  await expect(error.getByRole("button", { name: "Download", exact: true })).toBeVisible();
  await expect(viewer.getByRole("button", { name: "Download shared-bundle.zip" })).toBeVisible();
  await expect(viewer.getByTestId("attachment-blocked")).toHaveCount(0);
  await expect(viewer.getByText("This attachment was blocked for your safety")).toHaveCount(0);

  // The viewer's own refusal left no mark on the tile either.
  await expect(card).not.toHaveAttribute("data-blocked", "true");
  await expect(card.getByRole("button", { name: "Download shared-bundle.zip" })).toHaveCount(1);
  expect(calls.all.some((c) => c.path === "/mail/m1/attachments/a-shared/preview")).toBe(true);
});

// ── Contact groups ─────────────────────────────────────────────────────────

test("picking a group shows who it adds, and adds only the ones left ticked", async ({ page }) => {
  await openReply(page, {
    suggest: (q) => ({ items: "clive@client.example".startsWith(q) ? [person("clive@client.example", "Clive")] : [] }),
    groups: {
      Clients: [
        member("asha@client.example", "Asha"),
        member("ben@client.example", "Ben"),
        member("carlos@client.example", "Carlos"),
        member("gone@client.example", "Gone", { suppressed: true }),
      ],
    },
  });
  const dialog = page.getByRole("dialog", { name: "Reply" });
  const cc = dialog.getByTestId("compose-cc").locator("input");
  await cc.fill("asha@client.example");
  await cc.press("Enter");

  const response = answered(page, "cli");
  await cc.pressSequentially("cli", { delay: 30 });
  await response;
  const list = dialog.getByRole("listbox", { name: "Cc suggestions" });
  // The group is listed first; Enter still means the best person.
  await expect(list.getByRole("option").first()).toContainText("Contact group · 4 contacts");
  await expect(list.locator('[aria-selected="true"]')).toHaveAttribute("data-email", "clive@client.example");
  await cc.press("ArrowUp");
  await expect(list.getByTestId("group-suggestion")).toHaveAttribute("aria-selected", "true");
  await cc.press("Enter");

  const preview = page.getByRole("dialog", { name: "Add “Clients”" });
  await expect(preview.getByTestId("group-counts")).toHaveText("2 to add · 1 already on this message");
  await expect(preview.getByLabel("Cc", { exact: true })).toBeChecked();
  await expect(preview.getByRole("checkbox", { name: /^Asha/ })).toBeDisabled();
  await expect(preview.getByRole("checkbox", { name: /^Gone/ })).toBeDisabled();
  await expect(preview.getByRole("checkbox", { name: /^Gone/ })).not.toBeChecked();
  await preview.getByRole("checkbox", { name: /^Ben/ }).uncheck();

  const saved = page.waitForRequest((q) => q.method() === "PATCH" && q.url().endsWith("/mail/drafts/d1"));
  await preview.getByRole("button", { name: "Add 1 person" }).click();
  await expect(preview).toHaveCount(0);
  await expect(cc).toHaveValue("");
  await expect(dialog.getByTestId("compose-cc").getByTestId("recipient-chip")).toHaveText(["asha@client.example", "carlos@client.example"]);
  // The draft holds the people, as ordinary Cc addresses.
  await dialog.getByRole("button", { name: "Save draft" }).click();
  expect((await saved).postDataJSON().recipients.cc).toEqual(["asha@client.example", "carlos@client.example"]);
});

test("a big group: Bcc is suggested, one's own address fills an empty To, and the chips fold", async ({ page }) => {
  const team = Array.from({ length: 20 }, (_, i) => member(`p${String(i + 1).padStart(2, "0")}@client.example`));
  await openReply(page, { groups: { Clients: team }, allowance: { externalToday: 10, thisWindow: 100 } });
  const dialog = page.getByRole("dialog", { name: "Reply" });
  const to = dialog.getByTestId("compose-to");
  await to.getByRole("button", { name: `Remove ${COLLEAGUE}` }).click();
  await to.locator("input").pressSequentially("clients", { delay: 30 });
  await dialog.getByTestId("group-suggestion").click();

  const preview = page.getByRole("dialog", { name: "Add “Clients”" });
  await expect(preview.getByText("Everyone will see each other's addresses.")).toBeVisible();
  await expect(preview.getByRole("alert")).toContainText("10 more people outside your workspace today, and this adds 20");
  await preview.getByLabel("Bcc", { exact: true }).check();
  await expect(preview.getByText("Everyone will see each other's addresses.")).toHaveCount(0);
  await preview.getByRole("button", { name: "Add 20 people" }).click();

  await expect(to.getByTestId("recipient-chip")).toHaveText([ME]);
  const bcc = dialog.getByTestId("compose-bcc");
  await expect(bcc.getByTestId("recipient-chip")).toHaveCount(10);
  await bcc.getByRole("button", { name: "+10 more" }).click();
  await expect(bcc.getByTestId("recipient-chip")).toHaveCount(20);
});
