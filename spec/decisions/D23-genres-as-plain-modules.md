# D23: First genres as plain modules; the contract at the third genre

Status: **confirmed by the owner** (2026-12-13, answering review section 4.4).

## Decision
- Fiction and philosophy are built as plain modules with the abstraction they genuinely share pulled out as they go (kind and type registry, pass scheduling, persona data, future-term contributions, the horizon hook).
- The facet contract in [genres/README](../genres/README.md) is the target design. It becomes a formal, versioned contract when the third genre is built, revised by what the first two taught.
- The data model shapes settled on 2026-12-13 (entity payload, `knownBy`, `storyTime`, open kind sets) stay; they are what makes this safe.
- The seven later profiles are design sketches until their milestone.

## Consequences
No registry versioning, extension mechanism or third-party facet API in Release 1. Area code may call the two modules directly through a thin registry, but must still never branch on a book's or genre's name (CONV-6, PHIL-1 hold in spirit: declarations, not `if genre == ...`).
