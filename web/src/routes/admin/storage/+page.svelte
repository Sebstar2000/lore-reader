<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Storage (SRV-40). Private books never show a title here: only "Private book" and the owner. -->
<script lang="ts">
  import Alert from "#lib/components/Alert.svelte";
  import Button from "#lib/components/Button.svelte";
  import { formatBytes } from "#lib/format.ts";
  import { messages } from "#lib/messages.ts";

  let { data, form: result } = $props();
  const form = $derived(result as { message?: string } | null);
  const s = $derived(data.storage);
</script>

<svelte:head><title>{messages.adminStorage}</title></svelte:head>

<h1>{messages.adminStorage}</h1>

{#if form?.message}<Alert>{form.message}</Alert>{/if}
{#if s.lowSpace}<Alert>{messages.storageLow}</Alert>{/if}

<dl class="totals">
  <div>
    <dt>{messages.storageTotal}</dt>
    <dd>{formatBytes(s.totalBytes)}</dd>
  </div>
  <div>
    <dt>{messages.storageFree}</dt>
    <dd>{messages.storageFreeOf(formatBytes(s.freeBytes), formatBytes(s.diskBytes))}</dd>
  </div>
</dl>

{#if data.confirming}
  <section class="confirm" aria-labelledby="confirm-delete">
    <h2 id="confirm-delete">{messages.storageDeleteConfirm}</h2>
    <p>
      {messages.storagePrivateBookOf(data.confirming.owner?.displayName ?? "")} · {formatBytes(
        data.confirming.totalBytes,
      )}
    </p>
    <form method="POST" action="?/deletePrivate" class="row">
      <input type="hidden" name="id" value={data.confirming.bookId} />
      <Button>{messages.storageDelete}</Button>
      <a href="/admin/storage">{messages.cancel}</a>
    </form>
  </section>
{/if}

<h2>{messages.storageBooks}</h2>
{#if s.books.length === 0}
  <p>{messages.storageNoBooks}</p>
{:else}
  <table>
    <thead>
      <tr>
        <th scope="col">{messages.storageBook}</th>
        <th scope="col">{messages.storageSize}</th>
        <th scope="col"><span class="visually-hidden">{messages.storageActions}</span></th>
      </tr>
    </thead>
    <tbody>
      {#each s.books as b (b.bookId)}
        <tr>
          <td>
            {#if b.private}
              {messages.storagePrivateBookOf(b.owner?.displayName ?? "")}
            {:else}
              <a href="/books/{b.bookId}">{b.title}</a>
            {/if}
          </td>
          <td>{formatBytes(b.totalBytes)}</td>
          <td>
            {#if b.private}
              <a href="?delete={b.bookId}">
                {messages.storageDelete}<span class="visually-hidden">
                  {messages.storagePrivateBookOf(b.owner?.displayName ?? "")}
                </span>
              </a>
            {/if}
          </td>
        </tr>
      {/each}
    </tbody>
  </table>
{/if}

<h2>{messages.storageUsers}</h2>
{#if s.users.length === 0}
  <p>{messages.storageNoPrivate}</p>
{:else}
  <table>
    <thead>
      <tr>
        <th scope="col">{messages.storageReader}</th>
        <th scope="col">{messages.storagePrivateCount}</th>
        <th scope="col">{messages.storageSize}</th>
      </tr>
    </thead>
    <tbody>
      {#each s.users as u (u.id)}
        <tr>
          <td>{u.displayName}</td>
          <td>{u.privateBooks}</td>
          <td>{formatBytes(u.privateBytes)}</td>
        </tr>
      {/each}
    </tbody>
  </table>
{/if}

<style>
  h2 {
    font-size: 1.1rem;
    margin-block: 1.5rem 0.5rem;
  }
  .totals {
    display: flex;
    flex-wrap: wrap;
    gap: 2rem;
  }
  .totals dt {
    font-weight: 600;
  }
  .totals dd {
    margin: 0;
  }
  table {
    inline-size: 100%;
    border-collapse: collapse;
  }
  th,
  td {
    text-align: start;
    padding: 0.5rem;
    border-block-end: 1px solid var(--border);
  }
  .confirm {
    border: 2px solid var(--danger, var(--accent));
    border-radius: 0.375rem;
    padding: 0 1rem 1rem;
  }
  .row {
    display: flex;
    gap: 1rem;
    align-items: center;
  }
</style>
