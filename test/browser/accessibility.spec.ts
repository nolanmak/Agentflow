import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { expect, test, type Page } from "@playwright/test";

interface Violation {
  id: string;
  nodes: { target: string[] }[];
}
const axe = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
async function violations(page: Page) {
  // evaluate, not a script tag: the page's content security policy blocks inline scripts.
  await page.evaluate(await readFile(axe, "utf8"));
  const found = await page.evaluate(
    async () =>
      (
        await (
          window as unknown as {
            axe: { run(): Promise<{ violations: Violation[] }> };
          }
        ).axe.run()
      ).violations,
  );
  return found.map(
    (v) => `${v.id}: ${v.nodes.map((n) => n.target).join(", ")}`,
  );
}
const session = {
  agent: "codex",
  id: "11111111-1111-4111-8111-111111111111",
  title: "Accessibility fixture",
  cwd: "/tmp/fixture",
  updatedAt: 0,
  managed: true,
};
test.beforeEach(async ({ page }) => {
  await page.route("**/api/sessions*", (r) =>
    r.fulfill({ json: { sessions: [session], errors: [] } }),
  );
  await page.route("**/api/history*", (r) =>
    r.fulfill({
      json: {
        messages: [
          { role: "user", text: "Hello" },
          { role: "assistant", text: "Hi there." },
        ],
      },
    }),
  );
  // The listening provider has a key, so starting to talk opens the microphone.
  await page.route("**/api/settings", async (r) => {
    const response = await r.fetch();
    const json = await response.json();
    json.configured[json.stt.provider] = true;
    await r.fulfill({ response, json });
  });
  await page.goto("/");
  await page.getByRole("button", { name: /Accessibility fixture/ }).click();
});
test("the dashboard, transcript and dialogs have no detectable accessibility problems", async ({
  page,
}) => {
  await page.getByRole("button", { name: "Show transcript" }).click();
  await expect(page.locator("#messages")).toContainText("Hi there.");
  expect(await violations(page)).toEqual([]);
  await page.locator("#settingsButton").click();
  expect(await violations(page)).toEqual([]);
  await page.locator("#ttsProvider").selectOption("elevenlabs");
  expect(await violations(page)).toEqual([]);
  await page.locator("#closeSettings").click();
  await page.locator("#new").click();
  await expect(page.locator("#newDialog")).toBeVisible();
  expect(await violations(page)).toEqual([]);
});
test("a conversation can be started and stopped from the keyboard, and state changes are announced", async ({
  page,
}) => {
  await expect(
    page.locator("[aria-live], [role=status]").filter({
      has: page.locator("#state"),
    }),
  ).toHaveCount(1);
  await page.locator("#handsfree").uncheck();
  await page.locator("#talk").focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#state")).toHaveText("Listening");
  await page.locator("#end").focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#state")).toHaveText("Ready when you are");
  await page.locator("#settingsButton").focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#settings")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#settings")).toBeHidden();
  await expect(page.locator("#settingsButton")).toBeFocused();
});
