// SPDX-License-Identifier: AGPL-3.0-only
// Streams an open file as a response's body and always closes it. A file left to the garbage collector ends
// the process: Node treats that as a fatal error, so one visitor leaving at the wrong moment would stop the
// server for everyone.
import type { FileHandle } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";

/** Send `file`, whose headers are already set. Never rejects: a client that leaves is not a failure. */
export async function sendOpenFile(file: FileHandle, res: ServerResponse): Promise<void> {
  // The client may have left while the file was opened. A stream piped to a response that has already closed
  // is never started or closed, so the file is closed here instead. Nothing can happen between this check
  // and the pipeline, which closes the file however it ends.
  if (res.destroyed || res.closed) return file.close();
  await pipeline(file.createReadStream(), res).catch(() => res.destroy());
}
