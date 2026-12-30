# Security policy

Lore Reader is self-hosted software that holds people's reading data, notes and AI provider keys. Please report security problems privately so they can be fixed before they are public.

## Reporting a vulnerability

Use GitHub's private vulnerability reporting: open the repository's **Security** tab and choose **Report a vulnerability**. Do not open a public issue, discussion or pull request for a security problem.

Please include what is affected, how to reproduce it, and the impact you expect. You will get an acknowledgement within seven days. Fixes are released as soon as practical, and you are credited in the release notes unless you prefer not to be.

## Scope

In scope: the server, web app, reading engine, Apple apps, API, container image and the CI configuration in this repository. Especially relevant are anything that lets a reader see another user's data or private books, anything that serves book text or knowledge past a reader's boundary (invariants B1 to B12 in [spec/foundation/invariants.md](spec/foundation/invariants.md)), and anything that exposes provider keys or other secrets.

Out of scope: instances run by other people (report to their admin), third-party AI providers, and problems that need an admin account on the instance being attacked.

## Supported versions

Until Release 1, only the newest [release](CHANGELOG.md) and the latest commit on `main` are supported. Security fixes come as a new release, not as patches to older ones.
