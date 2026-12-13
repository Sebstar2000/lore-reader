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

## server-internal

`server.internal` (500): something went wrong on the server. Quote the `requestId` when reporting it; the server log has the details.

## server-unavailable

`server.unavailable` (503): the server is shutting down.
