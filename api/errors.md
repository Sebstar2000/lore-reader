# Error codes

Every API error is a problem-details object (`application/problem+json`) with a stable, dotted `code`. Clients branch on `code`, never on `title` or `detail`. Each code is spelled one way and means one thing. Its `type` links to the heading here.

Status rules: 401 when there is no valid session; 403 for a known resource the caller's role may not use; 404 for anything the caller may not know exists.

## route-not-found

`route.not-found` (404): no such route, or a resource the caller may not know exists.

## route-method-not-allowed

`route.method-not-allowed` (405): the route exists but not with this method. The `Allow` header lists the methods it has.

## auth-required

`auth.required` (401): the route needs a signed-in user (or a worker token) and the request has none, or it has expired or been revoked.

## access-forbidden

`access.forbidden` (403): the caller is signed in but their role may not use this route.

## validation-invalid

`validation.invalid` (400): the request is malformed. `fields` lists each problem with a `path` and a `code`.

## validation-body-too-large

`validation.body-too-large` (413): the body is larger than the route allows. It was refused before it was read.

## validation-unsupported-media-type

`validation.unsupported-media-type` (415): the body is not JSON.

## rate-limited

`rate.limited` (429): too many requests from this address or user. Wait for the `Retry-After` seconds.

## idempotency-mismatch

`idempotency.mismatch` (422): this `Idempotency-Key` was already used, within the last 24 hours, for a different request.

## idempotency-in-progress

`idempotency.in-progress` (409): a request with this `Idempotency-Key` is still running. Retry shortly; you will get its response. If the server stopped while it ran, the key stays reserved for 24 hours: use a new key.

## backup-not-found

`backup.not-found` (404): there is no backup with this id.

## auth-sign-in-failed

`auth.sign-in-failed` (401): the username, email or password is not right, or the account is disabled. The answer is the same whether or not the account exists.

## auth-wrong-password

`auth.wrong-password` (403): the current password given to change a password is not right.

## auth-cross-origin

`auth.cross-origin` (403): an unsafe request (POST, PUT, PATCH, DELETE) without a bearer token did not come from the instance's own origin. Browsers send `Origin`; other clients must send the instance's origin or use a bearer token.

## setup-required

`setup.required` (503): first-run setup is not complete, so only health and setup routes answer. Open the setup URL printed in the server log.

## setup-complete

`setup.complete` (409): setup was already completed; it can happen once only.

## setup-invalid-token

`setup.invalid-token` (403): the setup token is not right. The current token is in the server log (or is the `LORE_SETUP_TOKEN` you set).

## invite-invalid

`invite.invalid` (404): the invite or reset link does not exist, has expired, was revoked or was already used. The answer is the same in every case.

## invite-not-found

`invite.not-found` (404): there is no invite with this id.

## invite-already-used

`invite.already-used` (409): the invite was already used, so it cannot be revoked.

## session-not-found

`session.not-found` (404): you have no live session with this id.

## users-username-taken

`users.username-taken` (409): another account has this username (compared case-insensitively).

## users-email-taken

`users.email-taken` (409): another account has this email address (compared case-insensitively).

## users-supervised-not-enabled

`users.supervised-not-enabled` (422): supervised accounts are not available yet.

## users-last-admin

`users.last-admin` (409): the change would leave the instance with no active admin.

## users-not-found

`users.not-found` (404): there is no user with this id.

## book-not-found

`book.not-found` (404): there is no book with this id that you can access. A book you cannot access answers exactly as one that does not exist.

## book-visibility-not-allowed

`book.visibility-not-allowed` (403): only a book's owner may move it to the library, and only an admin may make a library book private.

## book-visibility-conflict

`book.visibility-conflict` (409): the change cannot be made. Only a private book can move to the library; a book cannot be made private when it has no owner or other readers have reading state or notes on it. `detail` says which.

## dev-login-refused

`dev.login-refused` (403): the dev-agent sign-in refused the request; `detail` gives the reason. It only works in development on a loopback address.

## server-internal

`server.internal` (500): something went wrong on the server. Quote the `requestId` when reporting it; the server log has the details.

## server-unavailable

`server.unavailable` (503): the server is shutting down.
