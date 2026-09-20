// REPRO ONLY (task #105) — the open task is not reflected in the URL, so a
// browser refresh drops back to the board/home instead of reopening the task.
import { test, expect } from "@playwright/test";
import { FIXTURE } from "./global-setup.js";

test("REPRO: opening a task does not change the URL; refresh loses the task", async ({ page }) => {
  // ── setup: fresh project + one pipeline + one task ────────────────────────
  await page.goto("/app");
  await page.evaluate(() => {
    localStorage.clear();
    const d = new Date();
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    localStorage.setItem("bridza-welcome", today);   // suppress the once-a-day welcome dialog
  });
  await page.goto("/app");

  const pathInput = page.locator(".panel input.input");
  await expect(pathInput).toBeVisible();
  await pathInput.fill(FIXTURE);
  await pathInput.press("Enter");

  await expect(page.getByRole("heading", { name: /Set up/ })).toBeVisible();
  await page.locator(".picker button", { hasText: "Engineering" }).click();
  await page.getByRole("button", { name: /^Create 1/ }).click();
  await expect(page.locator(".pipe", { hasText: "Engineering" })).toBeVisible();

  await page.locator(".pipe", { hasText: "Engineering" }).click();
  await page.getByRole("button", { name: /New task/ }).click();
  const modal = page.locator(".modal");
  await modal.locator('input[placeholder="e.g. Q3 launch microsite"]').fill("Repro Task 105");
  await modal.locator("select").selectOption("feature");
  await modal.getByRole("button", { name: "Create", exact: true }).click();

  // ── the bug ───────────────────────────────────────────────────────────────
  const urlOnBoard = page.url();
  await expect(page.getByRole("heading", { name: "Repro Task 105" })).toBeVisible();
  const urlWithTaskOpen = page.url();
  console.log("URL on board          :", urlOnBoard);
  console.log("URL with task OPEN    :", urlWithTaskOpen);

  await page.reload();
  await page.waitForTimeout(3000);
  const urlAfterReload = page.url();
  const heading = await page.locator(".main h1, .main h2, .topbar").first().innerText().catch(() => "(none)");
  const taskStillOpen = await page.getByRole("heading", { name: "Repro Task 105" }).isVisible().catch(() => false);
  const boardVisible = await page.locator(".board, .kanban").first().isVisible().catch(() => false);
  console.log("URL after reload      :", urlAfterReload);
  console.log("task heading visible  :", taskStillOpen);
  console.log("board visible         :", boardVisible);
  console.log("main region text      :", JSON.stringify(heading.slice(0, 200)));

  // EXPECTED (per the task): the URL names the open task, and refresh reopens it.
  expect(urlWithTaskOpen, "URL should change when a task is opened").not.toBe(urlOnBoard);
  expect(taskStillOpen, "task should still be open after refresh").toBe(true);
});
