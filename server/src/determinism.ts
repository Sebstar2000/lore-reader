// SPDX-License-Identifier: AGPL-3.0-only
// Injectable clock and randomness (QA-7). Production code takes these from the app context;
// tests pass fixed or seeded versions so every run is reproducible.
import { randomBytes } from "node:crypto";

export interface Clock {
  now(): Date;
}

export interface Ids {
  /** `bytes` random bytes as lowercase hex. */
  hex(bytes: number): string;
}

export const systemClock: Clock = { now: () => new Date() };

export const randomIds: Ids = { hex: (bytes) => randomBytes(bytes).toString("hex") };

/** A clock that only moves when told to. */
export function fixedClock(start: Date | string): Clock & { advance(ms: number): void; set(d: Date | string): void } {
  let t = new Date(start).getTime();
  return {
    now: () => new Date(t),
    advance: (ms) => {
      t += ms;
    },
    set: (d) => {
      t = new Date(d).getTime();
    },
  };
}

/** Deterministic ids from a 32-bit seed (mulberry32). */
export function seededIds(seed: number): Ids {
  let s = seed >>> 0;
  const next = (): number => {
    s = (s + 0x6d2b79f5) >>> 0;
    let x = s;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return (x ^ (x >>> 14)) >>> 0;
  };
  return {
    hex: (bytes) => {
      let out = "";
      for (let i = 0; i < bytes; i++) out += (next() & 0xff).toString(16).padStart(2, "0");
      return out;
    },
  };
}

/** A UUIDv7 (RFC 9562): 48-bit Unix milliseconds, then random bits. The id form the data model uses. */
export function uuid7(ids: Ids, now: Date): string {
  const ts = now.getTime().toString(16).padStart(12, "0").slice(-12);
  const r = ids.hex(10);
  const variant = ((parseInt(r[3]!, 16) & 0x3) | 0x8).toString(16);
  return `${ts.slice(0, 8)}-${ts.slice(8, 12)}-7${r.slice(0, 3)}-${variant}${r.slice(4, 7)}-${r.slice(7, 19)}`;
}
