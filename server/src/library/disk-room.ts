// SPDX-License-Identifier: AGPL-3.0-only
// Shares out the free disk space (SRV-74): imports never take it below a reserve, which is left for what
// cannot wait: the database, its backups and small files. Asking the disk is not enough by itself, because
// several uploads can each see the same free space. So a writer claims room before it writes, and what is
// claimed and not yet written counts as taken.

/** One writer's claim. Release it when the writing has ended, however it ended. */
export interface DiskClaim {
  /**
   * Claim room up to `want` bytes in total for this writer, at least `min`. Returns the total it may now
   * write, or null when the disk has no room for `min`.
   */
  extend(want: number, min?: number): Promise<number | null>;
  release(): void;
}

interface Claimed {
  bytes: number;
  written: () => number;
}

export class DiskRoom {
  private readonly free: () => Promise<number>;
  private readonly reserve: number;
  private readonly claims = new Set<Claimed>();
  /** One claim is decided at a time, so two never count the same space. */
  private turn: Promise<unknown> = Promise.resolve();

  constructor(free: () => Promise<number>, reserve: number) {
    this.free = free;
    this.reserve = reserve;
  }

  /** `written` says how much of the claim is on the disk already; without it, none is until release. */
  claim(written: () => number = () => 0): DiskClaim {
    const mine: Claimed = { bytes: 0, written };
    this.claims.add(mine);
    return {
      extend: (want, min = want) => {
        const run = this.turn.then(() => this.decide(mine, want, min));
        this.turn = run.catch(() => undefined);
        return run;
      },
      release: () => void this.claims.delete(mine),
    };
  }

  private async decide(mine: Claimed, want: number, min: number): Promise<number | null> {
    // Counted before asking the disk: a write in between is then counted twice, never missed.
    let pending = 0;
    for (const c of this.claims) if (c !== mine) pending += Math.max(0, c.bytes - c.written());
    const written = mine.written();
    const total = written + (await this.free()) - this.reserve - pending;
    if (total < min) return null;
    mine.bytes = Math.max(mine.bytes, Math.min(want, total));
    return mine.bytes;
  }
}
