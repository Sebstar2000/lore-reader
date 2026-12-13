// SPDX-License-Identifier: AGPL-3.0-only
// Token counting (AI-15). The bundled embedding model counts exactly with its own tokenizer. Hosted and
// local chat models have no bundled tokenizer yet, so their counts are a conservative estimate, flagged
// as one: characters divided by a characters-per-token ratio, plus a safety margin. The ratio starts at
// 3.0 (below the usual 3.5 to 4.5 for English prose, so it overcounts) and is calibrated per model from
// the input token counts providers report, never going above 4.5.
import type { DatabaseSync } from "node:sqlite";
import type { Part } from "./types.ts";

const defaultCharsPerToken = 3.0;
const maxCharsPerToken = 4.5;
/** Margin over the estimate, and per-part overhead for message framing. */
const margin = 1.1;
const perPartTokens = 8;
/** Calibrate only once this much text has been seen. */
const minCalibrationChars = 20_000;

export function partsChars(parts: Part[]): number {
  return parts.reduce((n, p) => n + p.text.length, 0);
}

export class TokenCounter {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  charsPerToken(modelId: string): number {
    const r = this.db.prepare(`SELECT chars, tokens FROM token_calibration WHERE model_id = ?`).get(modelId) as
      { chars: number; tokens: number } | undefined;
    if (!r || r.chars < minCalibrationChars || r.tokens === 0) return defaultCharsPerToken;
    return Math.min(maxCharsPerToken, r.chars / r.tokens);
  }

  estimate(modelId: string, parts: Part[]): number {
    const raw = partsChars(parts) / this.charsPerToken(modelId) + parts.length * perPartTokens;
    return Math.ceil(raw * margin);
  }

  /** Learn from a provider-reported count (exact usage only). */
  calibrate(modelId: string, chars: number, tokens: number): void {
    if (chars <= 0 || tokens <= 0) return;
    this.db
      .prepare(
        `INSERT INTO token_calibration (model_id, chars, tokens) VALUES (?, ?, ?)
         ON CONFLICT (model_id) DO UPDATE SET chars = chars + excluded.chars, tokens = tokens + excluded.tokens`,
      )
      .run(modelId, chars, tokens);
  }
}
