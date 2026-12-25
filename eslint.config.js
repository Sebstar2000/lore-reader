// SPDX-License-Identifier: AGPL-3.0-only
import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

const bounded = [
  {
    regex: "boundary/(unbounded|core)(\\.ts)?$",
    message: "Reader-facing code reads book knowledge only through the bounded data layer (B3).",
  },
  {
    regex: "(search/indexer|search/[a-z]+|library/text|ingestion/[a-z]+)(\\.ts)?$",
    message: "Context and conversation read the book only through the bounded data layer (B3).",
  },
];
const database = {
  regex: "^node:sqlite$|(^|/)db/[a-z0-9-]+(\\.ts)?$",
  message: "Context and conversation do not open the database; their stores own their tables (B3).",
};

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
    files: ["server/src/{routes,notebook,context,conversation,explorer,recaps}/**/*.ts"],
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
    // The context, conversation, explorer and recap modules (B3, D26): no database, canonical text, search index, ingestion
    // or unbounded boundary helpers. Their two stores keep their own tables, so only they may open the
    // database; the static check keeps their SQL off the knowledge tables.
    files: ["server/src/{context,conversation,explorer,recaps}/**/*.ts"],
    ignores: ["**/*.test.ts", "server/src/conversation/store.ts", "server/src/context/traces.ts"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [...bounded, database] }],
    },
  },
  {
    files: ["server/src/conversation/store.ts", "server/src/context/traces.ts"],
    rules: {
      "no-restricted-imports": ["error", { patterns: bounded }],
    },
  },
);
