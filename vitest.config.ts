// SPDX-License-Identifier: AGPL-3.0-only
import { defineConfig } from "vitest/config";

// One runner for every package (QA-1). Filter by path (`pnpm test server/`), by name (`-t <name>`),
// by package (`--project <name>`) or by tag (`--tags-filter deterministic`).
const tags = [
  { name: "unit", description: "pure functions" },
  { name: "integration", description: "server modules in process with a disposable database" },
  { name: "e2e", description: "the built app over HTTP or in a browser" },
  { name: "deterministic", description: "deterministic suites, including the boundary suites" },
  { name: "repo", description: "repository checks: licences, hygiene, links" },
];

export default defineConfig({
  test: {
    tags,
    projects: [
      ...["server", "engine", "api", "evals", "tools"].map((name) => ({
        test: { name, root: `./${name}`, include: ["**/*.test.ts"], tags },
      })),
      // Web component and unit tests run with the app's own Vite config (Svelte compiler) in jsdom (WEB-57).
      {
        extends: "./web/vite.config.ts",
        resolve: { conditions: ["browser"] },
        test: { name: "web", root: "./web", include: ["src/**/*.test.ts"], environment: "jsdom", tags },
      },
    ],
  },
});
