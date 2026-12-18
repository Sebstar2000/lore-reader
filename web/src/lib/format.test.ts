// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  authorLine,
  coverAt,
  formatBytes,
  formatMoney,
  formatMoneyRange,
  isLocalAddress,
  rightsLine,
} from "./format.ts";
import { metadataEdits } from "./metadata-form.ts";

describe("display helpers", { tags: ["unit"] }, () => {
  it("formats sizes in decimal units", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1500)).toBe("1.5 kB");
    expect(formatBytes(2_500_000)).toBe("2.5 MB");
    expect(formatBytes(3_000_000_000)).toBe("3.0 GB");
  });

  it("names authors first, and others when there is no author", () => {
    expect(authorLine([])).toBe("");
    expect(authorLine([{ name: "Ann", role: "author" }])).toBe("Ann");
    expect(
      authorLine([
        { name: "Ann", role: "author" },
        { name: "Eve", role: "editor" },
        { name: "Ben", role: "author" },
        { name: "Cy", role: "author" },
      ]),
    ).toBe("Ann, Ben and Cy");
    expect(authorLine([{ name: "Eve", role: "editor" }])).toBe("Eve");
  });

  it("labels only public-domain books (C3)", () => {
    expect(rightsLine({ rights: { label: "user-supplied", source: null } as never })).toBeNull();
    expect(rightsLine({ rights: { label: "public-domain", source: null } as never })).toBe("Public domain");
    expect(rightsLine({ rights: { label: "public-domain", source: "Lore sample" } as never })).toBe(
      "Public domain · Lore sample",
    );
  });

  it("asks for a cover size whether or not the URL has a query", () => {
    expect(coverAt("/c/1", "small")).toBe("/c/1?size=small");
    expect(coverAt("/c/1?v=2", "large")).toBe("/c/1?v=2&size=large");
  });
});

describe("metadata form", { tags: ["unit"] }, () => {
  const current = {
    title: "A Title",
    subtitle: null,
    sortTitle: "Title, A",
    language: "en",
    description: null,
    publisher: null,
    originalPublished: null,
    editionDate: null,
    editionNote: null,
    subjects: ["Drama"],
    series: null,
    identifiers: [],
    workId: null,
    provenance: {},
    contributors: [{ name: "Ann", role: "author" as const }],
  };
  const form = (fields: Record<string, string>): FormData => {
    const f = new FormData();
    const base: Record<string, string> = {
      title: "A Title",
      language: "en",
      subjects: "Drama",
      contributorName0: "Ann",
      contributorRole0: "author",
      contributorName1: "",
      contributorRole1: "author",
    };
    for (const [k, v] of Object.entries({ ...base, ...fields })) f.set(k, v);
    return f;
  };

  it("sends nothing when nothing changed, so provenance stays", () => {
    expect(metadataEdits(form({}), current)).toEqual({});
  });

  it("sends only the changed fields, tidied", () => {
    expect(
      metadataEdits(
        form({
          title: "  A   New Title ",
          subtitle: "Sub",
          language: "",
          subjects: "Drama\nComedy, Farce\n",
          seriesName: "Plays",
          seriesIndex: "2",
          contributorName1: "Eve",
          contributorRole1: "editor",
        }),
        current,
      ),
    ).toEqual({
      title: "A New Title",
      subtitle: "Sub",
      language: null,
      subjects: ["Drama", "Comedy, Farce"],
      series: { name: "Plays", index: 2 },
      contributors: [
        { name: "Ann", role: "author" },
        { name: "Eve", role: "editor" },
      ],
    });
  });

  it("keeps the title when it is cleared, and removes a contributor whose name is cleared", () => {
    expect(metadataEdits(form({ title: " ", contributorName0: "" }), current)).toEqual({ contributors: [] });
  });
});

describe("money and provider addresses (M28a)", { tags: ["unit"] }, () => {
  it("keeps sub-cent amounts visible and formats ranges", () => {
    expect(formatMoney(3, "USD")).toBe("$3.00");
    expect(formatMoney(0.000123, "USD")).toBe("$0.00012");
    expect(formatMoney(0, "USD")).toBe("$0.00");
    expect(formatMoneyRange(0.36, 0.71, "USD")).toBe("$0.36 to $0.71");
    expect(formatMoneyRange(1, 1, "USD")).toBe("$1.00");
  });

  it("treats this machine and private networks as local, anything else as remote (D27)", () => {
    for (const u of [
      "http://localhost:1234/v1",
      "http://127.0.0.1:11434/v1",
      "http://[::1]:8080",
      "http://192.168.1.20:1234/v1",
      "http://10.0.0.5/v1",
      "http://172.20.1.1/v1",
      "http://studio.local:1234/v1",
    ])
      expect(isLocalAddress(u), u).toBe(true);
    for (const u of ["http://172.32.0.1/v1", "https://ai.example.org/v1", "not a url"])
      expect(isLocalAddress(u), u).toBe(false);
  });
});
