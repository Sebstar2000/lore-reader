// SPDX-License-Identifier: AGPL-3.0-only
// The pseudo-locale and the message table's plural and number rules (WEB-54).
import { describe, expect, it } from "vitest";
import { messages, num, plural } from "./messages.ts";
import { pseudo, pseudoLocale } from "./pseudo.ts";

describe("message table rules (WEB-54)", { tags: ["unit"] }, () => {
  it("counts go through the locale's plural rules and numbers through its format", () => {
    expect(plural(1, { one: "# match", other: "# matches" })).toBe("1 match");
    expect(plural(1200, { one: "# match", other: "# matches" })).toBe("1,200 matches");
    expect(num(12345)).toBe("12,345");
    expect(messages.readerSearchCount(1, false)).toBe("1 match");
    expect(messages.readerTimeLeft(1)).toBe("1 minute left in section");
    expect(messages.readerTimeLeft(5)).toBe("5 minutes left in section");
    expect(messages.readerPercent(42)).toBe("42%");
  });

  it("the pseudo-locale brackets, accents and lengthens every string, keeping slots", () => {
    const p = pseudo("Note {label}");
    expect(p.startsWith("⟦") && p.endsWith("⟧")).toBe(true);
    expect(p).toContain("{label}");
    expect(p.length).toBeGreaterThanOrEqual(Math.ceil("Note {label}".length * 1.3));
    expect(pseudo("")).toBe("");
    const t = pseudoLocale({ a: "Close", f: (n: number) => `${n} left`, nested: { b: "Open" } });
    expect(t.a).toMatch(/^⟦Çlöšé·+⟧$/);
    expect(t.f(3)).toMatch(/^⟦3 léft·+⟧$/);
    expect(t.nested.b).toMatch(/^⟦/);
  });
});
