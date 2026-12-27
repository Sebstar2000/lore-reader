// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { PlaceWatch } from "./place.ts";

describe("whether the reader's place moved (B5)", { tags: ["unit"] }, () => {
  it("knows a turn back from reading on, by the end of the page on screen", () => {
    const p = new PlaceWatch();
    expect(p.turned({ movement: "open" }, 100)).toBeNull();
    expect(p.turned({ movement: "read" }, 200)).toBe("on");
    expect(p.turned({ movement: "read" }, 200)).toBeNull();
    expect(p.turned({ movement: "read" }, 100)).toBe("back");
    expect(p.turned({ movement: "jump", jumpSource: "toc" }, 50)).toBe("back");
  });

  it("does not take a page laid out again for a move", () => {
    const p = new PlaceWatch();
    p.turned({ movement: "open" }, 100);
    expect(p.turned({ movement: "reflow" }, 80)).toBeNull();
    expect(p.turned({ movement: "read" }, 80)).toBeNull();
    expect(p.turned({ movement: "read" }, 70)).toBe("back");
  });

  it("lets the reader look at a cited passage and return, but not read on from it with later words beside it", () => {
    const p = new PlaceWatch();
    p.turned({ movement: "open" }, 500);
    expect(p.turned({ movement: "jump", jumpSource: "citation" }, 100)).toBeNull();
    expect(p.turned({ movement: "reflow" }, 90)).toBeNull();
    expect(p.turned({ movement: "jump", jumpSource: "citation" }, 200)).toBeNull();
    expect(p.turned({ movement: "jump", jumpSource: "back" }, 90)).toBeNull();
    // The page may end a little earlier on the way back, laid out beside the panel.
    expect(p.turned({ movement: "jump", jumpSource: "back" }, 480)).toBeNull();
    expect(p.turned({ movement: "read" }, 500)).toBe("on");
    expect(p.turned({ movement: "jump", jumpSource: "citation" }, 100)).toBeNull();
    expect(p.turned({ movement: "read" }, 150)).toBe("back");
    // With nothing left to return from, going back is going back.
    expect(p.turned({ movement: "jump", jumpSource: "back" }, 100)).toBe("back");
  });

  it("goes back with the reading state: progress moved back, or the book started again", () => {
    const p = new PlaceWatch();
    expect(p.read(500, "a:1")).toBeNull();
    expect(p.read(600, "a:1")).toBe("on");
    expect(p.read(600, "a:1")).toBeNull();
    expect(p.read(300, "a:2")).toBe("back");
    expect(p.read(300, "b:2")).toBe("back");
  });
});
