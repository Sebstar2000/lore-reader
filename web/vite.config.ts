// SPDX-License-Identifier: AGPL-3.0-only
import adapter from "@sveltejs/adapter-node";
import { sveltekit } from "@sveltejs/kit/vite";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { defineConfig } from "vite";

// SvelteKit's route announcer carries one inline style attribute. The policy allows exactly that attribute by
// its hash, read from the installed SvelteKit so it never drifts; every other inline style stays blocked.
const root = readFileSync(
  new URL("node_modules/@sveltejs/kit/src/runtime/components/root.svelte", import.meta.url),
  "utf8",
);
const announcerStyle = /style="([^"]*)"/.exec(root)?.[1];
if (!announcerStyle) throw new Error("vite.config: SvelteKit's announcer style was not found");
const announcerHash: `sha256-${string}` = `sha256-${createHash("sha256").update(announcerStyle).digest("base64")}`;

export default defineConfig({
  // Copyright and permission notices of every package bundled into the build, served beside the scripts
  // and linked from the licences page.
  build: { license: { fileName: "_app/third-party-licences.txt" } },
  plugins: [
    sveltekit({
      // The pseudo-locale build (WEB-54) goes to its own directory, beside the real one.
      adapter: adapter({ precompress: false, out: process.env["LORE_WEB_OUT"] || "build" }),
      csp: {
        mode: "nonce",
        directives: {
          "default-src": ["self"],
          "script-src": ["self"],
          "style-src": ["self", "unsafe-hashes", announcerHash],
          "img-src": ["self", "data:", "blob:"],
          "font-src": ["self"],
          "connect-src": ["self"],
          "media-src": ["self", "blob:"],
          "object-src": ["none"],
          "base-uri": ["none"],
          "form-action": ["self"],
          "frame-ancestors": ["self"],
        },
      },
    }),
  ],
});
