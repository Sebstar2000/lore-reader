<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- The per-book notebook in the reader (NOTE-14): highlights, notes and bookmarks in book order or by date,
     filtered by kind, colour, tag and status, each linking back to its place. Items whose anchor could not be
     placed after the book changed sit in "Needs repair" with their quote and note, never hidden (NOTE-9), and
     can be confirmed, reattached, kept without a place or deleted (NOTE-10). Earlier versions of note text
     from sync conflicts can be restored (NOTE-43). Export: JSON, Markdown, Web Annotation (NOTE-30, 31). -->
<script lang="ts">
  import { HIGHLIGHT_COLOURS, type Locator } from "@lore/api";
  import { messages } from "#lib/messages.ts";
  import type { AnnotationStore, NotebookItem, Outcome } from "./store.svelte.ts";

  interface Props {
    store: AnnotationStore;
    /** The content version the reader shows (NOTE-13). */
    contentVersion: string;
    /** The item to open first (a tapped highlight). */
    focusId: string | null;
    ongo: (at: Locator) => void;
    onreattach: (item: NotebookItem) => void;
  }
  let { store, contentVersion, focusId, ongo, onreattach }: Props = $props();

  let kind = $state("");
  let colour = $state("");
  let tag = $state("");
  let status = $state("");
  let sort = $state<"book" | "date">("book");
  // svelte-ignore state_referenced_locally
  let editing = $state<string | null>(focusId);
  let draft = $state({ noteText: "", title: "", colour: "yellow", tags: "" });
  let notice = $state("");
  let busy = $state(false);

  const tagName = (id: string): string | undefined => {
    let t = store.tags.find((x) => x.id === id);
    for (let i = 0; i < 10 && t?.mergedInto; i++) t = store.tags.find((x) => x.id === t!.mergedInto) ?? t;
    return t?.name;
  };
  const finalTag = (id: string): string => {
    let t = store.tags.find((x) => x.id === id);
    for (let i = 0; i < 10 && t?.mergedInto; i++) t = store.tags.find((x) => x.id === t!.mergedInto) ?? t;
    return t?.id ?? id;
  };
  const liveTags = $derived(store.tags.filter((t) => !t.mergedInto));
  /** The book can be opened: places in the text, Go to and reattaching make sense (NOTE-40). */
  const available = $derived(store.notebook?.book.available !== false);

  const filtered = $derived(
    store.items
      .filter((i) => !kind || i.body.kind === kind)
      .filter((i) => !colour || i.body.colour === colour)
      .filter((i) => !tag || (i.body.tagIds ?? []).some((t) => finalTag(t) === tag))
      .filter((i) => !status || (status === "needs-repair" ? i.needsRepair : i.body.status === status))
      .toSorted((a, b) =>
        sort === "date"
          ? b.createdAt.localeCompare(a.createdAt)
          : a.point && b.point
            ? a.point.seq - b.point.seq || a.point.offset - b.point.offset
            : a.point
              ? -1
              : b.point
                ? 1
                : a.createdAt.localeCompare(b.createdAt),
      ),
  );
  const repair = $derived(filtered.filter((i) => i.needsRepair));
  const loose = $derived(filtered.filter((i) => i.body.detached));
  const placed = $derived(filtered.filter((i) => !i.needsRepair && !i.body.detached));

  function where(i: NotebookItem): string {
    const l = i.location;
    if (!l) return "";
    const section = l.sectionTitle ?? (l.chapter !== null ? `Chapter ${l.chapter}` : "");
    return [section, `${Math.round(l.percentage)}%`].filter(Boolean).join(" · ");
  }

  function startEdit(i: NotebookItem): void {
    editing = i.id;
    draft = {
      noteText: i.body.noteText ?? "",
      title: i.body.title ?? "",
      colour: i.body.colour ?? "yellow",
      tags: (i.body.tagIds ?? [])
        .map(tagName)
        .filter((x): x is string => !!x)
        .join(", "),
    };
  }

  function say(o: Outcome): void {
    notice =
      o === "restored"
        ? messages.notebookRestored
        : o === "changed-elsewhere"
          ? messages.notebookChangedElsewhere
          : o === "failed"
            ? messages.notebookFailed
            : "";
  }

  async function save(i: NotebookItem): Promise<void> {
    busy = true;
    const tagIds: string[] = [];
    for (const name of draft.tags.split(",")) {
      const id = name.trim() ? await store.tag(name) : null;
      if (id && !tagIds.includes(id)) tagIds.push(id);
    }
    const set: Record<string, unknown> = {};
    const clear: string[] = [];
    const text = draft.noteText.trim();
    if (text !== (i.body.noteText ?? "")) {
      if (text) set["noteText"] = text;
      else if (i.body.noteText !== undefined) clear.push("noteText");
    }
    if (i.body.kind === "highlight" && draft.colour !== i.body.colour) set["colour"] = draft.colour;
    if (i.body.kind === "bookmark") {
      const title = draft.title.trim();
      if (title !== (i.body.title ?? "")) {
        if (title) set["title"] = title;
        else if (i.body.title !== undefined) clear.push("title");
      }
    }
    const before = [...(i.body.tagIds ?? [])].sort().join();
    if ([...tagIds].sort().join() !== before) {
      if (tagIds.length) set["tagIds"] = tagIds;
      else if (i.body.tagIds !== undefined) clear.push("tagIds");
    }
    if (Object.keys(set).length || clear.length) say(await store.update(i.id, { set: set as never, clear }));
    busy = false;
    if (!notice) editing = null;
  }

  async function remove(i: NotebookItem): Promise<void> {
    if (i.body.noteText && !window.confirm(messages.notebookDeleteConfirm)) return;
    busy = true;
    say(await store.remove(i.id));
    busy = false;
  }

  async function confirmMatch(i: NotebookItem): Promise<void> {
    busy = true;
    // Writing the anchor back in the current version is how the reader confirms it (NOTE-10).
    say(await store.update(i.id, { set: { anchor: i.body.anchor as never }, clear: [] }));
    busy = false;
  }

  async function detach(i: NotebookItem): Promise<void> {
    busy = true;
    say(await store.update(i.id, { set: { detached: true }, clear: [] }));
    busy = false;
  }

  async function restore(i: NotebookItem, field: string, text: unknown): Promise<void> {
    busy = true;
    say(await store.update(i.id, { set: { [field]: text as never }, clear: [] }));
    busy = false;
  }

  const exportHref = (format: string): string =>
    `/api/v1/annotations/export?bookId=${encodeURIComponent(store.bookId)}&format=${format}`;

  $effect(() => {
    if (!focusId) return;
    // A tapped highlight: bring its entry into view.
    queueMicrotask(() => document.getElementById(`nb-${focusId}`)?.scrollIntoView({ block: "nearest" }));
  });
</script>

{#snippet item(i: NotebookItem)}
  <li id="nb-{i.id}" class="item" class:focus={i.id === focusId}>
    <div class="meta">
      {#if i.body.kind === "highlight"}
        <span class="swatch {i.body.colour}" aria-hidden="true"></span>
        <span>{messages.notebookKinds["highlight"]}, {messages.colourNames[i.body.colour ?? ""]}</span>
      {:else}
        <span>{messages.notebookKinds[i.body.kind]}</span>
      {/if}
      {#if where(i)}<span>{where(i)}</span>{/if}
      {#if messages.notebookStatus[i.body.status]}<span class="status {i.body.status}">
          {messages.notebookStatus[i.body.status]}
        </span>{/if}
    </div>
    {#if i.body.title}<p class="title">{i.body.title}</p>{/if}
    {#if i.body.anchor.quote.exact}<blockquote>{i.body.anchor.quote.exact}</blockquote>{/if}
    {#if i.body.original && i.body.original.quote.exact !== i.body.anchor.quote.exact}
      <p class="original">{messages.notebookOriginally} <q>{i.body.original.quote.exact}</q></p>
    {/if}
    {#if i.body.noteText && editing !== i.id}<p class="note">{i.body.noteText}</p>{/if}
    {#if (i.body.tagIds ?? []).length}
      <p class="tags">
        {[...new Set((i.body.tagIds ?? []).map(tagName).filter(Boolean))]
          .sort((a, b) => a!.localeCompare(b!))
          .join(", ")}
      </p>
    {/if}
    {#if available && i.body.status !== "orphaned" && !i.body.detached && i.body.anchor.contentVersion !== contentVersion}
      <p class="hint">{messages.notebookOtherVersion}</p>
    {/if}
    {#if editing === i.id}
      <div class="edit">
        {#if i.body.kind === "highlight"}
          <fieldset>
            <legend>{messages.notebookFilterColour}</legend>
            {#each HIGHLIGHT_COLOURS as c (c)}
              <label class="colour-choice">
                <input type="radio" name="colour-{i.id}" value={c} bind:group={draft.colour} />
                <span class="swatch {c}" aria-hidden="true"></span>{messages.colourNames[c]}
              </label>
            {/each}
          </fieldset>
        {/if}
        {#if i.body.kind === "bookmark"}
          <label>{messages.notebookTitleLabel} <input type="text" maxlength="200" bind:value={draft.title} /></label>
        {/if}
        <label>
          {messages.notebookNoteLabel} <textarea rows="4" maxlength="20000" bind:value={draft.noteText}></textarea>
        </label>
        <label>{messages.notebookTagsLabel} <input type="text" bind:value={draft.tags} list="nb-tags" /></label>
        <div class="actions">
          <button type="button" class="primary" disabled={busy} onclick={() => void save(i)}>
            {messages.notebookSave}
          </button>
          <button type="button" onclick={() => (editing = null)}>{messages.notebookCancel}</button>
        </div>
        {#if i.history?.length}
          <details>
            <summary>{messages.notebookEarlier}</summary>
            <ul class="history">
              {#each i.history as h, k (k)}
                <li>
                  <q>{String(h.text)}</q>
                  <button type="button" disabled={busy} onclick={() => void restore(i, h.field, h.text)}>
                    {messages.notebookRestore}
                  </button>
                </li>
              {/each}
            </ul>
          </details>
        {/if}
      </div>
    {:else}
      <div class="actions">
        {#if i.body.status !== "orphaned" && !i.body.detached && i.body.anchor.contentVersion === contentVersion}
          <button type="button" onclick={() => ongo(i.body.anchor.range.start)}>{messages.notebookGoTo}</button>
        {/if}
        {#if i.needsRepair && available}
          {#if i.body.status === "fuzzy"}
            <button type="button" disabled={busy} onclick={() => void confirmMatch(i)}>
              {messages.notebookConfirm}
            </button>
          {/if}
          <button type="button" onclick={() => onreattach(i)}>{messages.notebookReattach}</button>
          <button type="button" disabled={busy} onclick={() => void detach(i)}>{messages.notebookDetach}</button>
        {/if}
        <button type="button" onclick={() => startEdit(i)}>{messages.notebookEdit}</button>
        <button type="button" disabled={busy} onclick={() => void remove(i)}>{messages.notebookDelete}</button>
      </div>
    {/if}
  </li>
{/snippet}

<div class="notebook">
  {#if notice}<p class="notice" role="status">{notice}</p>{/if}
  <div class="filters">
    <label>
      {messages.notebookFilterKind}
      <select bind:value={kind}>
        <option value="">{messages.notebookAll}</option>
        {#each Object.entries(messages.notebookKinds) as [k, l] (k)}<option value={k}>{l}</option>{/each}
      </select>
    </label>
    <label>
      {messages.notebookFilterColour}
      <select bind:value={colour}>
        <option value="">{messages.notebookAll}</option>
        {#each HIGHLIGHT_COLOURS as c (c)}<option value={c}>{messages.colourNames[c]}</option>{/each}
      </select>
    </label>
    {#if liveTags.length}
      <label>
        {messages.notebookFilterTag}
        <select bind:value={tag}>
          <option value="">{messages.notebookAll}</option>
          {#each liveTags as t (t.id)}<option value={t.id}>{t.name}</option>{/each}
        </select>
      </label>
    {/if}
    <label>
      {messages.notebookFilterStatus}
      <select bind:value={status}>
        <option value="">{messages.notebookAll}</option>
        <option value="needs-repair">{messages.notebookNeedsRepair}</option>
        <option value="exact">{messages.notebookStatus["exact"] || "Exact"}</option>
        <option value="moved">{messages.notebookStatus["moved"]}</option>
      </select>
    </label>
    <label>
      {messages.notebookSort}
      <select bind:value={sort}>
        <option value="book">{messages.notebookSortBook}</option>
        <option value="date">{messages.notebookSortDate}</option>
      </select>
    </label>
  </div>
  <datalist id="nb-tags">
    {#each liveTags as t (t.id)}<option value={t.name}></option>{/each}
  </datalist>

  {#if store.notebook && !store.notebook.book.available}<p class="hint">{messages.notebookUnavailable}</p>{/if}
  {#if store.items.length === 0}
    <p>{messages.notebookEmpty}</p>
  {:else if filtered.length === 0}
    <p>{messages.notebookNoMatch}</p>
  {/if}

  {#if repair.length}
    <section aria-labelledby="nb-repair">
      <h3 id="nb-repair">{messages.notebookNeedsRepair} ({repair.length})</h3>
      <p class="hint">{messages.notebookNeedsRepairHelp}</p>
      <ul>
        {#each repair as i (i.id)}{@render item(i)}{/each}
      </ul>
    </section>
  {/if}
  {#if placed.length}
    <ul>
      {#each placed as i (i.id)}{@render item(i)}{/each}
    </ul>
  {/if}
  {#if loose.length}
    <section aria-labelledby="nb-loose">
      <h3 id="nb-loose">{messages.notebookUnanchored} ({loose.length})</h3>
      <ul>
        {#each loose as i (i.id)}{@render item(i)}{/each}
      </ul>
    </section>
  {/if}

  <p class="export">
    {messages.notebookExport}:
    <a href={exportHref("markdown")} download>{messages.notebookExportMarkdown}</a> ·
    <a href={exportHref("json")} download>{messages.notebookExportJson}</a> ·
    <a href={exportHref("web-annotation")} download>{messages.notebookExportWeb}</a>
  </p>
</div>

<style>
  .notebook {
    display: grid;
    gap: 0.75rem;
  }
  .filters {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem 1rem;
    font-size: 0.85rem;
  }
  .filters label {
    display: grid;
    gap: 0.15rem;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 0.75rem;
  }
  .item {
    border: 1px solid var(--border);
    border-radius: 0.5rem;
    padding: 0.6rem 0.75rem;
    display: grid;
    gap: 0.35rem;
  }
  .item.focus {
    outline: 2px solid var(--focus);
  }
  .meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.25rem 0.75rem;
    font-size: 0.8rem;
    color: var(--muted);
  }
  .status.fuzzy,
  .status.orphaned {
    color: var(--text);
    font-weight: 600;
  }
  .swatch {
    display: inline-block;
    inline-size: 0.9rem;
    block-size: 0.9rem;
    border-radius: 50%;
    border: 1px solid var(--border);
    vertical-align: middle;
    margin-inline-end: 0.25rem;
  }
  .yellow {
    background: #fde68a;
  }
  .green {
    background: #bbf7d0;
  }
  .blue {
    background: #bfdbfe;
  }
  .pink {
    background: #fbcfe8;
  }
  .purple {
    background: #ddd6fe;
  }
  blockquote {
    margin: 0;
    padding-inline-start: 0.6rem;
    border-inline-start: 3px solid var(--border);
    white-space: pre-line;
    /* Long quotes are clamped; the export and "Go to" show them whole. */
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 8;
    line-clamp: 8;
    overflow: hidden;
  }
  .note {
    margin: 0;
    white-space: pre-wrap;
  }
  .title {
    margin: 0;
    font-weight: 600;
  }
  .tags,
  .hint,
  .original {
    margin: 0;
    font-size: 0.85rem;
    color: var(--muted);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
  }
  button {
    font: inherit;
    min-block-size: 2.25rem;
    padding-inline: 0.6rem;
    border: 1px solid var(--border);
    border-radius: 0.375rem;
    background: transparent;
    color: var(--text);
    cursor: pointer;
  }
  .primary {
    background: var(--accent);
    color: var(--on-accent);
  }
  .edit {
    display: grid;
    gap: 0.5rem;
  }
  .edit label {
    display: grid;
    gap: 0.2rem;
  }
  .edit fieldset {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    border: 0;
    padding: 0;
    margin: 0;
  }
  .colour-choice {
    display: inline-flex !important;
    align-items: center;
    gap: 0.25rem;
  }
  textarea,
  input[type="text"],
  select {
    font: inherit;
    color: var(--text);
    background: var(--page);
    border: 1px solid var(--border);
    border-radius: 0.375rem;
    padding: 0.3rem 0.4rem;
  }
  h3 {
    margin: 0.25rem 0;
    font-size: 1rem;
  }
  .history li {
    display: flex;
    gap: 0.5rem;
    align-items: center;
  }
  .notice {
    margin: 0;
    font-weight: 600;
  }
  .export {
    font-size: 0.85rem;
  }
</style>
