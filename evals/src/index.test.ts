// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { packageName } from "./index.ts";

describe("evals package", { tags: ["unit"] }, () => {
  it("is wired into the workspace test runner", () => {
    expect(packageName).toBe("@lore/evals");
  });
});
