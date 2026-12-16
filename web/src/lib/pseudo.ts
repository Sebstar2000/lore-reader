// SPDX-License-Identifier: AGPL-3.0-only
// The pseudo-locale (WEB-54, web-app §10 item 10): every UI string accented, bracketed and made about 30
// percent longer, so a pseudo-locale build shows any string that skipped the message table (it has no
// brackets) and any layout that clips longer translations.

const ACCENTS: Record<string, string> = {
  a: "á",
  e: "é",
  i: "í",
  o: "ö",
  u: "ü",
  y: "ý",
  c: "ç",
  n: "ñ",
  s: "š",
  z: "ž",
  A: "Á",
  E: "É",
  I: "Í",
  O: "Ö",
  U: "Ü",
  Y: "Ý",
  C: "Ç",
  N: "Ñ",
  S: "Š",
  Z: "Ž",
};

/** Opening and closing marks around every pseudo-localised string. */
export const PSEUDO_OPEN = "⟦";
export const PSEUDO_CLOSE = "⟧";

/** One string in the pseudo-locale: accented, padded by 30 percent, bracketed. `{label}` slots are kept. */
export function pseudo(text: string): string {
  if (!text.trim() || text.startsWith(PSEUDO_OPEN)) return text;
  const accented = text.replace(/\{[a-z]+\}|[A-Za-z]/g, (m) => (m.length > 1 ? m : (ACCENTS[m] ?? m)));
  const pad = "·".repeat(Math.ceil(text.length * 0.3));
  return `${PSEUDO_OPEN}${accented}${pad}${PSEUDO_CLOSE}`;
}

/** A whole message table in the pseudo-locale: strings, functions' results and nested tables. */
export function pseudoLocale<T>(table: T): T {
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return pseudo(v);
    if (typeof v === "function") {
      return (...args: unknown[]) => {
        const out = (v as (...a: unknown[]) => unknown)(...args);
        return typeof out === "string" ? pseudo(out) : out;
      };
    }
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(table) as T;
}
