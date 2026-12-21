# Acceptance ledger

Criteria a milestone deferred to a later one, so none is lost between milestones ([D26](decisions/D26-review-fixes-and-sequencing.md)). Add a row when a pull request defers part of a requirement; remove it in the pull request whose test proves it. Normative requirements stay in the area specs; this is only the list of what is still owed.

| Requirement | What is still owed | Owner | Test that will prove it | Status |
|---|---|---|---|---|
| CONV-42, WEB-33 | Save a reply or citation to the notebook as a card | M24 | Notebook route test saving an answer card with its citations and stamp | open |
| CONV-20 to CONV-25, WEB-34 | Compare and ensembles (two or more voices) | After Release 1 | Compare test: each column cites only its own scope | open |
| CONV-16, SYNC-10 | Conversations and turns in the sync feed for native clients (the web reads the conversation API) | First native client | Feed test: a turn flows out and is refused on push | open |
| CONV-D2 | Small local model spike for the book voice | Capped live check (D26) | Manual live run, recorded in the eval report | open |
| ENG-38, BND-3 | Engine search under per-unit policy takes eligible intervals (reached units plus the point), bounds snippets as well as hits, and shares conformance fixtures with the server through `@lore/api` | M21 | Shared boundary fixtures run by engine, web host and server | open (per-unit import is gated until M21) |
| ING-36 | Per-binding lint flag measured on a live fixture run, and the threshold calibrated | Wave 3 live session (owner's cap) | `pnpm evals extraction` on the recorded run reports the binding's rate and flag; the threshold stays provisional until then | open |
| M16 done-when, D21 | Measured cost per novel from a live narrative run on the flagship fixture, and its facts all cited and stamped | Wave 3 live session (owner's cap) | `pnpm evals extraction --fixture stevenson-jekyll-hyde --mode replay` on the recorded cassette, plus a replay test of the same checks | open |
| Fiction §8 judged suites | Speaker attribution, knowledge consistency and leak thresholds measured on real extraction | M18 | Judged fiction suites in the eval harness on the recorded M16 run | open |
| Fiction §4.2 quotation | Addressees and mode (speech, thought, writing) on quotations | After Release 1 (multi-voice cast) | Quotation payload test with addressees | open |
| Web app acceptance 6 | Manual screen-reader pass (VoiceOver with Safari, NVDA with Firefox) over the reader and the player | M19 | Recorded manual check in the alpha hardening checklist | open |
