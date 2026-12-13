// SPDX-License-Identifier: AGPL-3.0-only
// End-to-end tests (WEB-57, web-app section 10 item 3): Chromium, WebKit and Firefox at phone and desktop
// sizes, each with scripts on and off, against a Lore server the fixtures start per test. Build first:
// `pnpm --filter @lore/web build`. Locally, PW_CHROMIUM_PATH points Chromium at a preinstalled browser and
// `--project 'chromium*'` runs only those projects.
import { defineConfig, devices } from "@playwright/test";

const chromiumPath = process.env["PW_CHROMIUM_PATH"];
const chromium = chromiumPath ? { launchOptions: { executablePath: chromiumPath } } : {};

const browsers = [
  { name: "chromium-desktop", use: { ...devices["Desktop Chrome"], ...chromium } },
  { name: "chromium-phone", use: { ...devices["Pixel 7"], ...chromium } },
  { name: "firefox-desktop", use: { ...devices["Desktop Firefox"] } },
  { name: "webkit-desktop", use: { ...devices["Desktop Safari"] } },
  { name: "webkit-phone", use: { ...devices["iPhone 15"] } },
];

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  forbidOnly: !!process.env["CI"],
  retries: 0,
  reporter: process.env["CI"] ? [["list"], ["github"]] : "list",
  use: { trace: "off" },
  projects: browsers.flatMap((b) => [
    { ...b, use: { ...b.use, javaScriptEnabled: true } },
    { ...b, name: `${b.name}-noscript`, use: { ...b.use, javaScriptEnabled: false } },
  ]),
});
