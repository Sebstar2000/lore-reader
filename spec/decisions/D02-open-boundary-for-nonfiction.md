# D02: Open boundary by default for nonfiction

Status: **confirmed by the owner**.

## Context
Spoilers matter for fiction, memoir, drama and true crime, much less for philosophy, self-help or science, where later chapters often explain earlier ones.

## Options
1. Open by default for those genres, with signposted forward references and a per-conversation "only up to here" switch.
2. Progressive everywhere, with opt-in whole book.

## Decision
Option 1. Default policies come from profiles: progressive (fiction, biography and memoir, narrative history, drama, true crime), per-unit (poetry, anthologies), open (philosophy and essays, self-help, science, thematic history). The reader can change a book's policy and override per conversation.

## Consequences
Voices in open mode must signpost forward references ("later in the book, the author argues..."). The boundary layer still computes position and frontier for open books so "only up to here" works.
