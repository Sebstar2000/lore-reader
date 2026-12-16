<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- A book on the shelf (WEB-13): cover, title, contributors, a private marker and, for public-domain books,
     the rights label, and the reader's own progress once they have started (M08). -->
<script lang="ts">
  import { authorLine, bookLang, coverAt, rightsLine } from "#lib/format.ts";
  import { messages } from "#lib/messages.ts";
  import type { Book } from "#lib/types.ts";

  let { book, layout = "grid" }: { book: Book; layout?: "grid" | "list" } = $props();
  const authors = $derived(authorLine(book.contributors));
  const rights = $derived(rightsLine(book));
</script>

<article class="card {layout}">
  <img src={coverAt(book.cover.url, layout === "grid" ? "medium" : "small")} alt="" loading="lazy" />
  <div class="text">
    <h2 {...bookLang(book.language)}><a href="/books/{book.id}">{book.title}</a></h2>
    {#if authors}<p class="by" translate="no">{authors}</p>{/if}
    {#if book.series}
      <p class="meta" {...bookLang(book.language)}>
        {book.series.name}{book.series.index !== null ? ` ${book.series.index}` : ""}
      </p>
    {/if}
    {#if book.progress}
      <p class="meta">
        <progress max="100" value={book.progress.percent} aria-hidden="true"></progress>
        {messages.cardProgress(book.progress.percent)}
      </p>
    {/if}
    <p class="tags">
      {#if book.private}<span class="tag">{messages.privateBook}</span>{/if}
      {#if rights}<span class="tag">{rights}</span>{/if}
    </p>
  </div>
</article>

<style>
  .card {
    display: flex;
    gap: 0.75rem;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 0.375rem;
    padding: 0.75rem;
  }
  .grid {
    flex-direction: column;
  }
  .grid img {
    inline-size: 100%;
    aspect-ratio: 2 / 3;
    object-fit: cover;
  }
  .list img {
    inline-size: 4rem;
    aspect-ratio: 2 / 3;
    object-fit: cover;
    flex: none;
  }
  img {
    border-radius: 0.25rem;
    background: var(--page);
  }
  h2 {
    font-size: 1rem;
    margin: 0;
    line-height: 1.3;
  }
  h2 a {
    color: var(--text);
    overflow-wrap: anywhere;
  }
  p {
    margin: 0.25rem 0 0;
  }
  .by,
  .meta {
    color: var(--muted);
    font-size: 0.9rem;
  }
  progress {
    display: block;
    inline-size: 100%;
    block-size: 0.375rem;
    margin-block-end: 0.125rem;
    accent-color: var(--accent);
  }
  .tags {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem;
  }
  .tag {
    font-size: 0.8rem;
    border: 1px solid var(--border);
    border-radius: 1rem;
    padding: 0 0.5rem;
  }
</style>
