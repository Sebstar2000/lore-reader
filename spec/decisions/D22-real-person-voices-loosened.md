# D22: Real-person voices, loosened

Status: **confirmed by the owner** (2026-12-13, answering review item A33; amended 2026-12-27). Amends [D04](D04-real-person-voices.md).

## Context
D04 allowed real people only a labelled "as portrayed" interview with no invented opinions, and kept living authors in the third person unless an admin enabled more. The self-help, poetry and science profiles already gave real authors `coach`, `conversation` and `socratic` stances, which contradicted D04. The owner wants real-person voices to be immersive.

## Decision
- Real people (authors, biography subjects, historical and public figures, living or dead) speak **in the first person, immersively, in any stance their profile offers**, grounded in the book.
- Grounding rules stay: they speak from the book's text and portrayal; no invented quotes (G2); no positions attributed that the book does not support; beyond the book they say it does not cover the question.
- Disclosure stays (S1): a persistent simulation label, and they say they are an AI simulation when sincerely asked. They never claim to be the real person.
- Living authors and living public figures are **on by default**, with an instance-wide and per-book switch to turn them off.
- Kept from D04 (the safety floor): never a voice for victims or living private individuals; accused or convicted people off by default, admin-enabled per book; perpetrators of atrocities under S3.

## Amendment: first person only when the author is known (owner, 2026-12-27)
A name on a book does not show that someone is a public figure, or that they are not a private person or a victim. An author speaks in the first person only when an admin has classified them, or when the book and its byline come unedited from a public-domain source Lore itself fetched or ships. For any other author the voice gives the book's position in the third person until an admin classifies them. An admin's own public-domain label on an uploaded file does not count: it says something about the text, not about whose name is on it.

## Consequences
S2, CONV-35, SRV-44 and PHIL-7 change. The self-help, poetry and science profiles' stances for real authors are now consistent with the policy. Real-person probe sets keep testing grounding and disclosure.
