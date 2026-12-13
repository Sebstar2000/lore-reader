# D20: Per-user shelves and supervised readers

Status: **confirmed by the owner** (2026-12-13, answering the independent review, question 5).

## Context
Book access was `library` or `private`. Children may use the household instance within the year, and school students possibly too. Retrofitting an access model touches every book read, so the review recommended deciding it now.

## Decision
- **Shelves for every user.** Each user has a personal shelf and access to the wider library shelf. Admins may make shared shelves (for example a children's shelf, or books not for the children) and grant membership. A user sees a book they own or a book on a shelf they belong to. A private book is one only on its owner's personal shelf.
- **Supervised accounts are designed now and built soon**, not necessarily at the start. The data model holds the `supervised` role, guardians, shelf memberships and per-user provider restrictions from the first schema. A supervised reader sees only granted shelves, uses only providers the admin marks as permitted for minors, and has real-person voices and the true-crime profile off by default.
- What a guardian may see of a supervised reader's activity, and the age and consent rules, are decided at the supervised-accounts milestone (see [open-decisions](../review/open-decisions.md)).

## Consequences
SRV-37 and P2 are restated in terms of shelves. Creating supervised users is rejected until their milestone. The first release's UI may show only "my shelf" and "library"; shared shelves arrive with supervised accounts at the latest.

## Amendment (2026-12-13, D25)
- A guardian sees reading progress only (books, how far, when), never conversations, notes or highlights; the supervised reader is told so.
- A guardian confirms age and consent at account creation; providers are restricted to those marked as permitted for minors.
- By default a supervised reader has every feature except real-person voices and the true-crime profile; guardians may change this.
- Shared shelves appear in the UI with supervised accounts (M27).
