// SPDX-License-Identifier: AGPL-3.0-only
// Small display helpers shared by the library, book and admin pages.
import { directionOf } from "@lore/api";
import { dateLocale, locale, messages } from "#lib/messages.ts";
import type { Book, FieldProvenance } from "#lib/types.ts";

/**
 * `lang` and `dir` for book content shown in the app, such as a title, from the book's language (WEB-54).
 * Nothing for an unknown or invalid language, so the text inherits the page's.
 */
export function bookLang(language: string | null | undefined): { lang?: string; dir?: "ltr" | "rtl" } {
  const dir = directionOf(language);
  return dir ? { lang: language!, dir } : {};
}

/** "1.5 MB": decimal units, one decimal place above a kilobyte. */
export function formatBytes(n: number): string {
  if (n < 1000) return `${n} B`;
  const units = ["kB", "MB", "GB", "TB"];
  let v = n / 1000;
  let i = 0;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  return `${v.toFixed(1)} ${units[i]}`;
}

/** Authors first, by name, as one line: "Ann Example and Ben Sample". */
export function authorLine(contributors: { name: string; role: string }[]): string {
  const authors = contributors.filter((c) => c.role === "author").map((c) => c.name);
  const names = authors.length ? authors : contributors.map((c) => c.name);
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** Where a metadata field came from, in a few words (LIB-31). */
export function provenanceLabel(p: FieldProvenance | undefined): string {
  switch (p?.kind) {
    case "source":
      return messages.fromFile;
    case "importer":
      return messages.fromImporter;
    case "detected":
      return messages.detected;
    case "edited":
      return messages.edited;
    default:
      return "";
  }
}

/** The rights line on a card: only public-domain books carry one (C3, WEB-13). */
export function rightsLine(book: Pick<Book, "rights">): string | null {
  if (book.rights.label !== "public-domain") return null;
  return book.rights.source ? messages.publicDomainFrom(book.rights.source) : messages.publicDomain;
}

/** A cover URL at a size (the book's cover URL already carries its version). */
export function coverAt(url: string, size: "small" | "medium" | "large"): string {
  return `${url}${url.includes("?") ? "&" : "?"}size=${size}`;
}

export function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(dateLocale, { day: "numeric", month: "short", year: "numeric" });
}

/**
 * An amount of money in the UI locale ("US$0.42"). Amounts under a cent keep up to four decimals, so a
 * test call or one embedding batch does not read as free.
 */
export function formatMoney(amount: number, currency: string): string {
  const small = amount !== 0 && Math.abs(amount) < 0.01;
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency,
      currencyDisplay: "symbol",
      ...(small ? { maximumSignificantDigits: 2 } : {}),
    }).format(amount);
  } catch {
    return `${amount} ${currency}`;
  }
}

/** "1.2 to 3.4 USD"-style ranges, through the same money format. */
export function formatMoneyRange(low: number, high: number, currency: string): string {
  return low === high
    ? formatMoney(low, currency)
    : messages.range(formatMoney(low, currency), formatMoney(high, currency));
}

/**
 * Whether a provider's address is on this machine or the household network, where book text does not
 * leave the house (D27: the full-text notice is not shown for local models).
 */
export function isLocalAddress(baseUrl: string): boolean {
  let h: string;
  try {
    h = new URL(baseUrl).hostname.replace(/^\[|\]$/g, "").toLowerCase();
  } catch {
    return false;
  }
  if (h === "localhost" || h.endsWith(".local") || h === "::1" || /^127\./.test(h)) return true;
  if (/^10\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  return /^f[cd][0-9a-f]{2}:/.test(h);
}
