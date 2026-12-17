# Acceptance ledger

Criteria a milestone deferred to a later one, so none is lost between milestones ([D26](decisions/D26-review-fixes-and-sequencing.md)). Add a row when a pull request defers part of a requirement; remove it in the pull request whose test proves it. Normative requirements stay in the area specs; this is only the list of what is still owed.

| Requirement | What is still owed | Owner | Test that will prove it | Status |
|---|---|---|---|---|
| SYNC-25a, B5 | A turn from an earlier reading pass collapses in the transcript and never returns to context, through the real conversation routes (the boundary half is done: stamps carry the pass) | M14 | Second journey test: read, ask, start again, ask again | open |
| BND-33 | Turn stamps carried forward on a re-import, so history survives a structure-only change instead of being left out | M14 | Conversation test: re-import between two turns | open |
| BND-27, CONV-I3 | Screened release after all checks; the turn and stamp stored before the first text event | M14 | Stream tests over every chunk split, stop, reconnect and retry | open |
| CONV-17, BND-34 | "About this page" with a supplied range that does not resolve is refused, not answered from the stored position | M14 | Route test with a stale and an unknown range | open |
| B3 | Import rule for the context and conversation modules (no database, canonical text, search index or unbounded helpers) | M14 | Lint fixture that imports each and fails | open |
| QA-14 | Evals assert the final provider messages the production pipeline sends, not a trace built by the same code | M14 | Eval capture of prepared messages over the synthetic books | open |
| ING-36 | Per-binding lint flagging | M16 | Ingestion test with two bindings | open |
| ING-31 | The bounded layer serves same-as links | M16, M18 | Layer test for a same-as link before and after its point | open |
| BND-I3 | A character's display name depends on the boundary: an early anonymous mention never carries the later canonical name | M16 | Layer test with an alias learned after the first mention | open |
| ENG-38, BND-3 | Engine search under per-unit policy takes eligible intervals (reached units plus the point), bounds snippets as well as hits, and shares conformance fixtures with the server through `@lore/api` | M21 | Shared boundary fixtures run by engine, web host and server | open (per-unit import is gated until M21) |
| Web app acceptance 6 | Manual screen-reader pass (VoiceOver with Safari, NVDA with Firefox) over the reader and the player | M19 | Recorded manual check in the alpha hardening checklist | open |
