# D28: Support checks run once per window and quote their evidence

Status: **confirmed by the owner** (2026-12-21, choosing between three ways to batch support checks after the M21 Meditations estimate).

## Context
Every checked fact went to the verifier with only its citations and the text before them, and candidates shared a call only when they had the same stamp (review A3, ING-25). Almost every fact has its own stamp, so the check became one call per fact: about 900 of the 995 calls planned for *Meditations*, and about 1,050 calls per 100,000 words of a novel. The extraction calls themselves were under a tenth of the run.

Rounding stamps up to stretches of a few hundred words would keep the old guarantee, but it saves calls only when stretches run across units: a reader who jumps to one entry of *Meditations* would then miss that entry's facts until they read on.

## Decision
- **One check per window.** The verifier reads the window the extractor read (plus some preceding text as context) and judges all of that window's candidates in one call, or in a few bounded calls when there are many.
- **Quoted evidence.** A "supported" verdict must quote, by block handle and exact substring, every piece of the window it rests on. Quotes are resolved on the server: a verdict with no quote, or with a quote that does not resolve, counts as unsupported.
- **The stamp follows the evidence.** When the latest quote ends after the fact's stamp, the stamp moves there and the quoted text joins the fact's citations. A `knownBy` entry is never before its fact or its own evidence; `common` holds only if its evidence is at or before the fact's stamp.
- **Units.** A fact served when any one citation is in bounds may not rest on evidence in another unit; such a verdict counts as unsupported.
- **Combined calls.** A pass may return facts that build on facts of the same answer: items carry a key (`c1`) and fact references may name it. The ideas facet uses this for claims and the arguments over them, and states positions and the argument-state snapshot in one call.

## Consequences
- The hindsight guard no longer rests on hiding later text from the verifier. It rests on the server's check that what the verifier relied on, as quoted, is at or before the fact's stamp. A verifier could still accept a fact because of later text it did not quote; the hindsight suite (QA-20a), the lint (ING-34) and live-run sampling watch for that. Review A3's "verifier sees only cited text and what precedes it" is replaced by this record.
- Planned calls for *Meditations* fall from 995 to 1,494 to 90 to 136, and the support-check share of a novel from about 1,050 calls per 100,000 words to about 50.
- Prompt version `verify-4`. Results cached under `verify-3` are not reused.
