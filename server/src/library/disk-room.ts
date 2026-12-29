// SPDX-License-Identifier: AGPL-3.0-only
// Shares out the free disk space (SRV-74): imports aim to leave a reserve free for what cannot wait: the
// database, its backups and small files. Asking the disk is not enough by itself, because several uploads
// can each see the same free space. So a writer claims room before it writes, and what is claimed and not
// yet written counts as taken. A file takes whole blocks of the disk, and an entry in a directory, so each
// one is counted at more than its length.

/** The free space on a disk, and the size of the blocks it gives to files. */
export interface DiskSpace {
  freeBytes: number;
  blockBytes: number;
}

/** One writer's claim. Release it when the writing has ended, however it ended. */
export interface DiskClaim {
  /**
   * Claim room up to `want` bytes in total for this writer, at least `min`, in at most `files` files (one if
   * not said). Returns the total it may now write, or null when the disk has no room for `min`.
   */
  extend(want: number, o?: { min?: number; files?: number }): Promise<number | null>;
  release(): void;
}

interface Claimed {
  bytes: number;
  /** What the files take beyond their length, held until release. */
  extra: number;
  written: () => number;
}

/** Directories a writer may make, each a block of its own. */
const DIRECTORIES = 4;

/** The most that `files` files can take beyond their length: the unused end of a last block, and a record each. */
const extraBytes = (files: number, blockBytes: number): number => (2 * files + DIRECTORIES) * blockBytes;

export class DiskRoom {
  private readonly space: () => Promise<DiskSpace>;
  private readonly reserve: number;
  private readonly claims = new Set<Claimed>();
  /** One claim is decided at a time, so two never count the same space. */
  private turn: Promise<unknown> = Promise.resolve();

  constructor(space: () => Promise<DiskSpace>, reserve: number) {
    this.space = space;
    this.reserve = reserve;
  }

  /** `written` says how much of the claim is on the disk already; without it, none is until release. */
  claim(written: () => number = () => 0): DiskClaim {
    const mine: Claimed = { bytes: 0, extra: 0, written };
    this.claims.add(mine);
    return {
      extend: (want, { min = want, files = 1 } = {}) => {
        const run = this.turn.then(() => this.decide(mine, want, min, files));
        this.turn = run.catch(() => undefined);
        return run;
      },
      release: () => void this.claims.delete(mine),
    };
  }

  private async decide(mine: Claimed, want: number, min: number, files: number): Promise<number | null> {
    // Counted before asking the disk: a write in between is then counted twice, never missed.
    let pending = 0;
    for (const c of this.claims) if (c !== mine) pending += Math.max(0, c.bytes - c.written()) + c.extra;
    const written = mine.written();
    const { freeBytes, blockBytes } = await this.space();
    const extra = extraBytes(files, blockBytes);
    const total = written + freeBytes - this.reserve - pending - extra;
    if (total < min) return null;
    mine.extra = extra;
    mine.bytes = Math.max(mine.bytes, Math.min(want, total));
    return mine.bytes;
  }
}
