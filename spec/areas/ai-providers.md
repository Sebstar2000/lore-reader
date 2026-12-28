# AI providers

Area spec. It owns the **provider layer**: the one seam through which every model call passes (invariant RL2). Requirement prefix `AI-`.

## 1. Purpose and scope

Lore is provider-agnostic. An admin binds each AI role (`chat`, `extract`, `embed`, `judge`, `tts`, `align`) to a provider and model (decision [D09](../decisions/D09-architecture-and-kept-decisions.md)). Every other area asks the provider layer for a role, never for a vendor. The layer applies budgets, hard call caps, logging, record/replay, typed errors and data-handling rules in one place, so they cannot be skipped.

In scope: the call interface, adapters, the bundled embedding model, model capability metadata, token counting, prompt caching, budgets and cost estimates, call caps, call records, cassettes, secrets, provider test buttons, fallbacks, typed errors, data handling, licence policy for local weights, and example starting configurations.

Not in scope: what goes into a prompt (context assembly, [boundary-and-context](boundary-and-context.md)), which TTS voices and aligners R1 ships ([audio](audio.md)), job scheduling ([ingestion](ingestion.md)) and the eval suites themselves ([quality-and-evals](quality-and-evals.md)).

## 2. Dependencies

**Foundation:** [architecture](../foundation/architecture.md) (sections 1, 4, 7, 8), [data-model](../foundation/data-model.md) section 10 (ProviderBinding, Budget, Job), [invariants](../foundation/invariants.md) R1 to RL3, P5, P6, C4.

**Contracts this area provides**

| Contract | Consumers |
|---|---|
| Provider layer: role-bound `stream`, `structured`, `embed`, `judge`, `speak`, `align` | conversation, ingestion, audio, boundary-and-context, evals |
| Token counting and capability lookup for a role | boundary-and-context (context budgets), ingestion |
| Cost estimate for a planned set of calls | ingestion (estimate before every run, RL3), audio |
| Budget check, reservation and settlement | every caller, through the layer; worker leases |
| Provider admin operations: providers, bindings, model catalogue, budgets, call records, tests | server-and-admin (admin UI and router) |
| Cassette record/replay modes | quality-and-evals, every test suite |
| Embedding space id recorded with every vector | ingestion, boundary-and-context |

**Contracts this area uses**

| Contract | Owner | Use |
|---|---|---|
| Config, secret-encryption key, admin role guard, health page, backups | [server-and-admin](server-and-admin.md) | storage of catalogue and bindings, admin routes, health |
| Job and lease protocol | [ingestion](ingestion.md) | budget allowance carried on a lease; re-embedding jobs |
| Context assembly output | [boundary-and-context](boundary-and-context.md) | ordered request parts the layer sends unchanged |
| Eval harness | [quality-and-evals](quality-and-evals.md) | eval status of local configurations; judge runs |

## 3. User stories

1. As an admin, I bind each role to a provider and model, press "Test", and see whether it works, how fast it was and what it cost.
2. As an admin, I set a monthly instance budget and a daily per-member budget, and nothing is spent past them.
3. As an admin, I see who and what spent money: per role, model, purpose, user and day.
4. As an admin running everything locally, I point Lore at my Ollama or llama.cpp server and it works without any hosted key.
5. As a reader, when my budget is used up or the provider refuses, I get a clear message, not an empty reply or a quietly worse model.
6. As a reader on a fresh instance with no AI configured, I can still import, read, annotate and search titles (RL1); AI features say "not configured".
7. As a contributor, I run the chat route and evals from cassettes with zero spend, and a missing cassette entry fails the test.
8. As an admin, I see each provider's data-retention notes before sending it book text.

## 4. Requirements

### Interface and adapters

- **AI-1** MUST: every model call in server, worker, scripts and evals goes through the provider layer. A static check fails any import of a provider SDK or request to a provider endpoint elsewhere.
- **AI-2** MUST: the layer exposes one thin, own interface per role (section 6), not a general framework. Vendor SDKs with permissive licences MAY sit under an adapter. No agent framework is a core dependency.
- **AI-3** MUST: the first adapter is **OpenAI-compatible** (covers Ollama, llama.cpp server, vLLM, LM Studio, OpenRouter and many hosted APIs, including low-cost hosted models with compatible endpoints; configurable base URL), plus an **in-process** adapter for the bundled embedding model (M10). Native adapters (for example Google Gemini or Anthropic) are added only where the compatible endpoint lacks something Lore needs, such as structured output or prompt caching; verify per provider (owner default B2-8). The tts and align adapters R1 needs are chosen by the [audio](audio.md) spec and implemented behind this interface.
- **AI-4** MUST: R1 calls are tool-free. The context is assembled before the call from bounded data (B3) and passed as ordered, labelled parts. Model-issued tool calls are out of scope until they can be routed only through the bounded data layer.
- **AI-5** MUST: `structured` validates every result against the caller's JSON schema in the layer, whatever the provider claims. Adapters use the strongest mechanism the model supports (native JSON schema, constrained grammar, JSON mode, then prompt-only). One repair attempt MAY be made; it counts as a call. Then the call fails with `SchemaInvalid`. A caller that judges an answer item by item (ingestion) MAY pass a second, looser schema; an answer that fits it is returned without a repair, and the caller rejects the malformed items.
- **AI-6** MUST: the layer defines a portable JSON Schema subset (objects, arrays, strings, numbers, integers, booleans, enums, required fields, no recursive references) that facet schemas use, so a facet works on every adapter.
- **AI-7** MUST: `stream` normalises events to text deltas, a usage report and an end with a normalised finish reason. Cancelling the caller aborts the provider request.
- **AI-8** SHOULD: each binding has a `maxConcurrent` limit and a request queue, so a local server is not overrun.
- **AI-9** MUST: transient failures (rate limit, server error, network) are retried a bounded number of times with backoff, honouring retry-after hints. Each retry is a recorded call and counts against caps.

### Embeddings

- **AI-10** MUST: Lore bundles one small English embedding model with an MIT or Apache-2.0 licence, run in-process with a permissively licensed runtime, pinned to a revision and checksum, so search works with no external provider. Candidates: bge-small-en-v1.5 or gte-small (both MIT, **verify** against the model card at build). Built at M10 as bge-small-en-v1.5 (MIT, verified on the model card) on onnxruntime-web's WebAssembly build (MIT) with Lore's own WordPiece tokenizer, so no native module is needed (see "Built at M10" below).
- **AI-11** MUST: every stored vector records its **embedding space**: adapter, model, revision, dimensions, normalisation. A query is embedded only in the space of the vectors it searches.
- **AI-12** MUST: changing the `embed` binding marks affected books' `searchable` tier `stale` and offers a re-embedding job with a cost estimate. Old vectors serve until the new set is complete, then swap atomically, where a query can still be embedded in their space (always true of the bundled model; not of a provider's model that is no longer bound). A search that cannot be served from one space returns "re-indexing", never mixed-space results.

### Capability metadata and tokens

- **AI-13** MUST: a **model catalogue**, stored in the database and edited in the admin pages (instance config may seed it; no restart needed), describes each model: roles, context window, maximum output, structured-output mode, prompt-caching mode, streaming, reasoning settings, tokenizer, prices, data-policy notes, minors flag, weights licence (local models) and eval status. Lore ships a seed catalogue with an "as of" date; admins edit and add entries.
- **AI-14** MUST: Lore never fetches prices or model lists from the project or any third party (P6). Seed updates arrive with releases; an adapter MAY list a configured provider's own models.
- **AI-15** MUST: token counts use the real tokenizer where available (a bundled tokenizer for the model family, or the provider's or runtime's count endpoint). Otherwise a conservative estimate with a safety margin, flagged as an estimate and calibrated per model from usage the provider reports.
- **AI-16** MUST: requests keep caller part order. Callers mark the stable prefix (system rules, persona, static layers) as cacheable; adapters apply the provider's prompt caching (explicit breakpoints or automatic prefix caching). Cached tokens are recorded and priced separately. The OpenAI-compatible adapter relies on automatic prefix caching, so it keeps the cacheable prefix first and does not send the `cacheable` mark; an adapter for a provider with explicit breakpoints uses it.

### Budgets, caps and estimates

- **AI-17** MUST: in Release 1, **one instance budget per month with a hard stop**, in cost units (one instance currency), and one binding per role (review C36). Per-user budgets, other periods, token units and fallback chains are after Release 1; the record shape allows them. Spend is persisted in the database and survives restarts.
- **AI-18** MUST (RL3): before sending, the layer computes the call's worst-case cost (counted input plus maximum output at catalogue prices) and atomically reserves it against every applicable budget. The counted input is what the adapter will send: the caller's parts plus any framing it adds (a schema instruction, or the schema itself when it travels as a response format). If any reservation fails, the call is refused with `BudgetExceeded` and nothing is sent. After the call, the reservation is settled to the actual cost; a call that reached the provider and failed without reported usage settles at its input estimate, and only one that never left settles at zero ([D27](../decisions/D27-budget-estimates-and-the-spoiler-promise.md)). A thinking model's call stopped part-way settles at its whole reservation, since it is billed for thinking it did not report (M19). A cancelled caller's call is refused before sending.
- **AI-19** MUST: ingestion and narration calls are charged to the instance budget and to the user who confirmed the run's estimate. Conversation calls are charged to the reader and the instance. Every call a turn makes (question classification, retrieval embeddings, generation, repair, regeneration) carries one **turn scope**: the payer, the turn id, the turn's caps and its cancel signal; a turn's searches (the question, and the question with the exchange before it) are embedded together, in one call per embedding space per turn, across all books of a collection.
- **AI-20** MUST: hard call caps apply per process run (scripts, evals, agents; default zero), per job (a multiple of its estimate) and per conversation turn (covering regeneration after a B11 hit). Reaching a cap fails closed with `CapReached`.
- **AI-21** MUST: `estimate(plan)` turns a plan (role, number of calls, input and output tokens per call, audio characters or seconds) into a cost range for the current bindings. Unknown prices are reported as unknown, never as zero. Local models price at zero unless the admin sets a price.
- **AI-22** SHOULD: on the fixture books, actual cost of an extraction run lands between 0.5 and 1.5 times the estimate's midpoint; the call records make this measurable.
- **AI-23** MUST: a first-run instance has an instance budget switched on, with a conservative default shown in setup.

### Records, replay and tests

- **AI-24** MUST: every call, retry, fallback and refusal before sending writes a **call record** (section 7). Records hold no prompt or response content. A repair or retry links to the record of the attempt it follows, taken from that attempt itself, never looked up by time (concurrent calls interleave).
- **AI-25** MUST: admins can query call records and aggregates by period, user, role, model and purpose, and export them as CSV. Records older than a configurable retention (default 90 days) are pruned after aggregation.
- **AI-26** MUST: cassette modes are `off`, `record` and `replay`. Replay never touches the network, and a miss fails with `ReplayMiss`. Streams are recorded as chunk sequences and replayed as streams. Replay is free and does not count against caps or budgets; record mode counts normally.
- **AI-27** MUST: cassettes never contain secrets or auth headers. Committed cassettes contain only calls over worldwide public-domain fixtures (C2, C5). Record and replay are refused on an instance serving users.
- **AI-28** MUST: each binding has a test action that makes one minimal call for its role (a short reply, a tiny schema, one embedding, a short sentence of speech, alignment of a bundled CC0 clip). It reports success, latency, model reported, structured-output check and cost, uses no book text, and is recorded with purpose `provider-test`.

### Secrets

- **AI-29** MUST (P5): provider secrets are stored encrypted at rest with the instance key, held outside the database and outside backups by default (a key file or `LORE_INSTANCE_KEY_FILE`, SRV-71). The API accepts a secret and only ever returns whether it is set, when and by whom. Secrets never appear in logs, errors, call records, cassettes, exports or the startup summary. A key is only ever sent to the origin it was entered for: a provider moved to another origin loses its key, and a call queued before the move is refused (M19).
- **AI-30** MUST: the admin can replace or clear a secret and rotate the encryption key. A worker holds its own secrets in its own config; the server never sends secrets to a worker or client.

### Fallbacks and errors

- **AI-31** MUST: fallbacks are explicit. A binding MAY list fallback bindings for the same role. They are tried only after `Unavailable`, `Timeout` or `RateLimited`, never after `BudgetExceeded`, `CapReached`, `Refused`, `SchemaInvalid` or `PolicyBlocked`, and never to a binding the policy checks would block. The model that answered is recorded on the call record and, for turns, on the turn.
- **AI-32** MUST: the `embed` role never falls back to a different embedding space.
- **AI-33** MUST: failures surface as typed errors (section 6). A guardrail refusal or content filter is `Refused`; an output cut by the length limit is `Truncated`, with the partial text. Neither is ever shown as an empty or complete answer.

### Data handling and policy

- **AI-34** MUST (C4): Lore never trains or fine-tunes on library content. Book text goes to a provider only for a task the admin configured. Where a provider offers a request option to disable storage or training, the adapter sets it (**verify** per provider). Not every OpenAI-compatible server accepts such an option, so that adapter sends `store: false` only when the admin marks the provider as accepting it (`noStore`).
- **AI-35** MUST (P6): requests carry only what the task needs: no user names, emails, instance hostnames or book ids beyond the caller's content. A per-user field, where an API asks for one, is an opaque per-instance hash. The client identifies itself generically.
- **AI-36** MUST: the catalogue holds per-provider data notes (trains on inputs: no, opt-out, yes or unknown; retention; date checked). The admin UI shows them on binding, and binding a provider marked `yes` or `unknown` requires an explicit acknowledgement.
- **AI-37** MUST: the catalogue records whether a provider's terms allow users under 18. When `supervised` accounts are enabled (D20), calls made for them are refused with `PolicyBlocked` on bindings that do not. More generally a user MAY be restricted to a subset of providers (data model §10, allowed providers); a `supervised` user is restricted by default to providers the admin has marked as permitted for minors.
- **AI-38** MUST: Lore never bundles or downloads model weights with non-OSI or non-commercial terms. Users pull their own local models through their runtime. The catalogue records the weights licence of local models.
- **AI-39** MUST: quality claims for local configurations (model, quantisation, runtime) appear in docs and UI only when the configuration has passed the relevant eval suites; the catalogue stores that status with harness version and date. Others show "not evaluated".
- **AI-40** SHOULD: the `judge` role is bound to a different model family from `chat`; the eval harness warns when it is not.

## 5. Invariants

Enforced here: **RL2**, **RL3**, **P5**, **C4**; this area also contributes to **P6** and **RL1** (no binding is required to read).

| Id | Area invariant |
|---|---|
| AI-I1 | No network request reaches an AI provider except from an adapter inside the layer. |
| AI-I2 | The budget reservation and cap check complete before any byte is sent. |
| AI-I3 | No silent substitution: the model recorded is the model that produced the output; a fallback is configured, recorded and shown. |
| AI-I4 | One embedding space per search: vectors and the query embedding always share a space id. |
| AI-I5 | Call records and logs contain no book text, user messages or secrets. |
| AI-I6 | Replay mode performs no network I/O. |

## 6. Interfaces and contracts

Every operation takes a **call context**: `{ role, purpose, purposeRef, payerUserId?, bookId?, jobId?, turnId? }`. The layer resolves the binding from the role.

| Operation | Input | Output |
|---|---|---|
| `stream` (role `chat`) | ordered parts `[{ kind: system or context or history or user, text, cacheable }]`, `maxOutputTokens`, settings | async events `delta`, `usage`, `end(finishReason)` |
| `structured` (an adapter capability, callable under any role whose bound model supports it: `extract`, `chat` for notebook drafts and the ensemble director, `judge`) | parts, JSON schema (portable subset), `maxOutputTokens` | validated object, usage |
| `judge` (role `judge`) | parts, rubric schema | validated object, usage (structured output under the judge binding) |
| `embed` (role `embed`) | texts, `inputType` (document or query) | vectors, `spaceId`, usage |
| `speak` (role `tts`) | speech units `[{ text, voice, settings, ref }]` | per unit: audio (codec, bytes), `words: [{ offset, length, startMs, endMs }]` or null, usage |
| `align` (role `align`) | audio, text, language | `words: [{ offset, length, startMs, endMs, status }]`, usage |
| `countTokens` | role, parts | `{ tokens, exact: boolean }` |
| `capabilities` | role | catalogue entry of the bound model, or `NotConfigured` |
| `estimate` | plan `[{ role, calls, inputTokens, outputTokens, audioUnits }]` | `{ low, mid, high, currency, unknownPrices[] }` |

Finish reasons: `stop`, `length`, `refused`, `error`.

**Typed errors**

| Error | Meaning | Caller sees |
|---|---|---|
| `NotConfigured` | role unbound or disabled | AI feature unavailable; reading unaffected |
| `BudgetExceeded` | a reservation failed; names the budget and reset time | "budget reached", no call made |
| `CapReached` | a hard call cap hit | refused, no call made |
| `PolicyBlocked` | data or minors policy blocks this binding | refused, no call made |
| `RateLimited` | provider 429; `retryAfter` | retry later |
| `Unavailable`, `Timeout` | provider down or slow | retry or fallback |
| `AuthFailed` | bad or missing key | admin alerted on health page |
| `ContextTooLong` | input exceeds the window | caller trims and retries |
| `Refused` | guardrail or content filter; provider category if given | shown as a refusal |
| `Truncated` | length limit hit; partial output attached | shown as cut off |
| `SchemaInvalid` | output failed validation after repair | job step fails, resumable (RL4) |
| `ReplayMiss` | no cassette entry | test fails |

**Worker calls.** A worker runs the same layer with its own bindings. A lease carries a **budget reservation** for the job taken from the instance and payer budgets; the worker refuses calls past it with `BudgetExceeded` and uploads its call records with the results. Unused reservation is released on completion.

**Admin operations** (admin role only, served by [server-and-admin](server-and-admin.md)): list, create, update and disable providers; set or clear a provider secret; bind roles and order fallbacks; edit catalogue entries; test a binding; create and edit budgets and read current spend; query and export call records.

## 7. Data model sketch

Refines [data-model](../foundation/data-model.md) section 10.

| Record | Fields |
|---|---|
| Provider | id, name, adapter (`openai-compatible`, `anthropic`, `gemini`, `in-process`, audio adapters), base URL, secret id, data-policy acknowledgement (by, at), enabled |
| Secret | id, ciphertext, nonce, key id, set by, set at, last used at |
| ProviderBinding (extends) | + id, provider id, catalogue model id, settings (temperature, max output, reasoning effort, `maxConcurrent`, voice defaults), fallback binding ids, enabled, updated by |
| ModelEntry | id, provider or adapter, model name, roles, context window, max output, structured-output mode, prompt-caching mode, streaming, reasoning, tokenizer, prices (input, cached input, cache write, output per million tokens; per character or audio second), data notes (trains on inputs, retention, checked at), allows minors, weights licence, eval status (suite, result, harness version, date), source (`seed` or `admin`), as of |
| Budget (extends) | + unit (`cost` or `tokens`), period start, reserved |
| BudgetReservation | id, budget ids, amount, owner (call, job or lease), expires at, settled amount |
| CallRecord | id, time, role, binding id, provider, model, purpose, purpose ref, payer user id, book id, input, cached and output tokens, audio units, estimated and actual cost, time to first token, total latency, outcome (ok or error type), finish reason, retry of, fallback from, replayed, request hash |
| EmbeddingSpace | id (`adapter:model@revision`), dimensions, normalisation; referenced by each passage vector |

Cassettes are files, not records: versioned JSON lines keyed by a hash of the normalised request (role, model, settings, parts, schema), outside `/data`.

## 8. Decisions

> **Status, 2026-12-13:** the owner adopted every open recommendation in this section as recommended ([D25](../decisions/D25-open-recommendations-adopted.md)). Where D25 records a different outcome, D25 wins. Items still marked "verify" are checked when the milestone that builds them starts.

**Made here**

1. **Own thin interface, no framework** (follows D09). Adapters MAY use official vendor SDKs under permissive licences (**verify**); plain HTTP is acceptable.
2. **Tool-free calls in R1** (AI-4). Pre-assembled bounded context keeps B3 checkable; agentic retrieval is later.
3. **Reserve, then settle** budgets, so concurrent calls and workers cannot overspend.
4. **Fallbacks only for availability errors** (AI-31), and never for `embed`.
5. **No prompt content in call records** (AI-I5). Content capture exists only in cassettes and in developer trace tools against disposable databases.

**Open, with recommendations**

| Question | Options | Recommendation |
|---|---|---|
| Bundled embedding model | bge-small-en-v1.5; gte-small; all-MiniLM-L6-v2 (Apache-2.0, older) | bge-small-en-v1.5 if its licence verifies and it wins a small retrieval eval on fixtures; record the choice as a decision |
| Budget currency | one instance currency; per-provider currencies with conversion | one instance currency, catalogue prices entered in it; no conversion |
| Default instance budget | off; on with a default | on, with a small default the admin confirms at setup |
| Tokenizer sources | provider count endpoints; bundled tokenizers; heuristic | bundled permissive tokenizers where they exist (**verify** licences), runtime tokenize endpoints for local servers, calibrated heuristic otherwise |

**Example starting configurations** (shapes, not endorsements; quality claims follow AI-39):

| Role | Hosted, low cost | All local |
|---|---|---|
| chat | a small fast hosted model with prompt caching | an Apache-2.0 open-weight instruct model (some Qwen and Mistral sizes; **verify** per model) on Ollama or llama.cpp server |
| extract | the same or a cheaper model with native JSON-schema output | the same local model with schema-constrained decoding |
| embed | bundled model | bundled model |
| judge | a model from another family than chat | a larger local model, or judged evals not run |
| tts, align | not used in Release 1: device read-aloud (D18). With generated narration later, a permissively licensed voice and aligner (D05, AUD-46) | same |

## 9. Lessons from v1

- One seam carrying a fail-closed call cap, cassettes and telemetry was the best piece of infrastructure. Keep it, and make budgets persistent and default-on.
- In-memory rate limits reset on restart. Persist spend and limits.
- A crude words-times-a-constant token estimate misled budgets. Use real counts where possible.
- Streams were materialised under replay, so streaming could not be tested. Record chunks.
- A truncated answer reached users as complete. Treat `length` as an error type.
- Guardrail blocks surfaced as messages, not empty replies. Keep that.
- A preview model expired and had to be swapped. Bindings and catalogue, not code, name models.
- The judge came from the same model family as the system under test, and scores saturated. Prefer a cross-family judge.
- Unattended runs used a separate revocable low-quota key. Keep caps default-zero for scripts and agents.

## 10. Acceptance criteria and evals

Acceptance criteria that use words rather than numbers here (for example "conservative", "a multiple of its estimate", rate limits, "mid-range phone", "clear message") MUST be given numbers by the milestone that builds them, recorded in this section in the same change (review 3.4).

1. A static check fails any provider SDK import or provider host request outside the layer.
2. With a fake adapter, a call that would exceed any budget or cap is refused and the adapter receives nothing; parallel calls never overspend; spend survives a restart.
3. Replay of a recorded chat turn reproduces the stream chunk by chunk with zero network I/O; a changed request fails with `ReplayMiss`.
4. A canary secret never appears in API responses, logs, call records, cassettes, exports or backups in plaintext.
5. Adapter contract tests, from recorded fixtures for each adapter, map refusal, length cut-off, rate limit, context overflow and auth failure to the typed errors.
6. `structured` rejects schema-invalid output and records the repair attempt.
7. Changing the embed binding marks books stale; search never mixes spaces; the swap is atomic.
8. Fallback fires on `Unavailable` and never on `Refused` or `BudgetExceeded`; the fallback model is on the call record and the turn.
9. Captured outgoing requests contain no user names, emails or hostnames.
10. With no provider configured, the R1 reading suite passes and AI features report `NotConfigured`.
11. Each role's test action works against a fake adapter and a local OpenAI-compatible server.
12. On fixture books, extraction cost is within 0.5 to 1.5 times the estimate midpoint (AI-22).

**Numbers given at M10** (review 3.4), in `server/src/ai/`:

| What | Number |
|---|---|
| Hard call caps (AI-20) | per job: twice the estimate's calls plus 10; per conversation turn: 4 (answer, repair, two regenerations); per process run for scripts, evals and agents: 0 unless a cap is given |
| Retries (AI-9) | 2 after the first attempt, waiting 0.5 s then 1 s, or the provider's retry-after hint up to 30 s |
| Timeouts | chat and structured calls 120 s, embedding calls 300 s, per binding overridable |
| Queue (AI-8) | 4 requests in flight per provider binding by default, 1 for the in-process model |
| Token estimate (AI-15) | characters / 3.0, plus 8 tokens a part, times 1.1; the ratio is calibrated per model from reported input tokens once 20,000 characters are seen, never above 4.5 characters a token |
| Estimate range (AI-21) | low 0.75 times the midpoint, high 1.5 times |
| Default budget (AI-23) | on, 5 units a month in USD, confirmed or changed at setup |
| Unsettled reservations | released after 1 hour (a crashed call) |
| Call record retention (AI-25) | 90 days, then folded into daily totals |

### Built at M10 (2026-12-13)

- **Runtime for the bundled model.** onnxruntime-web (WebAssembly, MIT) instead of transformers.js and onnxruntime-node: no native module or install script, the same package on amd64 and arm64, and no image library (transformers.js pulls in sharp, whose prebuilt libvips is LGPL). The tokenizer is a small WordPiece implementation that reads the model's own vocabulary, so embedding token counts are exact. With 4 threads a 25,000-word novel embedded in about half a minute in one timing by hand during the build (no test measures it). The image keeps only the three runtime files Node uses.
- **Model source.** The ONNX export at `Xenova/bge-small-en-v1.5`, revision `ea104dac`, pinned by SHA-256 in `server/src/ai/embed/model.json` and installed by `tools/models/fetch.ts` (image build and CI). Each vector is the model's [CLS] output scaled to unit length, and queries get the model's retrieval instruction prefix.
- **D-AI-1 is half done.** bge-small-en-v1.5 is chosen and its MIT licence verified; the comparison with gte-small on a fixture retrieval eval was not run (the build environment could not fetch the second model) and moves to the M11 eval harness. (M11, 2026-12-13: the harness can run it, but the second model is still not fetchable from the build environment; the comparison moves to the first live baseline at M29.) If gte-small wins, changing the binding re-embeds every book (AI-12).
- **D-AI-6 is named, not verified.** (Superseded for `chat` and `extract` by the 2026-12-24 entry below.) The suggested low-cost configuration is `gemini-3.1-flash-lite` for `chat` and `extract` through Google's OpenAI-compatible endpoint (seed prices 0.25 and 1.50 USD per million input and output tokens, so the top of D21's token range for a 100,000-word novel, 1.5 million input and 0.5 million output tokens, comes to about 1.1 USD by arithmetic, not a measured run), the bundled model for `embed`, and a model from another family for `judge` (open). No live call was made to verify it: that needs the owner's approval and happens with M16's cost measurement.
- **Data notes.** Seed entries for hosted models are `opt-out` (paid-tier keys are not used for training, free-tier keys are), and binding an `opt-out` provider also needs the acknowledgement AI-36 requires for `yes` and `unknown`. The adapter sends `store: false` only when the admin sets the provider's `noStore` (verify per provider: not every compatible server accepts it).
- **Bundled model in a worker (2026-12-18 checkpoint).** onnxruntime-web computes on the thread that calls it, so embedding on the main thread stalled every request while a book was indexed (minutes on the owner's machine). The model now runs in a worker thread (`server/src/ai/embed/embed-worker.ts`), started on first use and unref'd while idle; the server logs the ONNX Runtime thread count once it starts. Inside the worker texts are grouped by length (runs of four, shortest first) so little time goes on padding, about 10 to 25% faster. A worker that dies fails the batch it held as a transient `Unavailable`, so the layer's retries and the job's step retries apply, and the next batch starts a new worker. An error inside the worker is transient unless the model file is missing or unreadable. Cancellation during a batch, or no answer within two minutes, retires the worker: its batch fails at once (cancelled is not transient, a timeout is), a late reply is ignored, and requests queued behind it go to a new worker.
- **OpenRouter seed entries (2026-12-18).** The seed adds models through OpenRouter (`openrouter:<vendor>/<model>`, base URL `https://openrouter.ai/api/v1`) at OpenRouter's default-route prices of that date: Gemini 4 Hydrogen (structured output, reasoning and caching as OpenRouter's model list states), Claude Haiku 5.5 and Sonnet 5.5, GPT-6 Luna and DeepSeek V4.1 Flash (prompt-only JSON until an admin edits them). DeepSeek V4.1 Flash also declares reasoning, because it thinks unless told not to and its thinking counts against the output cap (the first live ingestion spent a whole 4000-token extraction answer on thinking). Each start brings entries still as seeded up to the current seed, so a corrected capability reaches existing instances; an admin's edit is kept. Their data notes are `unknown`, because OpenRouter routes to several providers, so binding one needs the acknowledgement (AI-36).
- **DeepSeek V4.1 Flash is the suggested model (2026-12-24, owner's choice).** D-AI-6's configuration for `chat` and `extract` is now `deepseek/deepseek-v4.1-flash-1214` (the 14 December version, pinned rather than OpenRouter's moving "latest" name, so results stay comparable) through OpenRouter. `GET /api/v1/admin/ai` returns it as `suggested`, and `/admin/ai` preselects it for a role with no model once an OpenRouter provider is set up. It is a suggestion, not a binding: its data notes are `unknown`, so the admin still acknowledges them (AI-36), and an instance that already chose a model keeps it. `judge` has no suggestion because it should come from another family (AI-40). Quality is not evaluated by the eval suites (AI-39); the live checks below are small and judged by hand. Its catalogue prices (0.15 and 0.60 USD) are above the headline 0.02 and 0.10 on purpose: many hosts serve it at different prices, OpenRouter picks one per request, and spending caps count from these numbers, so they should err high. A few hosts charge more still. It uses JSON mode with the schema in the prompt although OpenRouter lists enforced schemas: in small live samples (2026-12-24) enforcing the schema often returned empty lists or ran past the output limit, and prompt-only JSON once came back invalid. With JSON mode and thinking off, *Meditations* was ingested to the end for about 0.17 USD (all 88 steps), with the extraction fixes that follow in their own change. In 30 conversation replies on one novel read halfway, with thinking off, it leaked nothing and none was cut short.
- **Default effort.** A catalogue entry may set `defaultEffort`, sent when neither the binding nor the caller sets one. Both DeepSeek Flash entries set `none`: the model's own default is high, and even at `low` live extraction calls (2026-12-24) thought for about 3,200 to 6,900 tokens, past the 1,024-token allowance, so answers were cut short. A binding that turns thinking on should expect that until the allowances are revisited.
- **Cassettes** are for tests, evals and scripts, which build the layer themselves; a production instance refuses them at start (AI-27). The default for scripts is a process cap of zero.
- **Provider error text** (since M28a): the OpenAI-compatible adapter classifies errors by status and the provider's code and message but never copies them, or a provider-reported model name that does not look like one, into an error: a proxy may echo request material there, and errors reach logs, records and admin pages (P5, AI-29). `GET /api/v1/admin/ai/calls` takes `outcome` (comma-separated). Each provider test totals only its own calls.
- **Admin operations** are API routes under `/api/v1/admin/ai`. Since M28a the web pages `/admin/ai` (providers, keys, bindings, Test) and `/admin/budget` use them; catalogue editing, fallbacks and binding settings stay API-only until M28.
- **Budgets.** One instance budget; call records carry the payer (AI-19), and per-user budgets stay after Release 1 (AI-17). A model with unknown prices is refused while the budget is on: an unknown cost cannot be shown to fit (RL3).
- **Search** over passages exists in process for the bounded data layer (M12) to wrap; nothing reader-facing calls it before then (B3). The embedding run is an in-process queue, one book at a time, idempotent and resumable from stored vectors and the embedding cache; the job table and leases arrive at M15.
- **Reservations and timeouts.** A reservation's hold lapses after an hour, but its call can still settle and the spend is counted. Binding timeouts are capped at 30 minutes, and a call queues for its binding before it reserves, so a hold covers only the time the request is in flight.
- **Context parts** are sent as user messages, never in the system message: book text is material to read, not instructions.
- **Fallbacks** are used only when the primary fails at call time. A disabled or missing primary is `NotConfigured`; a fallback whose data notes are not acknowledged is skipped, and the primary's error is reported.
- **Approved runs.** A passage run that costs money is charged to the admin who approved it (AI-19), under a job cap sized from its planned calls. While a re-embedding runs, old vectors keep serving only if they are in the bundled model's space (a query can always be embedded there); otherwise the book reports "re-indexing" until the new set is complete (AI-12). An approval survives a restart during its run, and lapses when the book's text or the embedding space changes.

## 11. Out of scope or later

- Tool calling and agentic retrieval through the bounded data layer (after R1).
- Enforcing the minors flag, with supervised accounts (after R1).
- Hosted TTS adapters with native word timings and speech input (after R1, with [audio](audio.md)).
- Provider batch APIs for cheaper ingestion, multi-key rotation and per-user choice among admin-approved chat bindings (after R1).

## New terms for the glossary

- **Call record**: the stored metadata of one provider call (role, model, purpose, tokens, cost, latency, outcome), without content.
- **Cassette**: a recorded set of provider calls replayed in tests and evals instead of the network.
- **Model catalogue**: the admin-editable list of models with capability, price, data-policy, licence and eval metadata.
- **Embedding space**: the model, revision and dimensions a vector was made with.
- **Budget reservation**: an amount held against budgets before a call or job, settled to actual cost afterwards.

## Milestones

Which [roadmap](../roadmap.md) milestone builds each requirement (owner decision 2026-12-13, D24). Invariants in this spec hold from the milestone that first builds the code they constrain. A requirement marked R1 in its own text but listed here as after Release 1 follows this table.

| Milestone | Requirements |
|---|---|
| M10 Provider layer and searchable tier | AI-1 to AI-36, AI-38 to AI-40 |
| M27 Supervised accounts and shared shelves | AI-37 |
