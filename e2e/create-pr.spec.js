import { test, expect } from "@playwright/test";
import { FIXTURE } from "./global-setup.js";
import { openedUrls, ghIsStub } from "./stubs.js";

// End-to-end for the Create PR button's fallback: the dev server runs with a
// stub `gh` that is installed but never logged in (see stubs.js), so the button
// always takes the compose-page road — the one that must never be a dead click.
// Self-contained: builds its own pipeline + task, so it runs standalone or
// after the other specs in the shared fixture.
test.describe.configure({ mode: "serial" });

const openApp = async (page) => {
  await page.goto("/app");
  await page.evaluate((dir) => {
    localStorage.setItem("bridza-project", dir);
    const d = new Date();
    localStorage.setItem("bridza-welcome", `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`);
  }, FIXTURE);
  await page.goto("/app");
};

// Engineering pipeline + a task whose branch exists (createPR refuses a task
// that never ran a stage) — created once, reused on the second test.
async function openPrTask(page) {
  await openApp(page);
  const pipe = page.locator(".pipe", { hasText: "Engineering" }).first();
  try { await pipe.waitFor({ state: "visible", timeout: 10_000 }); }
  catch {
    const pathInput = page.locator(".panel input.input");
    if (await pathInput.isVisible().catch(() => false)) { await pathInput.fill(FIXTURE); await pathInput.press("Enter"); }
    await page.locator(".picker button", { hasText: "Engineering" }).first().click({ timeout: 15_000 });
    await page.getByRole("button", { name: /^Create \d/ }).click();
    await pipe.waitFor({ state: "visible", timeout: 15_000 });
  }
  await pipe.click();
  const card = page.locator(".kcard", { hasText: "PR Demo" }).first();
  if (await card.isVisible().catch(() => false)) {
    await card.click();
    await expect(page.getByRole("heading", { name: "PR Demo" })).toBeVisible();
    return;
  }
  await page.getByRole("button", { name: /New task/ }).click();
  const modal = page.locator(".modal");
  await modal.locator('input[placeholder="e.g. Q3 launch microsite"]').fill("PR Demo");
  await modal.locator("select").selectOption("feature");
  await modal.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByRole("heading", { name: "PR Demo" })).toBeVisible();
  await page.locator(".stage-body textarea").first().fill("do the spec");
  await page.getByRole("button", { name: /Run stage/ }).click();
  await expect(page.locator(".stage .tag.done").first()).toBeVisible({ timeout: 45_000 });
}

const COMPOSE = /\/acme\/widgets\/compare\/[^?]+\?expand=1$/;
const prButton = (page) => page.getByRole("button", { name: "Create PR", exact: true });

// the compose page itself never loads: no network leaves the e2e run
const stubGithub = (context) =>
  context.route("https://github.com/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<title>compare</title>" }));

test("unauthenticated gh → the compose page opens in a new tab", async ({ page, context }) => {
  expect(ghIsStub()).toBe(true);            // the machine's own gh must not answer
  await stubGithub(context);
  await openPrTask(page);

  const [popup] = await Promise.all([context.waitForEvent("page"), prButton(page).click()]);
  await expect(page.locator(".toast")).toContainText("not logged in to GitHub CLI");
  expect(popup.url()).toMatch(COMPOSE);
  await popup.close();
  expect(openedUrls()).toEqual([]);         // the popup opened — no server round trip
});

test("popup blocked → the server launches the browser instead of dead-clicking", async ({ page, context }) => {
  await stubGithub(context);
  await page.addInitScript(() => { window.open = () => null; });   // what a blocker does
  await openPrTask(page);

  await prButton(page).click();
  await expect.poll(() => openedUrls(), { timeout: 20_000 }).toHaveLength(1);
  expect(openedUrls()[0]).toMatch(COMPOSE);
  await expect(page.locator(".toast")).not.toContainText("couldn't open a browser");
});
