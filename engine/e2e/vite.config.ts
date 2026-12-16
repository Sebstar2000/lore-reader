// SPDX-License-Identifier: MPL-2.0
// Bundles the browser test harness (the engine plus test helpers) into one classic script.
import path from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
  logLevel: "warn",
  build: {
    outDir: path.resolve(import.meta.dirname, ".generated/harness"),
    emptyOutDir: true,
    minify: false,
    lib: {
      entry: path.resolve(import.meta.dirname, "harness.ts"),
      name: "LoreTest",
      formats: ["iife"],
      fileName: () => "harness.js",
    },
  },
});
