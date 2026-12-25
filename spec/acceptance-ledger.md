# Acceptance ledger

Criteria a milestone deferred to a later one, so none is lost between milestones ([D26](decisions/D26-review-fixes-and-sequencing.md)). Add a row when a pull request defers part of a requirement; remove it in the pull request whose test proves it. Normative requirements stay in the area specs; this is only the list of what is still owed.

| Requirement | What is still owed | Owner | Test that will prove it | Status |
|---|---|---|---|---|
| CONV-42, WEB-33 | Save a reply or citation to the notebook as a card | M24 | Notebook route test saving an answer card with its citations and stamp | open |
| CONV-20 to CONV-25, WEB-34 | Compare and ensembles (two or more voices) | After Release 1 | Compare test: each column cites only its own scope | open |
| CONV-16, SYNC-10 | Conversations and turns in the sync feed for native clients (the web reads the conversation API) | First native client | Feed test: a turn flows out and is refused on push | open |
| CONV-D2 | Small local model spike for the book voice | Capped live check (D26) | Manual live run, recorded in the eval report | open |
| ING-36 | Per-binding lint flag measured on a live fixture run, and the threshold calibrated | Wave 3 live session (owner's cap) | `pnpm evals extraction` on the recorded run reports the binding's rate and flag; the threshold stays provisional until then | open |
| M16 done-when, D21 | Measured cost per novel from a live narrative run on the flagship fixture, and its facts all cited and stamped | Wave 3 live session (owner's cap) | `pnpm evals extraction --fixture stevenson-jekyll-hyde --mode replay` on the recorded cassette, plus a replay test of the same checks | open |
| FIC-3, fiction acceptance 6 | Recaps, dossiers and character states from a live narrative run: each lint-clean and faithful to its text, and the snapshot cost measured | Wave 3 live session (owner's cap), judged at M18 | The recorded flagship run replayed: snapshot lint and leak checks at every block boundary, plus the judged fiction suites on its snapshots | open |
| Fiction §8 judged suites | Speaker attribution, knowledge consistency and leak thresholds measured on real extraction | M18 | Judged fiction suites in the eval harness on the recorded M16 run | open |
| Fiction §4.2 quotation | Addressees and mode (speech, thought, writing) on quotations | After Release 1 (multi-voice cast) | Quotation payload test with addressees | open |
| Web app acceptance 6 | Manual screen-reader pass (VoiceOver with Safari, NVDA with Firefox) over the reader and the player | M19 | Recorded manual check in the alpha hardening checklist | open |
| M21 Done when, philosophy-and-essays acceptance 2 | *Meditations* (Long) reaches `full` with a live model within its estimate (about 45,000 counting words, 99 to 150 calls; the live run of 2026-12-24 reached `full` in 130, recorded in no cassette) and produces argument-state snapshots at every section end | Batched live session at the end of wave 3 (needs the owner's cap) | Live run recorded as an extraction cassette, then a replay test | open |
| QA-19 (*Meditations*), LIB-22 | Unit start precision on *Meditations* is 0.979 against the 0.98 gate (recall 0.967): rules alone cannot tell a short new entry from a short continuation; the optional import tie-break call (philosophy-and-essays §4.1, LIB-22) decides those | M29 | `units.test.ts` raises the *Meditations* floor to 0.98 with the tie-break replayed | open |
| philosophy-and-essays §4.1 parts 5 and 6 | Unit focus ("ask about this essay") as a ranking hint, "this essay" scope, the per-unit table of contents and unit labels in citations | M22 | Context test preferring the focused unit; web test of the unit table of contents | open |
| philosophy-and-essays §4.1 part 7 | Read-aloud announces unit titles and pauses at unit ends | M29 | Read-aloud plan test on a book with units | open |
| ING-45 | Cross-book identity suggestions for `ideas` thinkers and concepts per collection | M23 | Collection ingestion test merging a thinker across two books | open |
| philosophy-and-essays §4.2 part 2 (replies, evidence) | Replies and evidence name their target by stable handle (as positions now do), not by paraphrase | M22 | Validator test linking a reply to its objection and refusing an unknown handle | open |
| ING-21 (bounded reads) | `ideas.reconcile` reads every earlier position; read only the latest per question and holder, so context stays bounded as the book grows | M22 | Bundle test: the reconcile input size is flat across a long book | open |
