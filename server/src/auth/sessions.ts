// SPDX-License-Identifier: AGPL-3.0-only
// Sessions (SRV-22 to SRV-24, SRV-I2). A session is a 256-bit random token stored only as a hash, with an
// idle expiry and an absolute expiry. Browsers carry it in a host-only, HttpOnly, SameSite=Lax cookie
// (Secure on https); native apps send a device session as a bearer token (device sign-in arrives in M30).
// Role, status and session validity are read from the database on every request, never from the token.
import type { IncomingMessage } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import type { Config } from "../config/load.ts";
import { derive } from "../config/validate.ts";
import { uuid7, type Clock, type Ids } from "../determinism.ts";
import type { Principal } from "../http/router.ts";
import type { Role } from "../accounts/users.ts";
import { LiveStreams } from "./live.ts";
import { hashToken, newToken } from "./tokens.ts";

export type SessionKind = "cookie" | "device";

const day = 24 * 3600 * 1000;
/** last_seen_at (and the sliding idle expiry) is written at most this often per session. */
const touchEveryMs = 60_000;

export interface SessionView {
  id: string;
  kind: SessionKind;
  deviceName: string | null;
  createdAt: string;
  lastSeenAt: string;
  current: boolean;
}

export class Sessions {
  private readonly db: DatabaseSync;
  private readonly clock: Clock;
  private readonly ids: Ids;
  private readonly config: Config;
  /** Open streams, ended with the session they were opened under. */
  readonly streams = new LiveStreams();
  readonly cookieName: string;
  private readonly secure: boolean;

  constructor(db: DatabaseSync, clock: Clock, ids: Ids, config: Config) {
    this.db = db;
    this.clock = clock;
    this.ids = ids;
    this.config = config;
    this.secure = derive(config).cookieSecure;
    // The __Host- prefix makes browsers enforce host-only, Path=/ and Secure.
    this.cookieName = this.secure ? "__Host-lore_session" : "lore_session";
  }

  private lifetimes(kind: SessionKind): { idle: number; max: number } {
    const s = this.config.sessions;
    return kind === "cookie"
      ? { idle: s.cookieIdleDays * day, max: s.cookieMaxDays * day }
      : { idle: s.deviceIdleDays * day, max: s.deviceMaxDays * day };
  }

  /** Start a session; the token is returned once and never stored. */
  create(userId: string, kind: SessionKind, deviceName: string | null = null): { id: string; token: string } {
    const now = this.clock.now();
    const { idle, max } = this.lifetimes(kind);
    const id = uuid7(this.ids, now);
    const token = newToken(this.ids);
    this.db
      .prepare(
        `INSERT INTO sessions (id, user_id, kind, token_hash, device_name, created_at, last_seen_at, idle_expires_at, absolute_expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        userId,
        kind,
        hashToken(token),
        deviceName,
        now.toISOString(),
        now.toISOString(),
        new Date(now.getTime() + idle).toISOString(),
        new Date(now.getTime() + max).toISOString(),
      );
    this.db.prepare(`UPDATE users SET last_seen_at = ? WHERE id = ?`).run(now.toISOString(), userId);
    return { id, token };
  }

  /** Who is calling: a bearer device session, else the session cookie. Null when neither is valid. */
  authenticate(req: IncomingMessage): Principal | null {
    const bearer = bearerToken(req);
    if (bearer !== undefined) return this.lookup(bearer, "device");
    const cookie = readCookie(req, this.cookieName);
    return cookie === undefined ? null : this.lookup(cookie, "cookie");
  }

  private lookup(token: string, kind: SessionKind): Principal | null {
    const now = this.clock.now();
    const at = now.toISOString();
    const row = this.db
      .prepare(
        `SELECT s.id, s.user_id, s.last_seen_at, s.absolute_expires_at, u.role
         FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.kind = ? AND s.revoked_at IS NULL
           AND s.idle_expires_at > ? AND s.absolute_expires_at > ? AND u.status = 'active'`,
      )
      .get(hashToken(token), kind, at, at) as
      { id: string; user_id: string; last_seen_at: string; absolute_expires_at: string; role: Role } | undefined;
    if (!row) return null;
    if (now.getTime() - Date.parse(row.last_seen_at) >= touchEveryMs) {
      const idle = new Date(Math.min(now.getTime() + this.lifetimes(kind).idle, Date.parse(row.absolute_expires_at)));
      this.db
        .prepare(`UPDATE sessions SET last_seen_at = ?, idle_expires_at = ? WHERE id = ?`)
        .run(at, idle.toISOString(), row.id);
      this.db.prepare(`UPDATE users SET last_seen_at = ? WHERE id = ?`).run(at, row.user_id);
    }
    return { kind: "user", userId: row.user_id, role: row.role, sessionId: row.id, via: kind };
  }

  list(userId: string, currentId: string | undefined): SessionView[] {
    const at = this.clock.now().toISOString();
    const rows = this.db
      .prepare(
        `SELECT id, kind, device_name, created_at, last_seen_at FROM sessions
         WHERE user_id = ? AND revoked_at IS NULL AND idle_expires_at > ? AND absolute_expires_at > ?
         ORDER BY last_seen_at DESC, id`,
      )
      .all(userId, at, at) as {
      id: string;
      kind: SessionKind;
      device_name: string | null;
      created_at: string;
      last_seen_at: string;
    }[];
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      deviceName: r.device_name,
      createdAt: r.created_at,
      lastSeenAt: r.last_seen_at,
      current: r.id === currentId,
    }));
  }

  /** Whether the session has not been ended (expiry is checked by `authenticate`). */
  isLive(sessionId: string): boolean {
    return this.db.prepare(`SELECT 1 FROM sessions WHERE id = ? AND revoked_at IS NULL`).get(sessionId) !== undefined;
  }

  kindOf(sessionId: string): SessionKind | undefined {
    return (
      this.db.prepare(`SELECT kind FROM sessions WHERE id = ?`).get(sessionId) as { kind: SessionKind } | undefined
    )?.kind;
  }

  /** Revoke one of the user's sessions. False when it is not theirs or already ended. */
  revoke(userId: string, sessionId: string): boolean {
    const ended =
      this.db
        .prepare(`UPDATE sessions SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL`)
        .run(this.clock.now().toISOString(), sessionId, userId).changes > 0;
    if (ended) this.streams.end(userId, { only: sessionId });
    return ended;
  }

  /** Revoke every session of the user except `keepId` (all of them when it is undefined). */
  revokeAll(userId: string, keepId?: string): number {
    const ended = Number(
      this.db
        .prepare(`UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL AND id IS NOT ?`)
        .run(this.clock.now().toISOString(), userId, keepId ?? null).changes,
    );
    this.streams.end(userId, { except: keepId });
    return ended;
  }

  /** Delete expired and revoked sessions (run on a timer, SRV-22). */
  purge(): number {
    const at = this.clock.now().toISOString();
    const expired = this.db
      .prepare(
        `SELECT id, user_id FROM sessions
         WHERE revoked_at IS NULL AND (idle_expires_at <= ? OR absolute_expires_at <= ?)`,
      )
      .all(at, at) as { id: string; user_id: string }[];
    for (const s of expired) this.streams.end(s.user_id, { only: s.id });
    return Number(
      this.db
        .prepare(
          `DELETE FROM sessions WHERE revoked_at IS NOT NULL OR idle_expires_at <= ? OR absolute_expires_at <= ?`,
        )
        .run(at, at).changes,
    );
  }

  /** The Set-Cookie header value that stores a new cookie session. */
  setCookie(token: string): string {
    const maxAge = Math.floor(this.lifetimes("cookie").max / 1000);
    return `${this.cookieName}=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${this.secure ? "; Secure" : ""}`;
  }

  clearCookie(): string {
    return `${this.cookieName}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${this.secure ? "; Secure" : ""}`;
  }
}

/** The bearer token from `Authorization: Bearer <token>`, or undefined. */
export function bearerToken(req: IncomingMessage): string | undefined {
  const h = req.headers.authorization;
  if (typeof h !== "string") return undefined;
  const m = /^Bearer\s+(\S+)\s*$/i.exec(h);
  return m ? m[1] : "";
}

export function readCookie(req: IncomingMessage, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}
