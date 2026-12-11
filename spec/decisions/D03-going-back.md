# D03: The boundary when the reader goes back

Status: **confirmed by the owner** (refines previous decision 8).

## Context
The previous rule was "the boundary follows where the reader is now". On its own it lets a peek ahead move the boundary forward, and it leaves chat history written at a later point in the context.

## Options
1. Boundary = current position only.
2. Boundary = min(position, frontier), where the frontier is the furthest point actually read, plus explicit overrides.
3. Boundary = frontier (everything ever read).

## Decision
Option 2 for the progressive policy. The frontier advances by reading, not by jumping; a large jump asks "Mark as read up to here?". Turns made under a later boundary are excluded from context and collapsed in the transcript. "Use my furthest point", "whole book" and "only up to here" are explicit, per conversation and visible.

## Consequences
Reading state stores both position and frontier (invariants B1, B2, B5, B6, B8). Clients must report reading movement precisely enough for the server to compute the frontier.
