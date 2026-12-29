import { test, expect, type Browser, type Locator, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import JSZip from "jszip";
import { fixtureScript, signIn as signInAs, useRealWorkspace } from "./real-harness";

/**
 * The composer's ZIP attachments and To/Cc/Bcc autocomplete, against the
 * real API and database: nothing is stubbed.
 *
 * The tests share one throwaway workspace and run in order: the first proves
 * a fresh account gets no suggestions, before any mail exists to suggest from.
 */

const getFixture = useRealWorkspace();
test.describe.configure({ mode: "serial", timeout: 240_000 });
const signIn = (browser: Browser, address: string) => signInAs(browser, address, getFixture().password);

async function buildZip(files: Record<string, string | Buffer>): Promise<Buffer> {
  const zip = new JSZip();
  // No separate folder entries, so the listing has exactly the files given.
  for (const [name, content] of Object.entries(files)) zip.file(name, content, { createFolders: false });
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

async function openComposer(page: Page) {
  await page.getByRole("button", { name: /^compose$/i }).first().click();
  const dialog = page.getByRole("dialog", { name: "New message" });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function addRecipient(dialog: Locator, address: string) {
  const to = dialog.getByTestId("compose-to").locator("input");
  await to.fill(address);
  await to.press("Enter");
  await expect(dialog.getByTestId("compose-to").getByTestId("recipient-chip")).toContainText([address]);
}

async function writeMessage(page: Page, dialog: Locator, subject: string) {
  await dialog.getByLabel("Subject").fill(subject);
  await dialog.locator(".ProseMirror").click();
  await page.keyboard.type("Hello from the e2e suite.");
}

async function sendAndClose(dialog: Locator) {
  await dialog.getByRole("button", { name: "Send", exact: true }).click();
  try {
    await expect(dialog).toBeHidden({ timeout: 60_000 });
  } catch {
    throw new Error(`The composer stayed open: ${(await dialog.innerText()).replace(/\s+/g, " ").slice(0, 400)}`);
  }
}

async function openReceived(page: Page, subject: string) {
  await expect(page.getByText(subject).first()).toBeVisible({ timeout: 30_000 });
  await page.getByText(subject).first().click();
  const pane = page.getByRole("article", { name: subject });
  await expect(pane.getByRole("heading", { name: subject })).toBeVisible({ timeout: 30_000 });
  return pane;
}

/** Types like a person, and waits for the server's answer for exactly what was typed. */
async function typeAndAwaitSuggestions(page: Page, input: Locator, text: string) {
  const answer = page.waitForResponse(
    (r) => r.url().includes("/mail/recipient-suggestions") && new URL(r.url()).searchParams.get("q") === text.toLowerCase(),
    { timeout: 30_000 }
  );
  await input.pressSequentially(text, { delay: 40 });
  const response = await answer;
  expect(response.status()).toBe(200);
  return ((await response.json()).data as Array<{ email: string; name: string | null }>);
}

// ── Autocomplete ───────────────────────────────────────────────────────────

test("a fresh account gets no suggestions, even for a colleague in the directory", async ({ browser }) => {
  const sender = await signIn(browser, getFixture().sender.address);
  const dialog = await openComposer(sender.page);
  const to = dialog.getByTestId("compose-to").locator("input");
  await to.click();
  expect(await typeAndAwaitSuggestions(sender.page, to, "rec")).toEqual([]);
  await sender.page.waitForTimeout(400);
  await expect(dialog.getByRole("listbox")).toHaveCount(0);
  await expect(to).toHaveAttribute("aria-expanded", "false");
  await sender.context.close();
});

test("after writing to someone, part of their address suggests them, picked from the keyboard", async ({ browser }) => {
  const { sender: s, recipient: r } = getFixture();
  const sender = await signIn(browser, s.address);
  const first = await openComposer(sender.page);
  await addRecipient(first, r.address);
  await writeMessage(sender.page, first, `Hello ${Date.now()}`);
  await sendAndClose(first);

  const dialog = await openComposer(sender.page);
  const to = dialog.getByTestId("compose-to").locator("input");
  await to.click();
  const found = await typeAndAwaitSuggestions(sender.page, to, "recip");
  expect(found).toEqual([expect.objectContaining({ email: r.address, name: "E2E recipient" })]);

  const list = dialog.getByRole("listbox", { name: "To suggestions" });
  await expect(list).toBeVisible();
  const option = list.getByRole("option");
  await expect(option).toHaveCount(1);
  await expect(option).toContainText("E2E recipient");
  await expect(option).toContainText(r.address);
  await expect(option).toHaveAttribute("aria-selected", "true");
  // What was typed is picked out in the suggestion.
  await expect(option.locator("mark").last()).toHaveText("recip");
  await expect(to).toHaveAttribute("aria-expanded", "true");
  await expect(to).toHaveAttribute("aria-activedescendant", /option-0$/);

  // Escape closes the list and nothing else; ↓ brings it back; Enter adds it.
  await to.press("Escape");
  await expect(list).toBeHidden();
  await expect(dialog).toBeVisible();
  await to.press("ArrowDown");
  await expect(list).toBeVisible();
  await to.press("Enter");
  await expect(dialog.getByTestId("compose-to").getByTestId("recipient-chip")).toHaveText([r.address]);
  await expect(to).toHaveValue("");
  await expect(list).toBeHidden();

  // Already on the message, so the other fields don't offer it again.
  // (The same query was just answered, so it comes from the cache, not the network.)
  const cc = dialog.getByTestId("compose-cc").locator("input");
  await cc.click();
  await cc.pressSequentially("recip", { delay: 40 });
  await sender.page.waitForTimeout(800);
  await expect(dialog.getByRole("listbox", { name: "Cc suggestions" })).toHaveCount(0);

  // Backspace takes the address back off; Tab also picks the suggestion.
  await cc.fill("");
  await to.click();
  await to.press("Backspace");
  await expect(dialog.getByTestId("compose-to").getByTestId("recipient-chip")).toHaveCount(0);
  await typeAndAwaitSuggestions(sender.page, to, "e2e");
  await expect(list.getByRole("option")).toHaveCount(1);
  await to.press("Tab");
  await expect(dialog.getByTestId("compose-to").getByTestId("recipient-chip")).toHaveText([r.address]);

  // A complete address that isn't a suggestion is added exactly as typed.
  await cc.click();
  await cc.fill("someone.new@outside.example");
  await cc.press("Enter");
  await expect(dialog.getByTestId("compose-cc").getByTestId("recipient-chip")).toHaveText(["someone.new@outside.example"]);
  await sender.context.close();
});

test("the person written to is offered the sender, picked with the mouse", async ({ browser }) => {
  const { sender: s, recipient: r } = getFixture();
  const recipient = await signIn(browser, r.address);
  const dialog = await openComposer(recipient.page);
  const to = dialog.getByTestId("compose-to").locator("input");
  await to.click();
  // Their own address is never offered back to them.
  expect(await typeAndAwaitSuggestions(recipient.page, to, "recipient")).toEqual([]);
  await to.fill("");
  expect(await typeAndAwaitSuggestions(recipient.page, to, "send")).toEqual([expect.objectContaining({ email: s.address })]);
  await dialog.getByRole("option", { name: new RegExp(s.address.replace(/[.]/g, "\\.")) }).click();
  await expect(dialog.getByTestId("compose-to").getByTestId("recipient-chip")).toHaveText([s.address]);
  await expect(to).toBeFocused();
  await recipient.context.close();
});

// ── ZIP attachments ────────────────────────────────────────────────────────

test("a ZIP previews in the composer, travels, is listed for the reader and downloads byte for byte", async ({ browser }) => {
  const { recipient: r, sender: s } = getFixture();
  const archive = await buildZip({
    "plans/budget.csv": "item,amount\nDesign,1200\nBuild,3400\n",
    "plans/notes.txt": "Ship it on Friday.",
    "plans/Résumé.txt": "Accents survive.",
  });
  const sender = await signIn(browser, s.address);
  const dialog = await openComposer(sender.page);
  await addRecipient(dialog, r.address);
  const subject = `Archive ${Date.now()}`;
  await writeMessage(sender.page, dialog, subject);
  await dialog.getByTestId("compose-file-input").setInputFiles([{ name: "Plans Q4.zip", mimeType: "application/zip", buffer: archive }]);
  await expect(dialog.getByTestId("compose-attachments")).toContainText("Plans Q4.zip");

  // Listed before it is sent — the server reads the archive's directory.
  await dialog.getByRole("button", { name: "Preview Plans Q4.zip", exact: true }).click();
  const composerViewer = sender.page.getByRole("dialog", { name: "Preview of Plans Q4.zip" });
  const composerListing = composerViewer.getByTestId("archive-listing");
  await expect(composerListing).toContainText("3 files", { timeout: 30_000 });
  await expect(composerListing).toContainText("budget.csv");
  await expect(composerListing).toContainText("Résumé.txt");
  await sender.page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await sendAndClose(dialog);

  const recipient = await signIn(browser, r.address);
  const pane = await openReceived(recipient.page, subject);
  const card = pane.getByTestId("attachment-card").filter({ hasText: "Plans Q4.zip" });
  await expect(card.getByTestId("file-type-badge")).toHaveText("ZIP");
  await expect(card.getByTestId("archive-thumbnail")).toContainText("3 files", { timeout: 30_000 });

  await card.getByRole("button", { name: "Preview Plans Q4.zip" }).click();
  const viewer = recipient.page.getByRole("dialog", { name: "Preview of Plans Q4.zip" });
  const listing = viewer.getByTestId("archive-listing");
  await expect(listing.getByTestId("archive-entry")).toHaveCount(3, { timeout: 30_000 });
  await expect(listing).toContainText("notes.txt");
  await expect(listing).toContainText("Nothing has been unpacked");
  await recipient.page.keyboard.press("Escape");

  const download = recipient.page.waitForEvent("download");
  await card.getByRole("button", { name: "Download Plans Q4.zip" }).click();
  const got = await download;
  expect(got.suggestedFilename()).toBe("Plans Q4.zip");
  expect(Buffer.compare(readFileSync((await got.path())!), archive)).toBe(0);

  await sender.context.close();
  await recipient.context.close();
});

test("a harmful ZIP is refused with the reason and taken off the message; a fake one never uploads", async ({ browser }) => {
  const { recipient: r, sender: s } = getFixture();
  const sender = await signIn(browser, s.address);
  const dialog = await openComposer(sender.page);
  await addRecipient(dialog, r.address);
  const subject = `Refused archive ${Date.now()}`;
  await writeMessage(sender.page, dialog, subject);

  // Not a ZIP at all: refused in the browser, before any upload.
  const uploads: string[] = [];
  sender.page.on("request", (req) => {
    if (req.method() === "POST" && /\/attachments$/.test(req.url())) uploads.push(req.url());
  });
  await dialog.getByTestId("compose-file-input").setInputFiles([{ name: "fake.zip", mimeType: "application/zip", buffer: Buffer.from("just some text") }]);
  await expect(dialog).toContainText("fake.zip isn't a ZIP archive");
  await expect(dialog.getByTestId("compose-attachments")).toHaveCount(0);

  // A real ZIP hiding a program: the browser can't see inside, the server can.
  const tools = await buildZip({ "readme.txt": "Run the installer.", "bin/setup.exe": "not really a program" });
  await dialog.getByTestId("compose-file-input").setInputFiles([
    { name: "tools.zip", mimeType: "application/zip", buffer: tools },
    { name: "agenda.txt", mimeType: "text/plain", buffer: Buffer.from("1. Plans") },
  ]);
  // Autosave uploads them; the ZIP is refused and taken off, the reason shown.
  await expect(dialog).toContainText("bin/setup.exe", { timeout: 30_000 });
  await expect(dialog).toContainText("removed from this message");
  await expect(dialog.getByTestId("compose-attachments")).not.toContainText("tools.zip");
  await expect(dialog.getByTestId("compose-attachments")).toContainText("agenda.txt");
  // The first Send stops once to say the archive won't go with the message,
  // although the autosave already said so; the next Send sends without it.
  const send = dialog.getByRole("button", { name: "Send", exact: true });
  await send.click();
  await expect(send).toBeEnabled({ timeout: 30_000 });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Couldn't attach tools.zip");
  await expect(dialog).toContainText("removed from this message");
  await sendAndClose(dialog);
  expect(uploads.length).toBeGreaterThan(0);

  const recipient = await signIn(browser, r.address);
  const pane = await openReceived(recipient.page, subject);
  await expect(pane.getByTestId("attachment-list")).toContainText("1 attachment");
  await expect(pane.getByTestId("attachment-list")).toContainText("agenda.txt");
  await sender.context.close();
  await recipient.context.close();
});

test("a blocked attachment says why and can't be opened or downloaded", async ({ browser }) => {
  const { recipient: r, sender: s, tenantId } = getFixture();
  const sender = await signIn(browser, s.address);
  const dialog = await openComposer(sender.page);
  await addRecipient(dialog, r.address);
  const subject = `Blocked ${Date.now()}`;
  await writeMessage(sender.page, dialog, subject);
  await dialog.getByTestId("compose-file-input").setInputFiles([
    { name: "quarantine-me.zip", mimeType: "application/zip", buffer: await buildZip({ "a.txt": "a" }) },
    { name: "fine.txt", mimeType: "text/plain", buffer: Buffer.from("fine") },
  ]);
  await sendAndClose(dialog);
  // What the inbound check does to a harmful file from outside.
  fixtureScript("block-attachment", tenantId, "quarantine-me.zip", "DANGEROUS_ENTRY");

  const recipient = await signIn(browser, r.address);
  const pane = await openReceived(recipient.page, subject);
  const list = pane.getByTestId("attachment-list");
  const blocked = list.getByTestId("attachment-card").filter({ hasText: "quarantine-me.zip" });
  await expect(blocked).toHaveAttribute("data-blocked", "true");
  await expect(blocked).toContainText("Blocked");
  await expect(blocked.getByTestId("attachment-blocked")).toContainText("Blocked for your safety");
  await expect(list.getByRole("button", { name: "Download quarantine-me.zip" })).toHaveCount(0);
  await expect(list.getByRole("button", { name: "Download fine.txt" })).toBeVisible();
  // Only the file that can be downloaded is offered, so there is no "Download all".
  await expect(list.getByRole("button", { name: "Download all" })).toHaveCount(0);

  await blocked.getByRole("button", { name: "Preview quarantine-me.zip" }).click();
  const viewer = recipient.page.getByRole("dialog", { name: "Preview of quarantine-me.zip" });
  await expect(viewer.getByTestId("attachment-blocked")).toContainText("blocked for your safety");
  await expect(viewer).toContainText("The archive holds a file type that can run code on your computer.");
  await expect(viewer.getByRole("button", { name: /^Download/ })).toHaveCount(0);

  await sender.context.close();
  await recipient.context.close();
});
