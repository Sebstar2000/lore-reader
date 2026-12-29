// SPDX-License-Identifier: AGPL-3.0-only
// Streams an open file as a response's body and always closes it. A file left to the garbage collector ends
// the process: Node treats that as a fatal error, so one visitor leaving at the wrong moment would stop the
// server for everyone.
import type { FileHandle } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";
import type { Logger } from "../log/logger.ts";

/** How a stream says that the client left, which is not a failure. */
const clientLeft = new Set(["ERR_STREAM_PREMATURE_CLOSE", "ERR_STREAM_DESTROYED", "ECONNRESET", "EPIPE"]);

/**
 * Send `file`, whose headers are already set. Never rejects, so a caller need not wait for it: a disk that
 * fails to read or close the file is logged, and the response is cut off so that it cannot pass for whole.
 */
export async function sendOpenFile(file: FileHandle, res: ServerResponse, log: Logger): Promise<void> {
  try {
    // The client may have left while the file was opened. A stream piped to a response that has already
    // closed is never started or closed, so the file is closed here instead. Nothing can happen between
    // this check and the pipeline, which closes the file however it ends.
    if (res.destroyed || res.closed) await file.close();
    else await pipeline(file.createReadStream(), res);
  } catch (e) {
    res.destroy();
    const { code } = e as NodeJS.ErrnoException;
    if (!clientLeft.has(code ?? ""))
      log.error("could not send a file", { code: "server.file", reason: code, error: e });
  }
}
