import { test, expect, type Browser, type Page } from "@playwright/test";
import { signIn, useRealWorkspace } from "./real-harness";

/**
 * Alet's check and Sketch end to end: composer → Zoiko API → Alet's model →
 * composer → a sent email its recipient reads. Nothing is stubbed. What went
 * in and what came out is printed, so a run can be read.
 */

const getFixture = useRealWorkspace();
test.describe.configure({ mode: "serial" });

const composer = (page: Page) => page.getByRole("dialog", { name: "New message" });
const editor = (page: Page) => composer(page).locator(".ProseMirror");
const popup = (page: Page) => page.getByRole("dialog", { name: /^(Alet|Sketch)$/ });
const tool = (page: Page, name: "Alet" | "Sketch") => composer(page).getByRole("button", { name, exact: true });
const press = (page: Page, name: string) => popup(page).getByRole("button", { name, exact: true }).click();
const squash = (text: string) => text.replace(/\s+/g, " ").trim();

async function compose(browser: Browser) {
  const f = getFixture();
  const session = await signIn(browser, f.sender.address, f.password);
  await session.page.getByRole("button", { name: /^compose$/i }).first().click();
  const to = composer(session.page).getByTestId("compose-to").locator("input");
  await to.fill(f.recipient.address);
  await to.press("Enter");
  return session;
}

async function type(page: Page, paragraphs: string[]) {
  await editor(page).click();
  await page.keyboard.press("Control+a");
  for (let i = 0; i < paragraphs.length; i++) {
    if (i) await page.keyboard.press("Enter");
    await page.keyboard.type(paragraphs[i]);
  }
}

test("Alet corrects a real email of several paragraphs, and then finds nothing more to correct", async ({ browser }, info) => {
  const { page, context } = await compose(browser);
  const paragraphs = [
    "hi priya,",
    "i has recieved the invoice INV-4471 yesterday and their is a mistake in the total, it should be 1,250 not 1,520.",
    "can you please sended me the corrected one before 14 march ? we cant pays it untill than.",
    "thankyou for you're help",
  ];
  await type(page, paragraphs);
  const before = await editor(page).innerText();
  await tool(page, "Alet").click();
  await expect(popup(page).getByTestId("writing-changes")).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(400);
  await page.screenshot({ path: info.outputPath("real-check.png") });
  await press(page, "Corrected");
  const corrected = await popup(page).getByTestId("writing-text").innerText();
  console.log(`\nALET INPUT:\n${paragraphs.join("\n")}\n\nALET OUTPUT:\n${corrected}`);
  expect(corrected).not.toMatch(/recieved|their is|sended|cant pays|untill|thankyou|you're help/i);
  for (const fact of [/Priya/, /INV-4471/, /1,250/, /1,520/, /14 March|March 14/, /thank/i]) expect(corrected).toMatch(fact);
  expect(await editor(page).innerText()).toBe(before);
  await press(page, "Apply Changes");
  expect(squash(await editor(page).innerText())).toContain(squash(corrected));

  await tool(page, "Alet").click();
  await expect(popup(page)).toContainText("No grammatical errors found. You can proceed with sending your email.", { timeout: 60_000 });
  await context.close();
});

test("Sketch writes a real leave request from one sentence, and the recipient gets it", async ({ browser }, info) => {
  const { page, context } = await compose(browser);
  const hosts = new Set<string>();
  page.on("request", (r) => hosts.add(new URL(r.url()).hostname));
  await tool(page, "Sketch").click();
  const request = "Write a professional email requesting two days of leave";
  await popup(page).getByLabel("What should the email say?").fill(request);
  await press(page, "Generate");
  const subject = popup(page).getByTestId("sketch-subject");
  const body = popup(page).getByTestId("writing-text");
  await expect(body).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(400);
  await page.screenshot({ path: info.outputPath("real-sketch.png") });
  const first = await body.innerText();
  console.log(`\nSKETCH INPUT: ${request}\n\nSKETCH OUTPUT:\n${await subject.innerText()}\n${first}`);
  // An email, not the request reworded: a subject, a greeting, a body and a sign-off.
  expect(await subject.innerText()).toMatch(/leave/i);
  expect(first).toMatch(/^(Dear|Hello|Hi)\b/);
  expect(first).toMatch(/two days/i);
  expect(first).toMatch(/(regards|sincerely|thank you),?\s*\n.*E2E sender/i);
  expect(first).not.toMatch(/write a|professional email/i);

  await press(page, "Regenerate");
  await expect(popup(page).getByRole("button", { name: "Apply Changes" })).toBeEnabled({ timeout: 60_000 });
  const second = await body.innerText();
  const title = (await subject.innerText()).replace(/^Subject:\s*/, "");
  console.log(`\nSKETCH REGENERATED:\nSubject: ${title}\n${second}`);
  expect(second).not.toBe(first);
  await press(page, "Apply Changes");
  await expect(composer(page).getByLabel("Subject")).toHaveValue(title);
  await composer(page).getByRole("button", { name: "Send", exact: true }).click();
  await expect(composer(page)).toBeHidden({ timeout: 60_000 });
  // The model is reached by the server only.
  expect(Array.from(hosts).filter((host) => /openai|anthropic/i.test(host))).toEqual([]);
  await context.close();

  const f = getFixture();
  const recipient = await signIn(browser, f.recipient.address, f.password);
  await recipient.page.getByText(title).first().click({ timeout: 60_000 });
  const received = recipient.page.getByRole("article", { name: title }).frameLocator("iframe").locator("body");
  const longest = second.split("\n").map((l) => l.trim()).sort((a, b) => b.length - a.length)[0]!;
  await expect(received).toContainText(longest, { timeout: 30_000 });
  await recipient.context.close();
});
