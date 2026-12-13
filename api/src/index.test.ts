// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from "vitest";
import { packageName } from "./index.ts";

describe("api package", { tags: ["unit"] }, () => {
  it("is wired into the workspace test runner", () => {
    expect(packageName).toBe("@lore/api");
  });
});
