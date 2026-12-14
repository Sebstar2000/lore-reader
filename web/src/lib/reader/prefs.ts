// SPDX-License-Identifier: AGPL-3.0-only
// Reader preferences on the web (WEB-20, WEB-21, ENG-27). The host resolves them and hands the engine the
// result. Until the sync protocol carries preferences (M08), they live in memory for this tab only: the
// web app keeps no user data in durable browser storage (WEB-3, WEB-I4).
import { DEFAULT_PREFERENCES, type ResolvedPreferences } from "@lore/engine";
import type { Policy } from "./host.ts";

export interface ReaderPreferences extends ResolvedPreferences {
  /** "Hide chapter titles I have not reached" (WEB-21); null follows the book's policy. */
  hideUnreachedTitles: boolean | null;
}

export const DEFAULT_READER_PREFERENCES: ReaderPreferences = { ...DEFAULT_PREFERENCES, hideUnreachedTitles: null };

/** On for progressive books, off for open ones, unless the reader chose (WEB-21). */
export function hidesUnreached(p: ReaderPreferences, policy: Policy): boolean {
  return p.hideUnreachedTitles ?? policy !== "open";
}

/** Engine preferences only (the engine refuses keys it does not know). */
export function enginePart(p: ReaderPreferences): ResolvedPreferences {
  const { hideUnreachedTitles, ...rest } = p;
  void hideUnreachedTitles;
  return rest;
}

/** Presets (WEB-20): named starting points, each a partial preference set. */
export const PRESETS = {
  standard: {},
  comfortable: { fontSize: 5, lineSpacing: "relaxed", margins: "wide", maxLineLength: "narrow" },
  large: { fontSize: 8, lineSpacing: "relaxed", bolder: true, fontFamily: "atkinson", maxLineLength: "narrow" },
  dyslexia: {
    fontFamily: "opendyslexic",
    fontSize: 5,
    lineSpacing: "loose",
    letterSpacing: "wide",
    wordSpacing: "wide",
    paragraphSpacing: "large",
    indentStyle: "block",
    align: "start",
  },
  night: { theme: "black", warmth: "medium" },
} as const satisfies Record<string, Partial<ReaderPreferences>>;

export type PresetId = keyof typeof PRESETS;

/**
 * A preset applied from the defaults, so choosing one gives the same text whatever came before. How the
 * reader moves through the book (mode, spread, images, footnotes, animation, pace) is kept.
 */
export function presetPreferences(id: PresetId, from: ReaderPreferences): Partial<ReaderPreferences> {
  const { mode, spread, images, footnotes, pageTurnAnimation, readingPaceWpm } = from;
  return {
    ...DEFAULT_PREFERENCES,
    mode,
    spread,
    images,
    footnotes,
    pageTurnAnimation,
    readingPaceWpm,
    ...PRESETS[id],
  };
}

let current: ReaderPreferences = { ...DEFAULT_READER_PREFERENCES };

/** This tab's preferences (memory only). */
export function loadPreferences(): ReaderPreferences {
  return { ...current };
}

export function savePreferences(p: ReaderPreferences): void {
  current = { ...p };
}
