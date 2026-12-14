// SPDX-License-Identifier: AGPL-3.0-only
// The harness's typed errors (quality-and-evals §6.2). Each names what went wrong and never carries a
// key, a prompt or an answer.

export const harnessErrorCodes = [
  "BudgetExceeded",
  "CassetteMiss",
  "NonDisposablePath",
  "FixtureVersionMismatch",
  "ScenarioInvalid",
  "BaselineIncompatible",
  "SameFamilyJudge",
  "JudgeUncalibrated",
  "NotLive",
  "LiveRefused",
] as const;
export type HarnessErrorCode = (typeof harnessErrorCodes)[number];

export class HarnessError extends Error {
  readonly code: HarnessErrorCode;

  constructor(code: HarnessErrorCode, message: string) {
    super(message);
    this.name = "HarnessError";
    this.code = code;
  }
}

export function isHarnessError(e: unknown, code?: HarnessErrorCode): e is HarnessError {
  return e instanceof HarnessError && (code === undefined || e.code === code);
}
