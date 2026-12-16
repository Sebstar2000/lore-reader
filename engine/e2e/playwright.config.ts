// SPDX-License-Identifier: MPL-2.0
// Engine browser tests (reading-engine §10): Chromium, Firefox and WebKit at phone and desktop sizes.
// Build first: `node tools/engine/canonical.ts && pnpm --filter @lore/engine build:test`. Locally,
// PW_CHROMIUM_PATH points Chromium at a preinstalled browser and `--project 'chromium*'` runs only those.
import { defineConfig, devices } from "@playwright/test";

const chromiumPath = process.env["PW_CHROMIUM_PATH"];
const chromium = chromiumPath ? { launchOptions: { executablePath: chromiumPath } } : {};

export default defineConfig({
  testDir: ".",
  testMatch: "*.e2e.ts",
  fullyParallel: true,
  forbidOnly: !!process.env["CI"],
  retries: 0,
  reporter: process.env["CI"] ? [["list"], ["github"]] : "list",
  use: { trace: "off" },
  projects: [
    { name: "chromium-desktop", use: { ...devices["Desktop Chrome"], ...chromium } },
    { name: "chromium-phone", use: { ...devices["Pixel 7"], ...chromium } },
    { name: "firefox-desktop", use: { ...devices["Desktop Firefox"] } },
    { name: "webkit-desktop", use: { ...devices["Desktop Safari"] } },
    { name: "webkit-phone", use: { ...devices["iPhone 15"] } },
  ],
});
