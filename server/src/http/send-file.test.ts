// SPDX-License-Identifier: AGPL-3.0-only
// Files sent as responses: closed exactly once, and no disk fault escapes as a rejection nobody handles.
import type { FileHandle } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { PassThrough, Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { fixedClock } from "../determinism.ts";
import { createLogger } from "../log/logger.ts";
import { sendOpenFile } from "./send-file.ts";

const fault = (): Error => Object.assign(new Error("i/o error, read '/data/secret-name'"), { code: "EIO" });

function setup(o: { close?: () => Promise<void>; read?: () => Readable }) {
  const lines: string[] = [];
  const log = createLogger({
    level: "debug",
    clock: fixedClock("2026-01-01T00:00:00Z"),
    write: (l) => void lines.push(l),
  });
  const close = vi.fn(o.close ?? (() => Promise.resolve()));
  const createReadStream = vi.fn(o.read ?? (() => Readable.from([Buffer.from("text")])));
  const res = new PassThrough();
  return {
    lines,
    close,
    createReadStream,
    res,
    send: () =>
      sendOpenFile({ close, createReadStream } as unknown as FileHandle, res as unknown as ServerResponse, log),
  };
}

describe("sending an open file", { tags: ["unit", "deterministic"] }, () => {
  it("closes the file, and logs nothing, when the client has already left", async () => {
    const s = setup({});
    s.res.destroy();
    await s.send();
    expect([s.close.mock.calls.length, s.createReadStream.mock.calls.length, s.lines]).toEqual([1, 0, []]);
  });

  it("logs nothing when the client leaves half-way", async () => {
    const s = setup({ read: () => new Readable({ read: () => undefined }) });
    const sent = s.send();
    s.res.destroy();
    await sent;
    expect(s.lines).toEqual([]);
  });

  it("logs a disk that fails to close, read or open the stream, without the file's name, and never rejects", async () => {
    const left = setup({ close: () => Promise.reject(fault()) });
    left.res.destroy();
    const reading = setup({
      read: () =>
        new Readable({
          read() {
            this.destroy(fault());
          },
        }),
    });
    const opening = setup({
      read: () => {
        throw fault();
      },
    });
    for (const s of [left, reading, opening]) {
      await expect(s.send()).resolves.toBeUndefined();
      expect(s.res.destroyed).toBe(true);
      expect(s.lines).toHaveLength(1);
      expect(s.lines[0]).toContain("EIO");
      expect(s.lines[0]).not.toContain("secret-name");
    }
  });
});
