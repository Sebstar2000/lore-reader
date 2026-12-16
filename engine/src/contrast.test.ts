// SPDX-License-Identifier: MPL-2.0
// The contrast check for every theme and decoration token (ENG-44): body text at least 7:1; links, muted text
// and text over every highlight colour at least 4.5:1; marker labels at least 4.5:1; and in the high-contrast
// themes read-along and search stay distinguishable without colour (they carry an underline).
import { describe, expect, it } from "vitest";
import { contrastRatio } from "./contrast.ts";
import { STYLE_TOKENS, THEMES } from "./styles.ts";

describe("theme contrast (ENG-44)", { tags: ["unit", "deterministic"] }, () => {
  it("computes WCAG ratios", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrastRatio("#777777", "#777777")).toBe(1);
  });

  for (const [name, t] of Object.entries(THEMES)) {
    it(`${name}: body, links, muted text and every token meet their ratios`, () => {
      const fails: string[] = [];
      const need = (what: string, ratio: number, min: number): void => {
        if (ratio < min) fails.push(`${what} ${ratio.toFixed(2)} < ${min}`);
      };
      need("body text", contrastRatio(t.fg, t.bg), 7);
      need("links", contrastRatio(t.link, t.bg), 4.5);
      need("muted text", contrastRatio(t.muted, t.bg), 4.5);
      for (const token of STYLE_TOKENS) {
        const [bg, ul] = t.tokens[token];
        if (token === "marker") {
          // Margin markers: the page colour on the marker colour, and the marker against the page.
          need("marker label", contrastRatio(t.bg, bg), 4.5);
          need("marker against the page", contrastRatio(bg, t.bg), 3);
          continue;
        }
        if (bg !== "transparent") need(`text over ${token}`, contrastRatio(t.fg, bg), 4.5);
        if (ul !== "transparent") need(`${token} underline`, contrastRatio(ul, bg === "transparent" ? t.bg : bg), 3);
      }
      expect(fails).toEqual([]);
    });
  }

  for (const name of ["contrast-light", "contrast-dark"] as const) {
    it(`${name}: read-along and search carry an underline, not colour alone`, () => {
      for (const token of ["read-along-word", "read-along-sentence", "search-hit", "search-current"] as const) {
        expect(THEMES[name].tokens[token][1], token).not.toBe("transparent");
      }
    });
  }
});
