// SPDX-License-Identifier: MPL-2.0
// Reading preferences (ENG-25 to ENG-27). Every value is a named step, never a free number, so a setting
// looks the same on every device. The host merges user-level preferences with per-book overrides and
// persists them; the engine validates and applies the resolved set and stores nothing.
import { FONT_IDS, type FontId } from "./fonts.ts";
import { EngineError, type Theme } from "./types.ts";

export const THEME_IDS: readonly Theme[] = [
  "light",
  "sepia",
  "dark",
  "black",
  "contrast-light",
  "contrast-dark",
  "system",
];

/** Text size steps in CSS pixels; step 4 is the default and step 10 is twice it plus a little (200 percent). */
export const FONT_SIZE_PX = [14, 16, 17, 18, 20, 22, 25, 28, 32, 37] as const;
export const FONT_SIZE_STEPS = FONT_SIZE_PX.length;

const CHOICES = {
  fontFamily: FONT_IDS,
  lineSpacing: ["compact", "normal", "relaxed", "loose"],
  paragraphSpacing: ["none", "small", "large"],
  indentStyle: ["indent", "block"],
  letterSpacing: ["normal", "wide", "wider"],
  wordSpacing: ["normal", "wide", "wider"],
  margins: ["narrow", "normal", "wide"],
  maxLineLength: ["narrow", "normal", "wide", "full"],
  align: ["start", "justify"],
  theme: THEME_IDS,
  warmth: ["off", "low", "medium", "high"],
  mode: ["paged", "scroll"],
  spread: ["auto", "never", "always"],
  images: ["show", "hide"],
  footnotes: ["popover", "jump"],
  pageTurnAnimation: ["none", "fade", "slide"],
} as const;

type Choice<K extends keyof typeof CHOICES> = (typeof CHOICES)[K][number];

/** Resolved preferences (ENG-25, reading-engine §7). Hosts pass any subset; the rest keep their values. */
export interface EnginePreferences {
  fontFamily?: FontId;
  /** A step from 1 to 10 (FONT_SIZE_PX); 4 is the default. */
  fontSize?: number;
  bolder?: boolean;
  lineSpacing?: Choice<"lineSpacing">;
  paragraphSpacing?: Choice<"paragraphSpacing">;
  indentStyle?: Choice<"indentStyle">;
  letterSpacing?: Choice<"letterSpacing">;
  wordSpacing?: Choice<"wordSpacing">;
  margins?: Choice<"margins">;
  maxLineLength?: Choice<"maxLineLength">;
  align?: Choice<"align">;
  /** Null follows the alignment: on with justified text, off otherwise. */
  hyphenate?: boolean | null;
  theme?: Theme;
  warmth?: Choice<"warmth">;
  mode?: Choice<"mode">;
  spread?: Choice<"spread">;
  images?: Choice<"images">;
  footnotes?: Choice<"footnotes">;
  pageTurnAnimation?: Choice<"pageTurnAnimation">;
  /** The reader's pace as the host last persisted it (words per minute), or null while unknown. */
  readingPaceWpm?: number | null;
}

export type ResolvedPreferences = Required<EnginePreferences>;

export const DEFAULT_PREFERENCES: ResolvedPreferences = {
  fontFamily: "literata",
  fontSize: 4,
  bolder: false,
  lineSpacing: "normal",
  paragraphSpacing: "none",
  indentStyle: "indent",
  letterSpacing: "normal",
  wordSpacing: "normal",
  margins: "normal",
  maxLineLength: "normal",
  align: "start",
  hyphenate: null,
  theme: "light",
  warmth: "off",
  mode: "paged",
  spread: "auto",
  images: "show",
  footnotes: "popover",
  pageTurnAnimation: "none",
  readingPaceWpm: null,
};

/** Checks a partial preference set without applying it; unknown keys are refused so typos surface. */
export function checkPreferences(p: unknown): asserts p is EnginePreferences {
  if (!p || typeof p !== "object" || Array.isArray(p)) {
    throw new EngineError("invalid-preferences", "Preferences are an object.");
  }
  for (const [k, v] of Object.entries(p)) {
    if (v === undefined) continue;
    if (k in CHOICES) {
      if (!(CHOICES[k as keyof typeof CHOICES] as readonly unknown[]).includes(v)) {
        throw new EngineError("invalid-preferences", `"${String(v)}" is not a step of ${k}.`);
      }
    } else if (k === "fontSize") {
      if (!Number.isInteger(v) || (v as number) < 1 || (v as number) > FONT_SIZE_STEPS) {
        throw new EngineError("invalid-preferences", `fontSize is a step from 1 to ${FONT_SIZE_STEPS}.`);
      }
    } else if (k === "bolder") {
      if (typeof v !== "boolean") throw new EngineError("invalid-preferences", "bolder is true or false.");
    } else if (k === "hyphenate") {
      if (v !== null && typeof v !== "boolean") {
        throw new EngineError("invalid-preferences", "hyphenate is true, false or null.");
      }
    } else if (k === "readingPaceWpm") {
      if (v !== null && (typeof v !== "number" || !(v >= 50 && v <= 2000))) {
        throw new EngineError("invalid-preferences", "readingPaceWpm is between 50 and 2000, or null.");
      }
    } else {
      throw new EngineError("invalid-preferences", `Unknown preference "${k}".`);
    }
  }
}

export function mergePreferences(base: ResolvedPreferences, p: EnginePreferences): ResolvedPreferences {
  const out = { ...base };
  for (const [k, v] of Object.entries(p)) if (v !== undefined) (out as Record<string, unknown>)[k] = v;
  return out;
}

const LINE = { compact: 1.35, normal: 1.55, relaxed: 1.75, loose: 2 } as const;
const PARA = { none: "0", small: ".5em", large: "1em" } as const;
const LETTER = { normal: "0", wide: ".03em", wider: ".06em" } as const;
const WORD = { normal: "0", wide: ".12em", wider: ".25em" } as const;
/** Page margins in CSS pixels, before the line-length cap widens them. */
export const MARGIN_PX = { narrow: 16, normal: 32, wide: 56 } as const;
/** Maximum line length in ems of the text size. */
export const MEASURE_EM = { narrow: 28, normal: 34, wide: 42, full: Infinity } as const;
const WARMTH = { off: 0, low: 0.06, medium: 0.12, high: 0.2 } as const;

/** The CSS custom properties the stylesheet reads for a preference set (ENG-25). */
export function preferenceVars(p: ResolvedPreferences, fontFamily: string): Record<string, string> {
  const hyphenate = p.hyphenate ?? p.align === "justify";
  return {
    "--lore-font": fontFamily,
    "--lore-size": `${FONT_SIZE_PX[p.fontSize - 1]}px`,
    "--lore-weight": p.bolder ? "500" : "400",
    "--lore-strong": p.bolder ? "800" : "700",
    "--lore-line": String(LINE[p.lineSpacing]),
    "--lore-para": PARA[p.paragraphSpacing],
    "--lore-indent-first": p.indentStyle === "indent" ? "1.5em" : "0",
    "--lore-block-gap": p.indentStyle === "block" && p.paragraphSpacing === "none" ? ".6em" : PARA[p.paragraphSpacing],
    "--lore-letter": LETTER[p.letterSpacing],
    "--lore-word": WORD[p.wordSpacing],
    "--lore-align": p.align === "justify" ? "justify" : "start",
    "--lore-hyphens": hyphenate ? "auto" : "manual",
    "--lore-warmth": String(WARMTH[p.warmth]),
  };
}
