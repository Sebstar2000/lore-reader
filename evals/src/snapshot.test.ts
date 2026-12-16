// SPDX-License-Identifier: AGPL-3.0-only
// Context snapshots (QA-38) are committed and current: a change to what the model is given shows up as
// a diff in the pull request. Regenerate with `pnpm evals snapshot --update`.
import { writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { dirs, repoTree } from "./paths.ts";
import { checkSnapshots } from "./snapshot.ts";
import { tempTree } from "./testing.ts";

let cleanup: (() => void) | undefined;
afterEach(() => cleanup?.());

describe("context snapshots (QA-38)", { tags: ["deterministic"] }, () => {
  it("match the committed snapshot of every scenario", async () => {
    const d = await checkSnapshots(repoTree);
    expect(d, "run `pnpm evals snapshot --update` and review the diff").toEqual({
      changed: [],
      missing: [],
      stale: [],
    });
  });

  it("show a template change as a changed snapshot", async () => {
    const t = tempTree();
    cleanup = t.cleanup;
    writeFileSync(path.join(dirs(t).prompts, "voice-book.md"), "You speak as the book, briefly.\n");
    const d = await checkSnapshots(t);
    expect(d.changed).toContain("story.haske-other-name");
    expect(d.changed).not.toContain("meditations.silence");
  });
});
