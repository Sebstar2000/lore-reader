# Error codes

Every API error is a problem-details object (`application/problem+json`) with a stable, dotted `code`. Clients branch on `code`, never on `title` or `detail`. Each code is spelled one way and means one thing. Its `type` links to the heading here.

Status rules: 401 when there is no valid session; 403 for a known resource the caller's role may not use; 404 for anything the caller may not know exists.

## route-not-found

`route.not-found` (404): no such route, or a resource the caller may not know exists.

## route-method-not-allowed

`route.method-not-allowed` (405): the route exists but not with this method. The `Allow` header lists the methods it has.

## route-bad-target

`route.bad-target` (400): the request address is not a plain path on this instance.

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

## users-disabled

`users.disabled` (409): the account is disabled, so no reset link can be made for it. Turn it back on first.

## users-not-found

`users.not-found` (404): there is no user with this id.

## book-not-found

`book.not-found` (404): there is no book with this id that you can access. A book you cannot access answers exactly as one that does not exist.

## book-visibility-not-allowed

`book.visibility-not-allowed` (403): only a book's owner may move it to the library, and only an admin may make a library book private.

## book-visibility-conflict

`book.visibility-conflict` (409): the change cannot be made. Only a private book can move to the library; a book cannot be made private when it has no owner or other readers have reading state or notes on it. `detail` says which.

## book-not-allowed

`book.not-allowed` (403): you may not change, delete or download this book. Only a book's owner or an admin may edit its metadata, cover or profile, or download its source; a library book with other readers' data on it can be deleted only by an admin.

## book-stale-revision

`book.stale-revision` (409): the book changed since you loaded it. Reload it and make the change again.

## book-rights-not-allowed

`book.rights-not-allowed` (403): only an admin (or an importer) may label a book public domain.

## book-cover-invalid

`book.cover-invalid` (422): the uploaded image cannot be used as a cover. Covers must be PNG, JPEG or GIF images within the image size limit; `detail` says what was wrong.

## contributor-not-found

`contributor.not-found` (404): there is no contributor with this id.

## contributor-name-taken

`contributor.name-taken` (409): another contributor already has this name. Merge the two instead.

## notice-not-found

`notice.not-found` (404): there is no such notice for you, or it was already dismissed.

## sample-not-found

`sample.not-found` (404): there is no bundled sample book with this id.

## sample-failed

`sample.failed` (500): the bundled sample book could not be imported. The server log has the reason.

## importer-not-found

`importer.not-found` (404): there is no importer with this id. As a job error: the source's mirror has no such book or file.

## importer-disabled

`importer.disabled` (409): an admin has not enabled this public-domain source.

## importer-no-catalogue

`importer.no-catalogue` (409): the source's catalogue has not been downloaded yet. An admin can refresh it.

## importer-refreshing

`importer.refreshing` (409): the source's catalogue is already being refreshed.

## importer-book-not-found

`importer.book-not-found` (404): the source's cached catalogue has no book with this id.

## importer-excluded

`importer.excluded` (422): the source does not mark this book as public domain in the US (for example, it is copyrighted and distributed by permission), so it is not imported. Also a job error.

## importer-job-not-found

`importer.job-not-found` (404): there is no importer job with this id among yours.

## importer-source-failed

`importer.source-failed` (job error only): the source could not be reached, answered with an error, or sent a file that could not be read. Try again later.

## importer-failed

`importer.failed` (job error only): the fetch failed for another reason. The server log has it.

## import-not-found

`import.not-found` (404): there is no import with this id that you can see. Imports are visible only to the account that started them.

## import-forbidden

`import.forbidden` (403): this account may not import books. Supervised accounts cannot upload (until supervised libraries arrive), and only a book's owner or an admin may re-import it.

## import-library-admins-only

`import.library-admins-only` (403): on this instance only admins add books to the library (the "members may add books to the library" setting is off). Add the book as a private book instead; an admin can move it to the library. Checked when the upload starts and again at confirm.

## import-quota-exceeded

`import.quota-exceeded` (413): adding this private book would go over your storage quota for private books. Checked when the upload starts and again at confirm.

## import-too-many-open

`import.too-many-open` (409): this account has too many imports waiting to be confirmed or cancelled. Finish some of them first.

## import-disk-full

`import.disk-full` (507): the server's disk is nearly full, so it takes no more uploads or books. An import waiting for confirmation is kept. An admin can free space or make the disk larger.

## import-unsupported-format

`import.unsupported-format` (415): the file is not an EPUB or plain-text file. PDF, MOBI, AZW and DOCX are recognised and refused; `detail` names the format when known.

## import-drm-protected

`import.drm-protected` (422): the EPUB is protected by DRM. Lore never removes DRM; import a DRM-free copy instead.

## import-archive-limits

`import.archive-limits` (422): the file is outside the upload limits: too large, too many archive entries, too much unpacked data or a suspicious compression ratio. `detail` says which limit.

## import-invalid-file

`import.invalid-file` (422): the file cannot be read: a damaged archive, an unsafe entry path, an encrypted entry, or an EPUB without a readable package document. `detail` says why.

## import-duplicate

`import.duplicate` (409): you can already see a book with this exact file. `bookId` names it; repeat the upload with `allowDuplicate=true` to import a second copy anyway.

## import-policy-needs-units

`import.policy-needs-units` (409): the book's policy is `per-unit` (chosen, or kept from the book on a re-import) but the text will have no units. Choose another policy in the preflight, or keep the detected units.

## import-in-progress

`import.in-progress` (409): another import of this book is still being received or converted. Wait for it to finish or cancel it.

## import-not-awaiting-confirmation

`import.not-awaiting-confirmation` (409): the import is not in the `awaiting-confirmation` state, so its preflight cannot be edited, confirmed or cancelled. `GET` the import to see its state.

## import-stale-revision

`import.stale-revision` (409): the preflight changed since you last read it (`revision` does not match). Read the import again and reapply your edits.

## import-conflict

`import.conflict` (409): the book changed while the import was open (its text was replaced, or it has no text to replace). Start the re-import again.

## text-unknown-content-version

`text.unknown-content-version` (404): the book has no content version with this id. Lore never substitutes another version; use the book's `contentVersion` or remap.

## text-unknown-section

`text.unknown-section` (404): the content version has no section with this id.

## text-invalid-locator

`text.invalid-locator` (400): the locator does not point into the content version: the block does not exist or the offset is outside its text.

## text-unknown-asset

`text.unknown-asset` (404): the book has no image with this id.

## dev-login-refused

`dev.login-refused` (403): the dev-agent sign-in refused the request; `detail` gives the reason. It only works in development on a loopback address.

## server-internal

`server.internal` (500): something went wrong on the server. Quote the `requestId` when reporting it; the server log has the details.

## server-busy

`server.busy` (503): too many passwords or cover images are being checked at once. Wait for the `Retry-After` seconds.

## server-unavailable

`server.unavailable` (503): the server is shutting down.

## sync-owner-mismatch

`sync.owner-mismatch` (409): the signed-in user is not the owner the client named in `expectedOwner` (SYNC-9). Nothing was applied. Clients stop the flush and treat it as an account switch.

## sync-cursor-expired

`sync.cursor-expired` (410): the cursor is older than the tombstone retention period (SO1). Pull again without a cursor, keeping dirty local records.

## reading-conflict

`reading.conflict` (409): the reading state changed since the revision the request named. Nothing was applied; `record` carries the current state.

## reading-stale-basis

`reading.stale-basis` (409): a "Mark as read up to here" was captured before the reader started the book again or moved their progress back (SYNC-25a). Nothing was applied; `record` carries the current state. Reading reports with a stale basis are not refused as a whole: each is rejected with reason `stale-basis` and `position` is `stale`.

## reading-confirmation-required

`reading.confirmation-required` (400): moving progress back and starting again need `confirmed: true`, sent only after the reader confirmed.

## reading-not-behind

`reading.not-behind` (400): "Move my progress back" was given a point past the frontier. Use "Mark as read up to here" to move forward.

## reading-unknown-content-version

`reading.unknown-content-version` (404): the request names a content version the server no longer has (B12). Reopen the book; queued reports for that version are dropped.

## reading-invalid-locator

`reading.invalid-locator` (400): a locator does not resolve in the named content version.

## reading-remap-failed

`reading.remap-failed` (409): the book's text changed and the point, or the stored reading state, could not be carried to the current version (SYNC-26). Nothing moved.

## boundary-unavailable

`boundary.unavailable` (409): Lore cannot work out how far the reader has read in this book, so it refuses rather than answer unbounded (B12). `reason` is one of `no-content-version`, `unresolvable-locator`, `remap-failed` or `missing-policy`. Reopening the book usually clears it.

## boundary-scope-empty

`boundary.scope-empty` (409): no book in the requested scope can be used: each was dropped (not accessible) or its boundary failed. `excluded` names the failed books and their reasons.

## context-selection-outside-boundary

`context.selection-outside-boundary` (409): the selected passage ends past how far the reader has read (BND-34, CONV-18). Clients offer "Mark as read up to here?" or an earlier passage.

## context-selection-outside-horizon

`context.selection-outside-horizon` (409): the reader has read the selected passage, but the character they are talking to was not there for it and has not been told (BND-22, FIC-4). Clients suggest asking the book instead.

## context-selection-outside-scope

`context.selection-outside-scope` (409): the turn asks for an answer from one part of the book only (`unitFocus.only`), and the selected passage is not in that part (philosophy-and-essays §4.1). Nothing was sent. Clients offer to remove the passage or the limit.

## context-voice-unavailable

`context.voice-unavailable` (409): the voice is not available at the reader's boundary (B9), for example a character not met yet.

## context-capability-missing

`context.capability-missing` (409): the voice needs book data that has not been prepared yet (for example a character's dossier).

## context-budget-refused

`context.budget-refused` (409): the question and selection alone do not fit the turn's token budget (BND-37, RL3). Nothing was sent.

## context-draft-outdated

`context.draft-outdated` (409): an answer that was cut off cannot be continued, because it rests on something this voice may not use now, or cannot show what it rests on (B10, BND-29). Nothing was sent. Asking for the answer again works.

## ai-data-ack-required

`ai.data-ack-required` (409): the catalogue's data notes say this provider may use the inputs it is sent (`opt-out`, `yes` or `unknown`), and nobody has acknowledged that for this provider yet (AI-36). `data` holds the notes. Send the request again with `acknowledgeDataPolicy: true` to bind it.

## ingestion-budget-exceeded

`ingestion.budget-exceeded` (409): the run's high estimate (or the ceiling set) does not fit what is left in the instance budget, so it was not approved (ING-13). The job stays waiting; raise the budget or set a lower ceiling.

## ingestion-no-binding

`ingestion.no-binding` (409): a role the run needs (usually `extract`) has no model bound, so it cannot be planned or approved. Bind a model in the AI settings and plan it again.

## ingestion-not-waiting

`ingestion.not-waiting` (409): the job is not in a state that allows this, for example approving a job that already finished or was cancelled.

## ingestion-plan-changed

`ingestion.plan-changed` (409): the approval named a preview revision that is no longer current: the plan, its estimate, or the models and providers its text would go to changed since the admin saw it (ING-12, D27). Nothing was approved; load the preview again and approve what it shows.

## policy-spoilers

`policy.spoilers` (409): the list names the people in a whole book and their roles, which can spoil it for an admin who is also a reader (SRV-44). Ask again with `reveal=true` once the person has clicked through the warning for that book.

## conversation-not-found

`conversation.not-found` (404): no such conversation for the caller (another user's conversation reads the same, P1).

## conversation-voice-unavailable

`conversation.voice-unavailable` (409): the voice is not available under the reader's boundary, or the stance is not offered for it (B9, CONV-10). Nothing is said about voices beyond the boundary.

## conversation-voice-disabled

`conversation.voice-disabled` (409): an admin has switched this voice, or the stance asked for, off for this book or the whole library (S6, SRV-43). It is checked on every turn, so an open conversation can meet it; nothing is sent to a model, and the conversation stays readable. Choose another voice or stance.

## conversation-no-provider

`conversation.no-provider` (409): no chat model is set up (RL1, CONV-46). Reading and notes still work; an admin can bind a chat model.

## conversation-budget-exhausted

`conversation.budget-exhausted` (409): the turn's cost estimate does not fit what is left in the budget (RL3, CONV-44). `budget` names it, `resetsAt` says when it resets and `raisedBy` who can raise it. Nothing was sent; Lore never switches to another model.

## conversation-rate-limited

`conversation.rate-limited` (429): the reader sent more turns than the per-minute or per-hour limit allows (CONV-43). `Retry-After` and `retryAt` say when to try again. The limit survives restarts.

## conversation-turn-in-progress

`conversation.turn-in-progress` (409): a reply in this conversation is still being written (CONV-11). Wait for it or stop it.

## conversation-input-too-long

`conversation.input-too-long` (400): the message is empty or longer than the instance allows (`max`, CONV-45).

## conversation-too-many-participants

`conversation.too-many-participants` (400): more voices than a conversation may have (`max`, CONV-45). Until compare and ensembles, a conversation has one voice.

## conversation-selection-invalid

`conversation.selection-invalid` (400): the selected passage does not resolve in the book's current text, or is not in this conversation's books (CONV-17). The same answer meets a `unitFocus` that names a unit the book does not have.

## conversation-position-unresolvable

`conversation.position-unresolvable` (409): the page on screen sent with a turn or a transcript request does not resolve in the book's current text, or names a book outside the conversation (CONV-17, BND-34). It is refused rather than answered from the stored reading position; an absent range keeps the stored one.

## conversation-collapsed

`conversation.collapsed` (409): the exchange was made when the reader had read further than they have now (B5). Regenerating, continuing, resuming or retrying it would send or show text from later in the book, so it is refused with no model call; it comes back when the reader reaches that point again.

## conversation-not-latest

`conversation.not-latest` (409): only the latest reply can be regenerated, and only the latest exchange deleted once its reply has ended (CONV-13, CONV-14).

## conversation-conflict

`conversation.conflict` (409): the conversation changed since the revision the client sent, or a create reused an id that is taken. Reload and try again.

## conversation-boundary-unavailable

`conversation.boundary-unavailable` (409): the boundary could not be computed for a reason the boundary service did not name (B12). Usually `boundary.unavailable` is sent instead.
