// SPDX-License-Identifier: AGPL-3.0-only
// Cursor pagination (SRV-61): `limit` (default 50, maximum 200) and an opaque `cursor` in; `items` and
// `nextCursor` out, over a stable order.
import { problems } from "./problem.ts";

export const pageLimits = { default: 50, max: 200 } as const;

export interface PageRequest<C> {
  limit: number;
  cursor: C | undefined;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export function encodeCursor(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

export function parsePageRequest<C>(query: URLSearchParams, isCursor: (v: unknown) => v is C): PageRequest<C> {
  const rawLimit = query.get("limit");
  let limit: number = pageLimits.default;
  if (rawLimit !== null) {
    if (!/^\d+$/.test(rawLimit) || Number(rawLimit) < 1 || Number(rawLimit) > pageLimits.max) {
      throw problems.validation([{ path: "limit", code: "out-of-range" }], `limit must be 1 to ${pageLimits.max}`);
    }
    limit = Number(rawLimit);
  }
  const rawCursor = query.get("cursor");
  let cursor: C | undefined;
  if (rawCursor !== null && rawCursor !== "") {
    let decoded: unknown;
    try {
      decoded = JSON.parse(Buffer.from(rawCursor, "base64url").toString("utf8"));
    } catch {
      decoded = undefined;
    }
    if (!isCursor(decoded)) throw problems.validation([{ path: "cursor", code: "invalid" }]);
    cursor = decoded;
  }
  return { limit, cursor };
}

/**
 * Page through an array sorted by a unique key, descending. The cursor is the last key served, so a page
 * stays correct when items before it are added or removed.
 */
export function pageOf<T>(all: T[], req: PageRequest<string>, key: (t: T) => string): Page<T> {
  const cursor = req.cursor;
  let start = 0;
  if (cursor !== undefined) {
    start = all.findIndex((t) => key(t) < cursor);
    if (start === -1) start = all.length;
  }
  const items = all.slice(start, start + req.limit);
  const more = start + req.limit < all.length;
  return { items, nextCursor: more && items.length > 0 ? encodeCursor(key(items[items.length - 1]!)) : null };
}
