# D17: First audience and order of work

Status: **confirmed by the owner** (2026-12-13, answering the independent review, questions 1 and 7).

## Context
The review asked who the first release is for. If it is the owner's household, native-first is reasonable; if it is other self-hosters, a web version should come first. The earlier Lore aimed first at students with assigned reading; the rebuild had silently changed its first user.

## Decision
- The first audience is the owner's **beta household**: one self-hosted instance on the owner's own deployed machine, with access given to testers and people close to the owner.
- **Web first.** The server and web reader are built first. The Apple apps are built once a web version is running, and remain part of the first release.
- The change of first user from students to a household is deliberate. Children and school students follow within the year (D20).
- The name **Lore Reader** is kept. Earlier searches looked clear; it may be renamed later if a problem appears.

## Consequences
The roadmap must put the web reader and the first bounded answer before any Apple work. The roadmap re-plan itself is waiting on the owner's answers to the review's roadmap and scope questions; until then, this order overrides the order in [roadmap.md](../roadmap.md) where they conflict. D09's "native first" is read as "native apps in the first release", not as an order of work.
