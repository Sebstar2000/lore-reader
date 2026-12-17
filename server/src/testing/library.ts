// SPDX-License-Identifier: AGPL-3.0-only
// Import helpers for tests: upload a file over HTTP, wait for its conversion, read the record, confirm.
import path from "node:path";
import type { App } from "../app.ts";
import type { ImportRecordView } from "../library/imports.ts";
import { zipEpubDirectory } from "./zip.ts";

export const fixturesDir = path.resolve(import.meta.dirname, "../../../fixtures");

/** The QA-10 fixture books, zipped from their exploded directories. */
export function fixtureEpub(id: string): Buffer {
  return zipEpubDirectory(path.join(fixturesDir, "books", id, "epub"));
}

/** Responses in tests are loosely typed JSON, read by property path. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = any;

export interface Client {
  app: App;
  headers: Record<string, string>;
}

export async function api(
  c: Client,
  method: string,
  p: string,
  body?: unknown,
): Promise<{ status: number; json: Json }> {
  const res = await fetch(`http://127.0.0.1:${c.app.port()}${p}`, {
    method,
    headers: { ...c.headers, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : undefined };
}

/** Upload, then wait until conversion settles. Returns the HTTP status and the latest record. */
export async function upload(
  c: Client,
  bytes: Buffer,
  fileName: string,
  query: Record<string, string> = {},
): Promise<{ status: number; json: Json }> {
  const qs = new URLSearchParams({ fileName, ...query }).toString();
  const res = await fetch(`http://127.0.0.1:${c.app.port()}/api/v1/imports?${qs}`, {
    method: "POST",
    headers: { ...c.headers, "content-type": "application/octet-stream" },
    body: new Uint8Array(bytes),
  });
  const json = (await res.json()) as Json;
  if (res.status !== 202) return { status: res.status, json };
  await c.app.imports.idle();
  return { status: 202, json: (await api(c, "GET", `/api/v1/imports/${json.id}`)).json };
}

/** Upload and confirm with the proposed choices. Returns the confirmed record. */
export async function importBook(
  c: Client,
  bytes: Buffer,
  fileName: string,
  query: Record<string, string> = {},
): Promise<ImportRecordView> {
  const up = await upload(c, bytes, fileName, query);
  if (up.status !== 202 || up.json.status !== "awaiting-confirmation") {
    throw new Error(
      `import of ${fileName} did not reach confirmation: ${up.status} ${JSON.stringify(up.json).slice(0, 400)}`,
    );
  }
  const r = await api(c, "POST", `/api/v1/imports/${up.json.id}/confirm`, { revision: up.json.report.revision });
  if (r.status !== 200) throw new Error(`confirm failed: ${r.status} ${JSON.stringify(r.json)}`);
  return r.json as ImportRecordView;
}

/** The reading basis (pass and generation) a client would send now; the first-pass basis if none (SYNC-25a). */
export async function readingBasis(
  c: Client,
  userId: string,
  bookId: string,
): Promise<{ passId: string | null; generation: number }> {
  const r = await api(c, "GET", `/api/v1/books/${bookId}/reading?expectedOwner=${userId}`);
  if (r.status !== 200) return { passId: null, generation: 0 };
  return { passId: r.json.body.passId ?? null, generation: r.json.body.generation ?? 0 };
}
