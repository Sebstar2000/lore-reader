// SPDX-License-Identifier: AGPL-3.0-only
// Passwords (SRV-20, SRV-O3): Argon2id from Node's standard library, so there is no native dependency.
// The encoded hash names its algorithm and parameters (PHC string format), so the parameters, or the
// algorithm, can be upgraded on a user's next sign-in. Policy: at least 12 characters, at most 1024,
// not on the bundled common-password list, and no composition rules.
import { argon2, randomBytes, timingSafeEqual } from "node:crypto";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { problems } from "../http/problem.ts";

/** OWASP's Argon2id baseline: 19 MiB, 2 passes, 1 lane. */
export const argon2Params = { memory: 19_456, passes: 2, parallelism: 1, tagLength: 32 } as const;

export const minPasswordLength = 12;
export const maxPasswordLength = 1024;

/**
 * Password hashes run a few at a time. Each takes a thread of the pool that file reads and DNS also use, so a
 * flood of sign-ins must wait in line, and past a short line be told to come back, not slow everything down.
 */
export const maxHashesAtOnce = 2;
export const maxHashesWaiting = 40;
let running = 0;
const waiting: (() => void)[] = [];

async function derive(...args: Parameters<typeof deriveNow>): Promise<Buffer> {
  if (running >= maxHashesAtOnce) {
    if (waiting.length >= maxHashesWaiting) throw problems.busy();
    await new Promise<void>((resolve) => waiting.push(resolve)); // The finished hash hands its place over.
  } else running++;
  try {
    return await deriveNow(...args);
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

function deriveNow(
  password: string,
  salt: Buffer,
  p: { memory: number; passes: number; parallelism: number; tagLength: number },
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    argon2("argon2id", { message: password, nonce: salt, ...p }, (err, out) => (err ? reject(err) : resolve(out)));
  });
}

const b64 = (b: Buffer): string => b.toString("base64").replace(/=+$/, "");

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await derive(password, salt, argon2Params);
  const p = argon2Params;
  return `$argon2id$v=19$m=${p.memory},t=${p.passes},p=${p.parallelism}$${b64(salt)}$${b64(hash)}`;
}

const phc = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/;

export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  const m = phc.exec(encoded);
  if (!m) return false;
  const expected = Buffer.from(m[5]!, "base64");
  const actual = await derive(password, Buffer.from(m[4]!, "base64"), {
    memory: Number(m[1]),
    passes: Number(m[2]),
    parallelism: Number(m[3]),
    tagLength: expected.length,
  });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** True when the hash was made with other parameters than today's, so it is re-hashed at sign-in. */
export function needsRehash(encoded: string): boolean {
  const m = phc.exec(encoded);
  const p = argon2Params;
  return !m || Number(m[1]) !== p.memory || Number(m[2]) !== p.passes || Number(m[3]) !== p.parallelism;
}

/** A hash to verify against when the account does not exist, so the timing does not reveal it (SRV-21). */
let dummy: Promise<string> | undefined;
export function dummyHash(): Promise<string> {
  return (dummy ??= hashPassword(randomBytes(16).toString("hex")));
}

let common: Buffer | undefined;
function commonList(): Buffer {
  return (common ??= readFileSync(path.join(import.meta.dirname, "common-passwords.bin")));
}

/** Whether the password is on the bundled common-password list (see tools/passwords/build.ts). */
export function isCommonPassword(password: string): boolean {
  const list = commonList();
  const target = createHash("sha256").update(password.toLowerCase(), "utf8").digest().readUInt32BE(0);
  let lo = 0;
  let hi = list.length / 4 - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const v = list.readUInt32BE(mid * 4);
    if (v === target) return true;
    if (v < target) lo = mid + 1;
    else hi = mid - 1;
  }
  return false;
}

/** The policy problem with a new password, or undefined when it is acceptable. */
export function passwordProblem(password: unknown): "required" | "too-short" | "too-long" | "too-common" | undefined {
  if (typeof password !== "string" || password.length === 0) return "required";
  const length = [...password].length;
  if (length < minPasswordLength) return "too-short";
  if (length > maxPasswordLength) return "too-long";
  if (isCommonPassword(password)) return "too-common";
  return undefined;
}
