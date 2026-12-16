// SPDX-License-Identifier: MPL-2.0
// English spoken-text rules (audio AUD-7, D07): numbers, years, ordinals, roman numerals in headings,
// currency and common abbreviations. Each rule turns one source token into spoken words; the speech-unit
// builder maps those words back to the token's canonical range (AUD-6), so canonical text never changes.

const ONES = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const SCALES: [number, string][] = [
  [1e12, "trillion"],
  [1e9, "billion"],
  [1e6, "million"],
  [1e3, "thousand"],
];

function underHundred(n: number): string {
  if (n < 20) return ONES[n]!;
  const t = TENS[Math.floor(n / 10)]!;
  return n % 10 ? `${t}-${ONES[n % 10]}` : t;
}

function underThousand(n: number): string {
  const h = Math.floor(n / 100);
  const r = n % 100;
  if (!h) return underHundred(r);
  return r ? `${ONES[h]} hundred and ${underHundred(r)}` : `${ONES[h]} hundred`;
}

/** A whole number in words: 1846 → "one thousand eight hundred and forty-six". */
export function cardinal(n: number): string {
  if (!Number.isSafeInteger(n) || n < 0) return String(n);
  if (n < 1000) return underThousand(n);
  const parts: string[] = [];
  let rest = n;
  for (const [size, name] of SCALES) {
    if (rest >= size) {
      parts.push(`${cardinal(Math.floor(rest / size))} ${name}`);
      rest %= size;
    }
  }
  if (rest) parts.push(rest < 100 ? `and ${underHundred(rest)}` : underThousand(rest));
  return parts.join(" ");
}

const ORDINAL_WORDS: Record<string, string> = {
  one: "first",
  two: "second",
  three: "third",
  five: "fifth",
  eight: "eighth",
  nine: "ninth",
  twelve: "twelfth",
};

/** 21 → "twenty-first". */
export function ordinal(n: number): string {
  const words = cardinal(n);
  return words.replace(/([a-z]+)$/, (w) => {
    if (ORDINAL_WORDS[w]) return ORDINAL_WORDS[w];
    if (w.endsWith("y")) return `${w.slice(0, -1)}ieth`;
    return `${w}th`;
  });
}

/** A year as it is said: 1846 → "eighteen forty-six", 1900 → "nineteen hundred", 2005 → "two thousand and five". */
export function year(n: number): string {
  if (n >= 2000 && n < 2010) return cardinal(n);
  if (n % 1000 === 0) return cardinal(n);
  const hi = Math.floor(n / 100);
  const lo = n % 100;
  if (lo === 0) return `${underHundred(hi)} hundred`;
  return `${underHundred(hi)} ${lo < 10 ? `oh ${ONES[lo]}` : underHundred(lo)}`;
}

const ROMAN: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };

/** The value of a well-formed roman numeral (upper case), or null. */
export function roman(s: string): number | null {
  if (!/^M{0,3}(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})$/.test(s) || !s) return null;
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const v = ROMAN[s[i]!]!;
    const next = ROMAN[s[i + 1] ?? ""] ?? 0;
    n += v < next ? -v : v;
  }
  return n;
}

/** Words that announce a numbered division, so a roman numeral after them is read as a number. */
const DIVISIONS =
  /^(chapter|book|part|section|canto|act|scene|volume|vol|letter|stave|psalm|essay|lecture|sonnet|ode|elegy|no)$/i;

/**
 * Abbreviations said in full, so a full stop after them never ends a sentence. Keyed by the token without
 * its full stop, case-sensitive where case matters ("No." before a number only).
 */
const ABBREVIATIONS: Record<string, string> = {
  Mr: "Mister",
  Mrs: "Missus",
  Messrs: "Messieurs",
  Dr: "Doctor",
  St: "Saint",
  Capt: "Captain",
  Col: "Colonel",
  Gen: "General",
  Lt: "Lieutenant",
  Sgt: "Sergeant",
  Rev: "Reverend",
  Prof: "Professor",
  Hon: "Honourable",
  Esq: "Esquire",
  Jr: "Junior",
  Sr: "Senior",
  vs: "versus",
  viz: "namely",
  etc: "et cetera",
  cf: "compare",
  "i.e": "that is",
  "e.g": "for example",
};

/** What the speech-unit builder asks of a language module. */
export interface SpokenRules {
  /** Spoken words for one token, or null to speak it as written. `next` is the following word token. */
  expand(
    token: string,
    context: { heading: boolean; previous?: string | undefined; next?: string | undefined },
  ): {
    spoken: string;
    /** The token's full stop belongs to the abbreviation, not to a sentence end. */
    eatsStop?: boolean;
  } | null;
}

const CURRENCY: Record<string, [string, string]> = {
  "£": ["pound", "pounds"],
  $: ["dollar", "dollars"],
  "€": ["euro", "euros"],
};

function numberWords(digits: string): string {
  const [whole, frac] = digits.replace(/,/g, "").split(".");
  const w = cardinal(Number(whole));
  if (!frac) return w;
  return `${w} point ${[...frac].map((d) => ONES[Number(d)]).join(" ")}`;
}

export const en: SpokenRules = {
  expand(token, { heading, previous, next }) {
    // Abbreviations: the builder hands the token with its full stop when one follows.
    const bare = token.endsWith(".") ? token.slice(0, -1) : null;
    if (bare !== null) {
      const full = ABBREVIATIONS[bare];
      // "St." is "Saint" only before a name; "No." is "number" only before a figure.
      if (full && (bare !== "St" || /^[A-Z]/.test(next ?? ""))) return { spoken: full, eatsStop: true };
      if ((bare === "No" || bare === "no") && /^\d/.test(next ?? "")) return { spoken: "number", eatsStop: true };
      return null;
    }
    // Currency: £5, $3.50.
    const money = /^([£$€])(\d[\d,]*)(?:\.(\d\d))?$/.exec(token);
    if (money) {
      const [, sym, whole, cents] = money;
      const n = Number(whole!.replace(/,/g, ""));
      const [one, many] = CURRENCY[sym!]!;
      const main = `${cardinal(n)} ${n === 1 ? one : many}`;
      if (!cents || cents === "00") return { spoken: main };
      const c = Number(cents);
      return { spoken: `${main} ${cardinal(c)} ${sym === "£" ? "pence" : c === 1 ? "cent" : "cents"}` };
    }
    // Ordinals: 1st, 22nd, 103rd, 4th.
    const ord = /^(\d+)(st|nd|rd|th)$/i.exec(token);
    if (ord) return { spoken: ordinal(Number(ord[1])) };
    // Years: four figures from 1100 to 2099, written without a comma.
    if (/^\d{4}$/.test(token)) {
      const n = Number(token);
      if (n >= 1100 && n < 2100) return { spoken: year(n) };
    }
    // Other numbers, with thousands separators and decimals.
    if (/^\d{1,3}(,\d{3})+(\.\d+)?$|^\d+(\.\d+)?$/.test(token)) return { spoken: numberWords(token) };
    // Roman numerals in headings: alone, or after a word that names a division ("Chapter IV").
    if (heading && /^[IVXLCDM]+$/.test(token)) {
      const n = roman(token);
      if (n !== null && (previous === undefined || DIVISIONS.test(previous))) return { spoken: cardinal(n) };
    }
    // Words in capitals are read as words, not spelt out (AUD-7); a single capital ("I", "A") is a word.
    if (token.length > 1 && /^\p{Lu}[\p{Lu}'’-]*$/u.test(token) && !/^[IVXLCDM]+$/.test(token)) {
      return { spoken: token[0] + token.slice(1).toLowerCase() };
    }
    return null;
  },
};
