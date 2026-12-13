// SPDX-License-Identifier: AGPL-3.0-only
// Tokens (SRV-72): 256 random bits, shown once, stored only as a SHA-256 hash. Lookups go by hash, so
// the stored value never meets the presented token in a comparison; direct comparisons use
// timingSafeEqual.
import { createHash, timingSafeEqual } from "node:crypto";
import type { Ids } from "../determinism.ts";

/** A new token: 32 random bytes, base64url (43 characters). */
export function newToken(ids: Ids): string {
  return Buffer.from(ids.hex(32), "hex").toString("base64url");
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Constant-time string comparison (by hash, so lengths never leak). */
export function sameSecret(a: string, b: string): boolean {
  return timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());
}
