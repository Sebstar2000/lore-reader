// SPDX-License-Identifier: MPL-2.0
// What the browser tests reach on `window.LoreTest`: the engine's public API plus a few test helpers.
export * from "../src/index.ts";
export { renderedText } from "../src/mapping.ts";
export { BLOCK_ATTR } from "../src/render.ts";
export { edgeManifest, edgeSection } from "../src/testing/edge-book.ts";

// The page's own layout, set through the CSS object model: the policy allows no inline style elements.
document.addEventListener("DOMContentLoaded", () => {
  for (const el of [document.documentElement, document.body]) {
    el.style.margin = "0";
    el.style.height = "100%";
  }
  const reader = document.getElementById("reader")!;
  reader.style.position = "fixed";
  reader.style.inset = "0";
});
