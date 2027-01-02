import { test, expect, type Page } from "@playwright/test";
import { signIn, useRealWorkspace } from "./real-harness";

/**
 * Compose Email end to end: a real answer from Alet's model → the composer →
 * a sent email its recipient reads. Nothing is stubbed. The answer and the
 * email are printed, so a run can be read.
 */

const getFixture = useRealWorkspace();
const composer = (page: Page) => page.getByRole("dialog", { name: "New message" });
const editor = (page: Page) => composer(page).locator(".ProseMirror");

async function ask(page: Page, question: string) {
  await page.getByRole("navigation", { name: "Workspace sections" }).first().getByRole("link", { name: "Alet", exact: true }).click();
  const box = page.getByLabel("Ask Alet");
  await box.fill(question);
  await box.press("Enter");
  const answer = page.getByTestId("assistant-answer").first();
  await expect(answer).toBeVisible({ timeout: 90_000 });
  await expect(page).toHaveURL(/\?c=/, { timeout: 30_000 });
  return answer;
}

test("a real answer is composed, edited, sent and read by its recipient, formatting and all", async ({ browser }, info) => {
  const f = getFixture();
  const { page, context } = await signIn(browser, f.sender.address, f.password);
  await page.setViewportSize({ width: 1500, height: 900 });
  const code = `REF-${Date.now()}`;
  const answer = await ask(
    page,
    `Write an email to my team about the server update ${code} on Monday, with a numbered list of 3 steps to prepare, and "save your work" in bold.`
  );
  console.log(`\nANSWER:\n${await answer.innerText()}`);
  await answer.getByRole("button", { name: "Compose Email" }).click();
  await expect(editor(page).locator("ol > li")).toHaveCount(3);
  // Alet may put other words in bold too, so every bold phrase has to arrive.
  const bold = await editor(page).locator("strong").allInnerTexts();
  expect(bold.join(" | ")).toMatch(/save your work/i);
  const subject = await composer(page).getByLabel("Subject").inputValue();
  const body = await editor(page).innerText();
  console.log(`\nCOMPOSER:\nSubject: ${subject}\n${body}`);
  expect(subject).not.toBe("");
  expect(`${subject} ${body}`).toContain(code);
  expect(body).toMatch(/^(Dear|Hi|Hello|Good)/);
  expect(body).not.toMatch(/\*\*|^Subject:|^Body:|feel free to (customi|adjust|modify|replace|edit)/im);
  await page.screenshot({ path: info.outputPath("real-composer.png") });

  await editor(page).locator("p").first().click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("This line was added by hand.");
  const to = composer(page).getByTestId("compose-to").locator("input");
  await to.fill(f.recipient.address);
  await to.press("Enter");
  await expect(composer(page)).toContainText("Draft saved", { timeout: 15_000 });
  await composer(page).getByRole("button", { name: "Send", exact: true }).click();
  await expect(composer(page)).toBeHidden({ timeout: 60_000 });
  await expect(page.getByRole("status").filter({ hasText: "Email sent." })).toBeVisible();
  await context.close();

  const recipient = await signIn(browser, f.recipient.address, f.password);
  await recipient.page.getByText(subject).first().click({ timeout: 60_000 });
  const received = recipient.page.getByRole("article", { name: subject }).frameLocator("iframe").locator("body");
  await expect(received).toContainText("This line was added by hand.", { timeout: 30_000 });
  await expect(received.locator("ol > li")).toHaveCount(3);
  expect(await received.locator("strong").allInnerTexts()).toEqual(bold);
  await recipient.page.screenshot({ path: info.outputPath("real-received.png") });
  await recipient.context.close();
});

test("an email closed with Save to Drafts is in Drafts, and a second answer does not touch it", async ({ browser }) => {
  const f = getFixture();
  const { page, context } = await signIn(browser, f.sender.address, f.password);
  await page.setViewportSize({ width: 1500, height: 900 });
  const answer = await ask(page, "Write a two-sentence email thanking Priya for the report.");
  const compose = answer.getByRole("button", { name: "Compose Email" });
  for (const words of ["First draft.", "Second draft."]) {
    await compose.click();
    await composer(page).getByLabel("Subject").fill(words);
    const to = composer(page).getByTestId("compose-to").locator("input");
    await to.fill(f.recipient.address);
    await to.press("Enter");
    await composer(page).getByRole("button", { name: "Close", exact: true }).click();
    await page.getByRole("dialog", { name: "Close this email?" }).getByRole("button", { name: "Save to Drafts" }).click();
    await expect(composer(page)).toBeHidden({ timeout: 30_000 });
  }
  await page.goto("/mail?folder=DRAFTS");
  await expect(page.getByText("First draft.").first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText("Second draft.").first()).toBeVisible();
  await context.close();
});
