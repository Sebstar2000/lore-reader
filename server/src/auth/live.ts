// SPDX-License-Identifier: AGPL-3.0-only
// Open event streams by user and session. The guard runs once, when a request arrives, so a stream has to be
// ended when its session is: on sign-out, on revocation and when the account is disabled (SRV-24, SRV-I2).
import type { ServerResponse } from "node:http";
import { problems } from "../http/problem.ts";
import type { Principal } from "../http/router.ts";

/** Enough for many open tabs and devices; a script opening more is refused rather than given every socket. */
export const maxStreamsPerUser = 30;

interface Live {
  userId: string;
  sessionId: string | undefined;
  end: AbortController;
}

export class LiveStreams {
  private readonly open = new Set<Live>();

  /**
   * Register a stream; the signal fires when its session ends. Throws 429 past the per-user limit, so call it
   * before starting the work the stream shows. A client that has already left takes no place: its `close`
   * has passed, so nothing would free one.
   */
  add(principal: Extract<Principal, { kind: "user" }>, res: ServerResponse): AbortSignal {
    if (res.destroyed || res.closed) return AbortSignal.abort("gone");
    let count = 0;
    for (const s of this.open) if (s.userId === principal.userId) count++;
    if (count >= maxStreamsPerUser) throw problems.rateLimited(30);
    const live: Live = { userId: principal.userId, sessionId: principal.sessionId, end: new AbortController() };
    this.open.add(live);
    res.once("close", () => this.open.delete(live));
    return live.end.signal;
  }

  /** End the user's streams: those of one session, or all of them except one session's. */
  end(userId: string, which: { only: string } | { except: string | undefined }): void {
    for (const s of [...this.open]) {
      if (s.userId !== userId) continue;
      if ("only" in which ? s.sessionId !== which.only : which.except !== undefined && s.sessionId === which.except)
        continue;
      this.open.delete(s);
      s.end.abort("signed-out");
    }
  }
}
