// SPDX-License-Identifier: AGPL-3.0-only
import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/",
      "**/.generated/",
      "**/dist/",
      "**/build/",
      "**/build-pseudo/",
      "**/.svelte-kit/",
      "coverage/",
      "spec/",
      "fixtures/",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    languageOptions: { globals: { ...globals.node } },
    rules: {
      "@typescript-eslint/no-non-null-assertion": "off",
    },
  },
  {
    // One read path (B3): reader-facing areas reach book knowledge only through the bounded data layer.
    // The static check (server/src/boundary/static-check.ts) also runs as a test; this catches it in editors.
    files: ["server/src/{routes,notebook,context,conversation}/**/*.ts"],
    ignores: ["**/*.test.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "boundary/(unbounded|core)(\\.ts)?$",
              message: "Reader-facing code reads book knowledge only through the bounded data layer (B3).",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["server/src/{context,conversation}/**/*.ts"],
    ignores: ["**/*.test.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "boundary/(unbounded|core)(\\.ts)?$",
              message: "Reader-facing code reads book knowledge only through the bounded data layer (B3).",
            },
            {
              regex: "(search/indexer|library/text|ingestion/[a-z]+)(\\.ts)?$",
              message: "Context and conversation read the book only through the bounded data layer (B3).",
            },
          ],
        },
      ],
    },
  },
);
