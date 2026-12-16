// SPDX-License-Identifier: MPL-2.0
// Bundles the spike page with the three bases (dependencies installed in this directory; see README.md).
import path from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
  logLevel: "warn",
  resolve: { conditions: ["browser", "import"] },
  build: {
    outDir: path.resolve(import.meta.dirname, "../e2e/.generated/spike"),
    emptyOutDir: true,
    minify: true,
    reportCompressedSize: true,
    lib: { entry: path.resolve(import.meta.dirname, "page.ts"), formats: ["es"], fileName: () => "spike.js" },
  },
});
