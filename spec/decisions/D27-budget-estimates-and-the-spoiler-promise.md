# D27: Budgets are enforced on Lore's estimate; the spoiler promise names what Lore sends

Status: **confirmed by the owner** (2026-12-17, answering questions 1 and 2 of the review-fixes plan).

## Context
RL3 said budgets "fail closed" and AI-17 promised a hard stop. In practice the layer enforces limits on its own token estimate (AI-15), because most providers report usage only after a call. The review found three gaps: the schema an adapter adds for structured output was never priced; a failed call with no reported usage was settled at zero even when the provider had received it; and retrieval embeddings were made outside the turn's accounting.

D19's promise, "Lore never gives the AI what you have not read", is true for answers but not for preparing a book: ingestion (M15, M16) sends the whole text to the configured provider.

## Decision
**Budgets.**
- The hard stop is enforced on Lore's conservative estimate of what is sent: the caller's parts plus any framing the adapter adds (schema instructions, or the schema itself when it travels as a response format), with the maximum output, at catalogue prices. The provider's invoice can differ slightly from Lore's accounting; reader-facing and admin text says so.
- A call that reached the provider and failed without reporting usage counts at its input estimate. Only a call that never left (no connection made, or refused before sending) costs nothing. Since 2026-12-28 (M19), a call to a thinking model that is stopped part-way counts at its whole reservation: such a model is billed for thinking it has not reported, and a reader who kept pressing Stop could otherwise spend past the budget. This errs high.
- Every call a conversation turn makes (question classification, retrieval, generation, repair, regeneration) carries the turn's payer, caps and cancel signal, and a question is embedded once per embedding space per turn (since 2026-12-27 with its follow-up searches, in the same call: AI-19).
- No strict mode that refuses models without a guaranteed upper bound: it is overkill for a household instance. It can be added later as an admin option.

**The promise.** Reader-facing text says: *"When Lore answers you, it never gives the AI anything past where you are. A model may still remember a well-known story."* Separately:
- where a book is prepared for conversation with a remote model, the admin and the person who confirms the run are told that preparing sends the book's full text to the AI provider (not shown for local models);
- open mode is labelled as open wherever the boundary is shown.

## Consequences
RL3 in [invariants](../foundation/invariants.md), the product promise, D19 and AI-18 are reworded to match. D19 stands otherwise.
