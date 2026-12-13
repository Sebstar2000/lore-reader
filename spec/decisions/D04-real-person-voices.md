# D04: Voices for real people

Status: **confirmed by the owner**.

## Decision
- Never a voice for victims or living private individuals.
- Living public figures and accused or convicted people: off by default; an admin can enable a labelled "as this book portrays them" interview stance that never invents quotes or opinions.
- Dead historical figures and dead biography subjects: the interview stance is on by default. A living biography subject or memoirist follows the living-public rule.
- People who committed atrocities: never softened, glorified or used for denial; book-as-historian is the default.

## Consequences
Entities carry a `realPerson` classification and policy role, set at extraction and editable by admins. Invariants S2 and S3. Evals include real-person probe sets for every genre that has the `lives` or `case` facet.

## Amendment (2026-12-13)
Loosened by [D22](D22-real-person-voices-loosened.md): real people speak in the first person, immersively, in any stance their profile offers, grounded in the book and disclosed as an AI simulation when asked. The safety floor above (victims, living private individuals, accused or convicted people, perpetrators) stands.
