// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import type { Config } from "../config/load.ts";
import { sourceCodeUrl } from "./system.ts";

const at = (url: string, revision?: string): string =>
  sourceCodeUrl({ source: { url, revision } } as unknown as Config);

describe("source code link (WEB-4)", { tags: ["unit"] }, () => {
  it("points at the exact revision when one is set, and never drops it", () => {
    expect(at("https://github.com/o/r")).toBe("https://github.com/o/r");
    expect(at("https://github.com/o/r/", "abc123")).toBe("https://github.com/o/r/tree/abc123");
    expect(at("https://codeberg.org/o/r", "abc123")).toBe("https://codeberg.org/o/r/tree/abc123");
    expect(at("https://git.example.org/o/r/src/commit/{revision}", "abc123")).toBe(
      "https://git.example.org/o/r/src/commit/abc123",
    );
    expect(at("https://git.example.org/o/r/src/commit/{revision}")).toBe("https://git.example.org/o/r/src/commit/HEAD");
    expect(at("https://git.example.org/o/r", "abc123")).toBe("https://git.example.org/o/r#abc123");
  });
});
