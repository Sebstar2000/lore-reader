# Acceptance ledger

Criteria a milestone deferred to a later one, so none is lost between milestones ([D26](decisions/D26-review-fixes-and-sequencing.md)). Add a row when a pull request defers part of a requirement; remove it in the pull request whose test proves it. Normative requirements stay in the area specs; this is only the list of what is still owed.

| Requirement | What is still owed | Owner | Test that will prove it | Status |
|---|---|---|---|---|
| CONV-42, WEB-33 | Save a reply or citation to the notebook as a card | M24 | Notebook route test saving an answer card with its citations and stamp | open |
| CONV-20 to CONV-25, WEB-34 | Compare and ensembles (two or more voices) | After Release 1 | Compare test: each column cites only its own scope | open |
| CONV-16, SYNC-10 | Conversations and turns in the sync feed for native clients (the web reads the conversation API) | First native client | Feed test: a turn flows out and is refused on push | open |
| CONV-D2 | Small local model spike for the book voice | Capped live check (D26) | Manual live run, recorded in the eval report | open |
| ING-36 | Per-binding lint flagging | M16 | Ingestion test with two bindings | open |
| ING-31 | The bounded layer serves same-as links | M16, M18 | Layer test for a same-as link before and after its point | open |
| BND-I3 | A character's display name depends on the boundary: an early anonymous mention never carries the later canonical name | M16 | Layer test with an alias learned after the first mention | open |
| ENG-38, BND-3 | Engine search under per-unit policy takes eligible intervals (reached units plus the point), bounds snippets as well as hits, and shares conformance fixtures with the server through `@lore/api` | M21 | Shared boundary fixtures run by engine, web host and server | open (per-unit import is gated until M21) |
| Web app acceptance 6 | Manual screen-reader pass (VoiceOver with Safari, NVDA with Firefox) over the reader and the player | M19 | Recorded manual check in the alpha hardening checklist | open |
