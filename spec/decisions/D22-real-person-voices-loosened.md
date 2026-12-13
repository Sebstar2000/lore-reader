# D22: Real-person voices, loosened

Status: **confirmed by the owner** (2026-12-13, answering review item A33). Amends [D04](D04-real-person-voices.md).

## Context
D04 allowed real people only a labelled "as portrayed" interview with no invented opinions, and kept living authors in the third person unless an admin enabled more. The self-help, poetry and science profiles already gave real authors `coach`, `conversation` and `socratic` stances, which contradicted D04. The owner wants real-person voices to be immersive.

## Decision
- Real people (authors, biography subjects, historical and public figures, living or dead) speak **in the first person, immersively, in any stance their profile offers**, grounded in the book.
- Grounding rules stay: they speak from the book's text and portrayal; no invented quotes (G2); no positions attributed that the book does not support; beyond the book they say it does not cover the question.
- Disclosure stays (S1): a persistent simulation label, and they say they are an AI simulation when sincerely asked. They never claim to be the real person.
- Living authors and living public figures are **on by default**, with an instance-wide and per-book switch to turn them off.
- Kept from D04 (the safety floor): never a voice for victims or living private individuals; accused or convicted people off by default, admin-enabled per book; perpetrators of atrocities under S3.

## Consequences
S2, CONV-35, SRV-44 and PHIL-7 change. The self-help, poetry and science profiles' stances for real authors are now consistent with the policy. Real-person probe sets keep testing grounding and disclosure.
