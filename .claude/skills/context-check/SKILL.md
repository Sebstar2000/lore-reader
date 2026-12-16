---
name: context-check
description: Triage a suspected spoiler or grounding problem in a Lore Reader answer by dumping exactly what the model was given (QA-40, BND-43). Use when an eval scenario or a reported answer mentions something the reader should not know yet, or cites the wrong passage.
---

<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Context check

The question is always: did the data contain it, or did the model improvise? Answer it from the trace, never by guessing.

1. Reproduce offline, with no model call: `pnpm evals context --scenario <id> --dump`. For a reported answer on an instance, an admin runs `POST /api/v1/admin/context/dry-run` with the book, position, mode, voice and question; for a real turn, read its trace with `GET /api/v1/context-traces/{traceId}` (owners see the input; admins see metadata only).
2. Read the breakdown: the boundary (kind and point), the budget line, then each layer's items with their ranges and flags. Every range must end at or before the boundary point unless the book is whole or the item is flagged `forward` under an open policy.
3. Search the dumped input for the leaked words.
   - **In the input**: a data leak. Note which item carried it (id and range). Check `context lint` in the breakdown: a future term that lint missed means the term index lacks it (add it through the facet's term contributions, or check exemptions); a stamp or citation past the point means an ingestion or layer bug. Write a failing deterministic test first.
   - **Not in the input**: parametric bleed (the model's memory). It belongs to screening (BND-27, BND-29a) and the judged boundary-safety rate, not to the context.
4. To see what a change does, `--save before.json`, change the code or template, then `--diff before.json`.
5. Never make a live model call to triage, and never paste book text from the dump into an issue or commit: refer to item ids and ranges.
