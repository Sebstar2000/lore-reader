// SPDX-License-Identifier: MPL-2.0
// Language tags and writing direction, shared by the engine and its hosts (ENG-39, WEB-54).

/** A BCP 47 language tag, loosely: subtags of letters and digits joined by hyphens. */
export const LANGUAGE_TAG = /^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$/;

/** Languages and scripts written right to left, for when `Intl.Locale` has no text info. */
const RTL = /^(ar|arc|ckb|dv|fa|he|iw|ks|ku|ps|sd|syr|ug|ur|yi)(-|$)|-(Arab|Hebr|Syrc|Thaa|Nkoo|Adlm|Rohg)(-|$)/i;

/**
 * The writing direction of a language tag, or undefined for none or an invalid tag. Nothing assumes left to
 * right: book content carries `dir` from its language.
 */
export function directionOf(lang: string | null | undefined): "ltr" | "rtl" | undefined {
  if (!lang || !LANGUAGE_TAG.test(lang)) return undefined;
  try {
    const loc = new Intl.Locale(lang) as Intl.Locale & {
      getTextInfo?: () => { direction?: string };
      textInfo?: { direction?: string };
    };
    const info = loc.getTextInfo?.() ?? loc.textInfo;
    if (info?.direction === "rtl" || info?.direction === "ltr") return info.direction;
  } catch {
    return undefined;
  }
  return RTL.test(lang) ? "rtl" : "ltr";
}
