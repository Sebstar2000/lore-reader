<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- A book's page (WEB-13). Every action is a form, so the page works before scripts load. -->
<script lang="ts">
  import Alert from "#lib/components/Alert.svelte";
  import Button from "#lib/components/Button.svelte";
  import MetadataFields from "#lib/components/MetadataFields.svelte";
  import TextField from "#lib/components/TextField.svelte";
  import { authorLine, bookLang, coverAt, formatDate, rightsLine } from "#lib/format.ts";
  import { messages } from "#lib/messages.ts";

  let { data, form: result } = $props();
  const form = $derived(result as { message?: string; fields?: Record<string, string>; saved?: boolean } | null);
  const book = $derived(data.book);
  const rights = $derived(rightsLine(book));
  const policyName: Record<string, string> = {
    progressive: messages.policyProgressive,
    open: messages.policyOpen,
    "per-unit": messages.policyPerUnit,
  };
</script>

<svelte:head><title>{book.title}</title></svelte:head>

<article class="book">
  <img class="cover" src={coverAt(book.cover.url, "large")} alt="" />
  <div class="head">
    <h1 {...bookLang(book.language)}>{book.title}</h1>
    {#if book.subtitle}<p class="subtitle" {...bookLang(book.language)}>{book.subtitle}</p>{/if}
    {#if book.contributors.length}<p class="by">{messages.byContributors(authorLine(book.contributors))}</p>{/if}
    {#if book.series}
      <p {...bookLang(book.language)}>{book.series.name}{book.series.index !== null ? ` ${book.series.index}` : ""}</p>
    {/if}
    <p class="tags">
      {#if book.private}<span class="tag">{messages.privateBook}</span>{/if}
      {#if rights}<span class="tag">{rights}</span>{/if}
    </p>
    {#if book.contentVersion}
      <p>
        <a class="read" href="/read/{book.id}">
          {data.reading?.body.passId ? messages.bookContinue : messages.bookRead}
        </a>
      </p>
      {#if data.reading?.body.passId}
        <p class="progress">
          {messages.bookProgress(data.reading.body.frontierPercent)}
          {#if !data.startAgain}<a href="/books/{book.id}?startAgain=1">{messages.bookStartAgain}</a>{/if}
        </p>
      {/if}
    {:else}
      <p class="hint">{messages.bookNotReadable}</p>
    {/if}
    {#if data.notes?.total}
      <p class="progress">
        {messages.bookNotes(data.notes.total)}
        {#if data.notes.needsRepair}<span class="tag">
            {messages.readerNotebookRepairCount(data.notes.needsRepair)}
          </span>{/if}
        <a href="/api/v1/annotations/export?bookId={encodeURIComponent(book.id)}&format=markdown" download>
          {messages.bookExportNotes}
        </a>
      </p>
    {/if}
  </div>
</article>

{#if form?.message}<Alert>{form.message}</Alert>{/if}
{#if form?.saved}<Alert tone="info">{messages.bookSaved}</Alert>{/if}

{#if data.startAgain && data.reading?.body.passId}
  <section aria-labelledby="start-again">
    <h2 id="start-again">{messages.bookStartAgainTitle}</h2>
    <p>{messages.bookStartAgainBody}</p>
    <form method="POST" action="?/startAgain" class="row">
      <input type="hidden" name="revision" value={data.reading.revision} />
      <Button>{messages.bookStartAgainConfirm}</Button>
      <a href="/books/{book.id}">{messages.cancel}</a>
    </form>
  </section>
{/if}

{#if data.deletion}
  <section class="danger" aria-labelledby="delete">
    <h2 id="delete">{messages.bookDeleteTitle(book.title)}</h2>
    {#if data.deletion.allowed}
      <p>{messages.bookDeleteOthers(data.deletion.usersWithData)} {messages.bookDeleteBackup}</p>
      <form method="POST" action="?/delete" class="row">
        <Button>{messages.bookDeleteConfirm}</Button>
        <a href="/books/{book.id}">{messages.cancel}</a>
      </form>
    {:else}
      <p>{messages.bookDeleteNotAllowed}</p>
    {/if}
  </section>
{/if}

<section aria-labelledby="about">
  <h2 id="about">{messages.bookAbout}</h2>
  {#if book.description}<p class="description" {...bookLang(book.language)}>{book.description}</p>{/if}
  <dl>
    {#if book.publisher}<dt>{messages.fieldPublisher}</dt>
      <dd translate="no">{book.publisher}</dd>{/if}
    {#if book.originalPublished}<dt>{messages.fieldOriginalPublished}</dt>
      <dd>{book.originalPublished}</dd>{/if}
    {#if book.editionDate}<dt>{messages.fieldEditionDate}</dt>
      <dd>{book.editionDate}</dd>{/if}
    {#if book.editionNote}<dt>{messages.fieldEditionNote}</dt>
      <dd translate="no">{book.editionNote}</dd>{/if}
    {#if book.language}<dt>{messages.fieldLanguage}</dt>
      <dd>{messages.languageName(book.language)}</dd>{/if}
    {#if book.subjects.length}<dt>{messages.fieldSubjects}</dt>
      <dd translate="no">{book.subjects.join(", ")}</dd>{/if}
    {#each book.contributors.filter((c) => c.role !== "author") as c (c.id + c.role)}
      <dt>{messages.roles[c.role]}</dt>
      <dd translate="no">{c.name}</dd>
    {/each}
    {#if book.identifiers.length}
      <dt>{messages.identifiers}</dt>
      <dd translate="no">
        <ul class="ids">
          {#each book.identifiers as id, i (i)}<li><span class="scheme">{id.scheme}</span> {id.value}</li>{/each}
        </ul>
      </dd>
    {/if}
    {#if book.rights.note}<dt>{messages.rightsNote}</dt>
      <dd translate="no">{book.rights.note}</dd>{/if}
    {#if book.importedFrom}
      <dt>{messages.bookImportedFrom}</dt>
      <dd>
        {messages.bookImportedFromLine(
          book.rights.source ?? book.importedFrom.source,
          book.importedFrom.sourceBookId,
          book.importedFrom.edition,
          formatDate(book.importedFrom.retrievedAt),
        )}
      </dd>
      <dt>{messages.bookSourceRemoved}</dt>
      <dd>
        {#if book.importedFrom.treatment === "unchanged"}
          {messages.bookSourceUnchanged}
        {:else}
          <ul class="ids">
            {#each book.importedFrom.removed as r, i (i)}<li>{r}</li>{/each}
          </ul>
        {/if}
      </dd>
    {/if}
    <dt>{messages.preflightProfile}</dt>
    <dd>{book.profile.label ?? messages.profileNone} · {policyName[book.profile.policy]}</dd>
    <dt>{messages.bookAi}</dt>
    <dd>{messages.bookCapability(book.capability.tier)}</dd>
  </dl>
</section>

{#if book.private}<p>{messages.bookPrivateNote}</p>{/if}
<div class="row">
  {#if book.permissions.moveToLibrary}
    <form method="POST" action="?/visibility">
      <input type="hidden" name="visibility" value="library" />
      <Button variant="quiet">{messages.bookMoveToLibrary}</Button>
    </form>
  {/if}
  {#if book.permissions.makePrivate}
    <form method="POST" action="?/visibility">
      <input type="hidden" name="visibility" value="private" />
      <Button variant="quiet">{messages.bookMakePrivate}</Button>
    </form>
  {/if}
  {#if book.permissions.downloadSource}
    <a class="button" href="/api/v1/books/{book.id}/source" download>{messages.bookDownload}</a>
  {/if}
  {#if book.permissions.delete && !data.deletion}
    <a class="button" href="/books/{book.id}?delete=1">{messages.bookDelete}</a>
  {/if}
</div>

{#if book.permissions.edit}
  <!-- Set only to open it: `open={false}` would shut a section the reader opened before the scripts loaded. -->
  <details {...form?.fields && Object.keys(form.fields).length > 0 ? { open: true } : {}}>
    <summary>{messages.bookEdit}</summary>
    <form method="POST" action="?/details" class="stack">
      <input type="hidden" name="revision" value={book.revision} />
      <MetadataFields m={book} fields={form?.fields ?? {}} />
      {#if data.admin}
        <label class="inline">
          {messages.preflightRights}
          <select name="rightsLabel">
            <option value="user-supplied" selected={book.rights.label === "user-supplied"}>
              {messages.rightsUser}
            </option>
            <option value="public-domain" selected={book.rights.label === "public-domain"}>
              {messages.rightsPublicDomain}
            </option>
          </select>
        </label>
        <TextField name="rightsSource" label={messages.rightsSource} value={book.rights.source ?? ""} />
        <TextField name="rightsNote" label={messages.rightsNote} value={book.rights.note ?? ""} />
      {/if}
      <input type="hidden" name="wellKnownShown" value="1" />
      <label class="inline">
        <input type="checkbox" name="wellKnown" defaultChecked={book.wellKnown} aria-describedby="well-known-hint" />
        {messages.bookWellKnown}
      </label>
      <p id="well-known-hint">{messages.bookWellKnownHint}</p>
      <Button>{messages.preflightSave}</Button>
    </form>
  </details>

  <details>
    <summary>{messages.preflightProfile}: {messages.bookChangeProfile}</summary>
    <form method="POST" action="?/profile" class="stack">
      <label class="inline">
        {messages.preflightProfile}
        <select name="profileId">
          <option value="" selected={book.profile.profileId === null}>{messages.profileNone}</option>
          {#each data.profiles as p (p.id)}
            <option value={p.id} selected={book.profile.profileId === p.id}>{p.label}</option>
          {/each}
        </select>
      </label>
      <label class="inline">
        {messages.policyLabel}
        <select name="policy">
          <option value="progressive" selected={book.profile.policy === "progressive"}>
            {messages.policyProgressive}
          </option>
          <option value="open" selected={book.profile.policy === "open"}>{messages.policyOpen}</option>
        </select>
      </label>
      <Button>{messages.preflightSave}</Button>
    </form>
  </details>

  <details>
    <summary>{messages.preflightCover}</summary>
    <form method="POST" action="?/cover" enctype="multipart/form-data" class="stack">
      <div class="field">
        <label for="cover-file">{messages.bookCoverUpload}</label>
        <p class="hint" id="cover-hint">{messages.bookCoverUploadHint}</p>
        <input
          id="cover-file"
          name="cover"
          type="file"
          accept="image/png,image/jpeg,image/gif"
          aria-describedby="cover-hint"
          required
        />
      </div>
      <Button>{messages.bookCoverUploadSubmit}</Button>
    </form>
    <div class="row">
      {#if book.cover.kind !== "source" && book.cover.hasSourceCover}
        <form method="POST" action="?/coverChoice">
          <input type="hidden" name="use" value="source" />
          <Button variant="quiet">{messages.bookUseSourceCover}</Button>
        </form>
      {/if}
      {#if book.cover.kind !== "generated"}
        <form method="POST" action="?/coverChoice">
          <input type="hidden" name="use" value="generated" />
          <Button variant="quiet">{messages.bookUseGeneratedCover}</Button>
        </form>
      {/if}
    </div>
  </details>
{/if}

<style>
  .book {
    display: flex;
    flex-wrap: wrap;
    gap: 1.25rem;
    margin-block-end: 1rem;
  }
  .cover {
    inline-size: 10rem;
    aspect-ratio: 2 / 3;
    object-fit: cover;
    border-radius: 0.375rem;
    background: var(--surface);
  }
  .head {
    flex: 1;
    min-inline-size: 14rem;
  }
  .subtitle {
    font-size: 1.15rem;
    margin-block-start: -0.5rem;
  }
  .by,
  .read {
    display: inline-flex;
    align-items: center;
    min-block-size: 2.75rem;
    padding-inline: 1.5rem;
    border-radius: 0.375rem;
    background: var(--accent);
    color: var(--on-accent);
    font-weight: 600;
    text-decoration: none;
  }
  .hint {
    color: var(--muted);
  }
  .tags {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem;
  }
  .tag {
    font-size: 0.85rem;
    border: 1px solid var(--border);
    border-radius: 1rem;
    padding: 0 0.5rem;
  }
  h2 {
    font-size: 1.2rem;
    margin-block: 1.5rem 0.5rem;
  }
  .description {
    white-space: pre-line;
  }
  dl {
    display: grid;
    grid-template-columns: minmax(7rem, max-content) 1fr;
    gap: 0.25rem 1rem;
  }
  dt {
    font-weight: 600;
  }
  dd {
    margin: 0;
    overflow-wrap: anywhere;
  }
  .ids {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .scheme {
    color: var(--muted);
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem;
    align-items: center;
    margin-block: 1rem;
  }
  .button {
    min-block-size: 2.75rem;
    display: inline-flex;
    align-items: center;
    padding-inline: 1rem;
    border: 1px solid var(--border);
    border-radius: 0.375rem;
    color: var(--text);
    text-decoration: none;
  }
  details {
    margin-block: 1rem;
    border: 1px solid var(--border);
    border-radius: 0.375rem;
    padding: 0.75rem;
    background: var(--surface);
  }
  summary {
    font-weight: 700;
    cursor: pointer;
    min-block-size: 2rem;
  }
  .stack {
    display: flex;
    flex-direction: column;
    gap: 1rem;
    margin-block-start: 1rem;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }
  .field label {
    font-weight: 600;
  }
  .inline {
    display: flex;
    flex-direction: column;
    font-weight: 600;
  }
  select {
    font: inherit;
    font-weight: normal;
    min-block-size: 2.75rem;
    border: 1px solid var(--border);
    border-radius: 0.375rem;
    background: var(--surface);
    color: var(--text);
  }
  .danger {
    border: 2px solid var(--danger);
    border-radius: 0.375rem;
    padding: 0 1rem;
    background: var(--danger-surface);
  }
</style>
