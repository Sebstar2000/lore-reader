# Manual checkpoint review, 2026-12-18

The owner walked through the whole web alpha by hand on a local instance before wave 3. Everything in parts 1 to 5 worked except the findings below. The live bounded answer (M14) ran end to end against a hosted model, and the spoiler screen caught and handled future terms.

## What was tested

| Part | Area | Milestones | Code |
| ---- | ---- | ---------- | ---- |
| 1 | Setup, accounts, invites, admin pages | M01 to M03, M05 | `main` at `bca69cb` |
| 2 | Gutenberg and file import, ingestion (search index, term index) | M04, M05, M10, M12, M15, M20 | `main` at `bca69cb` |
| 3 | Library and reader | M05 to M08, M25 | `main` at `bca69cb` |
| 4 | Search, notes, notebook, read-aloud | M07, M09, M10, M12, M26 | `main` at `bca69cb` |
| 5 | Live bounded answer (Ask, citations, boundary modes, screen) | M14 | PR #23 branch at `c0dd4e0`, then `3e5484e` |

Setup: one Mac, Node 26, the server from source (`pnpm --filter @lore/server start`) on port 3001 with a fresh data folder, the bundled embedding model (bge-small-en-v1.5), and one hosted chat model through OpenRouter (a Gemini reasoning model at reasoning effort `low`). The instance budget was capped at US$2 a month. The provider key was entered by the owner through the admin API and is stored encrypted under the instance key; no agent handled it.

Library at the end: 4 books. The bundled sample (104 passages), two Project Gutenberg imports (223 and 107 passages) and one user-supplied upload (298 passages).

## Live AI usage

All figures come from the call records (no prompt or answer text is stored there).

| Measure | Value |
| ------- | ----- |
| Total spend, all calls | US$0.135 |
| Chat calls | 20: 18 conversation, 2 provider test |
| Conversation calls by outcome | 16 ok (10 with finish `stop`, 6 ended early by Lore), 2 cut off by the length limit |
| Cost per conversation call | average US$0.0075, maximum US$0.0123 |
| Tokens per conversation call | input average 2,228 (max 3,382); output average 550 (max 1,279) |
| Embedding calls (local, free) | 70: 48 indexing, 13 search, 9 question-kind |
| Conversations / reader turns | 7 / 11 |
| Book-voice turns | 13: 10 complete, 2 truncated, 1 withheld |
| Spoiler screen | 5 future-term regenerations, 1 withheld answer |

The two truncated turns and both failed provider tests came before the fix in `3e5484e` (below).

## Fixed during the review

| Finding | Fix |
| ------- | --- |
| Every Ask ended "Answer cut off.": the provider counts thinking against the 800-token answer cap, and the model spent it all on thinking. | `3e5484e` on the M14 branch: a thinking allowance on top of the caller's cap, OpenRouter's own `reasoning` field, and a turn cut off before any text ends `failed` with a retry. Recorded in [conversation.md](../areas/conversation.md). |
| The binding test failed with "Truncated" on a reasoning model (16-token cap; a binding's `maxOutputTokens` can only lower it). | Same commit: the provider test gets the thinking allowance. |
| `aiConversation` in the boot log and `aiConversationConfigured` in `/api/v1/meta` were hard-coded `false`. | Same commit: both now say whether a chat model is usable. |

## Open findings

For the coordinator to organise into issues before wave 3.

| # | Area | What happened | Kind |
| - | ---- | ------------- | ---- |
| 1 | Import, ingestion | Importing a novel froze the whole server: no request was answered for 3 min 2 s (223 passages) and 93 s (104 passages), about 0.8 s per passage. The bundled embedder (onnxruntime-web, WASM) runs on the main thread, and its thread setting appears not to take effect. The owner asks for indexing to run in the background so the reader can open the book straight away. | Bug |
| 2 | Gutenberg import | Metadata on the Gutenberg page (beyond what was filled in) was not carried into the book's details. | Gap |
| 3 | Reader, notes | In two-page view, clicking a highlight can open the notebook, switch to one page and show the other page, so the highlighted text is not visible beside the note. | Bug |
| 4 | Reader | "Mark as read up to here?" asks too soon: in scroll view after one page, and within seconds of jumping a few pages. Wanted: more lenient detection or a delay, a gentler prompt, and "Don't ask again". | Rough edge |
| 5 | Ask, citations | "Go to passage" often lands at the start of the chapter. Several answers cited only [1]. Cited passages vary in size, some about half a chapter. Citations should point at a tighter span. | Bug |
| 6 | Ask, boundary | After choosing "The whole book" and confirming, sending a message switches back to "Where I am". Reading to the end and choosing "from here" did include the whole book. | Bug |
| 7 | Ask, citations | The model wrote a multiple citation as `[5, 6]`, which stayed plain text. Support it and say how in the prompt. | Bug |
| 8 | Ask, screen | When the spoiler screen regenerates an answer, the streamed text vanishes before the new one arrives, which reads as a glitch. Decide how a retraction should look. | Rough edge |
| 9 | AI setup | The seed catalogue has no OpenRouter entries, so the model and its prices had to be added by hand through the API. Provider admin pages are still API-only until M28. | Gap |
| 10 | AI records | Call records keep no reasoning-token count (`completion_tokens_details.reasoning_tokens` is dropped), so thinking cost cannot be told apart from answer cost. | Gap |

The owner's notes, with full wording, are in the checkpoint walkthrough document in the project.
