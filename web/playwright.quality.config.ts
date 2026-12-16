// SPDX-License-Identifier: AGPL-3.0-only
// Quality gates that need one browser, not the whole matrix (web-app §10 items 7 and 10): the performance
// budgets (WEB-53), measured in Chromium through its DevTools protocol, and the pseudo-locale build (WEB-54).
// Build first: `pnpm --filter @lore/web build && pnpm --filter @lore/web build:pseudo`.
import { defineConfig, devices } from "@playwright/test";

const chromiumPath = process.env["PW_CHROMIUM_PATH"];
const chromium = chromiumPath ? { launchOptions: { executablePath: chromiumPath } } : {};

export default defineConfig({
  testDir: "e2e",
  testMatch: "*.quality.ts",
  // Budgets are timed: one test at a time, so tests do not slow each other down.
  workers: 1,
  forbidOnly: !!process.env["CI"],
  retries: 0,
  reporter: process.env["CI"] ? [["list"], ["github"]] : "list",
  use: { trace: "off" },
  projects: [
    { name: "chromium-phone", use: { ...devices["Pixel 7"], ...chromium } },
    { name: "chromium-desktop", use: { ...devices["Desktop Chrome"], ...chromium } },
  ],
});
