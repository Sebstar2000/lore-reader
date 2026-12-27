# Evals

The eval harness, its scenarios and the prompt-tuning environment ([quality-and-evals](../spec/areas/quality-and-evals.md), built at M11). Nothing here spends money unless you start a live run with an explicit budget and call cap.

## Layout

| Path                            | What                                                                                             |
| ------------------------------- | ------------------------------------------------------------------------------------------------ |
| `schema/`                       | JSON Schemas for scenarios, suites and handcrafted cases (QA-18, QA-24)                          |
| `suites/`, `scenarios/<suite>/` | suite descriptors and scenarios, YAML (JSON accepted)                                            |
| `gold/`                         | handcrafted cases: an answer the owner expects or rejects, labels per dimension, and why (QA-30) |
| `prompts/`                      | persona and judge templates as data, read on every use                                           |
| `bindings.yaml`                 | binding profiles: models and families for `chat` and `judge`, never URLs or keys                 |
| `cassettes/<suite>/`            | recorded provider calls, one file per scenario and profile (QA-35, QA-36)                        |
| `snapshots/<suite>/`            | context snapshots: what each scenario gives the model (QA-38)                                    |
| `baselines/`                    | committed baseline summaries per suite, from live runs only (QA-37)                              |
| `runs/`                         | local run reports (ignored by git)                                                               |

## Commands

Run from the repository root.

```sh
pnpm evals run                                  # dry run: assemble and lint every scenario, no calls
pnpm evals run --mode replay                    # replay committed cassettes (what CI does)
pnpm evals run --mode replay --suite fiction.boundary --tag late-alias
pnpm evals snapshot [--update]                  # check or regenerate context snapshots
pnpm evals retrieval [--update]                 # does the passage that answers a question reach the model?
pnpm evals calibrate                            # judge agreement with the confirmed gold set (replay)
pnpm evals compare --report evals/runs/<id>/report.json
pnpm evals baseline --report <live report> --write
pnpm evals tune                                 # the prompt-tuning environment, on 127.0.0.1
```

Modes: `dry-run` (default) makes no calls; `replay` serves every call from cassettes and never touches the network, and a miss is reported as "needs a live run", not a failure; `live` calls real providers; `record` is `live` that also rewrites the scenario's cassette. Live modes need `--budget <usd>` and `--max-calls <n>`, need the base URL and key variables the profile names, and are refused in CI except in the manual live job ([evals-live.yml](../.github/workflows/evals-live.yml)).

The `scripted` profile answers in process with no network. Its cassettes are the harness self-test that CI replays; they are labelled "not a quality score" and can never become a baseline. Regenerate them after a template or recipe change with `pnpm evals run --mode record --profile scripted`.

## Live runs

Keep your own profiles in a file outside the repository and point `LORE_EVAL_BINDINGS` at it. A profile names, per role, the model, its family, its prices (USD per million tokens) and the environment variables holding the base URL and key. The judge must be from another family than the chat model, or the run is labelled "same family: not a quality score" and cannot make a baseline (QA-26).

## The prompt-tuning environment

`pnpm evals tune` prints a local address with a one-time token. Pick or edit a scenario, see the assembled context and persona instructions (Dry run), replay it, or run it live against one or more profiles with a spend cap and call cap, and compare the answers side by side with their check results and judge verdicts. From an answer you can save a handcrafted case (it is written to `gold/` as confirmed, labelled by you), and from a live run you can save the recording as the scenario's cassette. Edit templates in the tool or in `prompts/`; the next run uses them without a restart.

## A local corpus

For books you own, such as your own copy of _1984_ (QA-13): `pnpm evals corpus-init <dir>` outside the repository, put the book in `<dir>/books/<id>/` (an `.epub` or `.txt`), and write suites and scenarios under `<dir>/evals/`. Then use `--corpus <dir>` with any command. Reports, cassettes, gold items and template overrides stay in that directory; the harness refuses to write them inside the working tree. Sending a local corpus to a provider whose data notes are not "no training" needs `acknowledgeData: true` in the profile.

## Whether the answer reaches the model

`pnpm evals retrieval` asks the questions in `retrieval/questions.json` of public-domain fixtures through the real assembly engine and says which answering passages were left out. It calls no model and is part of `pnpm test`. The local embedding model's vectors are kept in `retrieval/vectors.json`, so after changing how passages are built, how a follow-up is searched for or a question, run it with `--update` (the model must be installed: `node tools/models/fetch.ts`) and commit the file. The figures are kept apart by `set`: unmarked questions were used to choose settings, `held` ones were kept back and have been seen since, and `fresh` ones come from another book and have changed nothing. When a setting is changed because of a `fresh` question, mark that book's questions `held` and write new ones. Compare two versions at the same size (`budget.usual`), or more text will look like a better search.

## What is a stand-in until later milestones

Since M12 the boundary, the bounded data layer and the term index are the server's own (`src/boundary.ts` builds a view of the fixture and calls them; a synthetic book's truth manifest stands in for extracted knowledge until M15). Since M13 the context is built by the server's one assembly engine (`src/context.ts` hands it the voice, persona instructions and the scenario's history as stored turns with boundary stamps); fixture books have no vectors, so grounding is lexical plus the text near the reader point, the degraded path a book below the searchable tier gets (BND-39). The boundary properties in `src/properties.ts` run against the engine's trace, also with the boundary instructions removed from the prompt (BND-I2). Since M14 the persona instructions come from the server's composer and its templates in `server/prompts/` (CONV-3); `prompts/` here holds the judge templates, and a local corpus's `prompts/` may override any template. The boundary statement and signposting rule are their own template (`server/prompts/boundary.md`), so the prompt-stripped run can leave them out.

`pnpm evals context --scenario <id>` is the context trace tool (BND-43): it runs the engine offline for a scenario, optionally with `--question`, `--position <blockId[:offset]>`, `--boundary-mode` or `--voice`, prints the per-layer breakdown, `--dump` prints the full model input, and `--save`/`--diff` keep and compare trace snapshots.
