<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Invite a reader (part of WEB-43). The new link is shown once, selected, with a Copy button. -->
<script lang="ts">
  import Alert from "#lib/components/Alert.svelte";
  import Button from "#lib/components/Button.svelte";
  import { formatDate } from "#lib/format.ts";
  import { messages } from "#lib/messages.ts";

  let { data, form: result } = $props();
  const form = $derived(
    result as { message?: string; created?: { url: string; role: string; expiresAt: string } } | null,
  );
  let copied = $state(false);

  function inviteLine(i: (typeof data.invites)[number]): string {
    const parts = [i.role === "admin" ? messages.inviteRoleAdmin : messages.inviteRoleMember];
    parts.push(messages.inviteStatus[i.status] ?? i.status);
    if (i.status === "pending") parts.push(messages.inviteExpiresOn(formatDate(i.expiresAt)));
    return parts.join(" · ");
  }

  async function copy(url: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(url);
      copied = true;
    } catch {
      (document.getElementById("invite-link") as HTMLInputElement | null)?.select();
    }
  }
</script>

<svelte:head><title>{messages.adminInvites}</title></svelte:head>

<div class="narrow">
  <h1>{messages.adminInvites}</h1>
  <p>{messages.invitesIntro}</p>

  {#if form?.message}<Alert>{form.message}</Alert>{/if}

  {#if form?.created}
    <section class="created" aria-labelledby="created">
      <h2 id="created">{messages.inviteCreated}</h2>
      <label for="invite-link">{messages.inviteLink}</label>
      <input id="invite-link" readonly value={form.created.url} onfocus={(e) => e.currentTarget.select()} />
      <div class="row">
        <Button type="button" onclick={() => copy(form.created!.url)}>{messages.inviteCopy}</Button>
        {#if copied}<span role="status">{messages.inviteCopied}</span>{/if}
      </div>
    </section>
  {/if}

  <form method="POST" action="?/create">
    <label>
      {messages.inviteRoleLabel}
      <select name="role">
        <option value="member">{messages.inviteRoleMember}</option>
        <option value="admin">{messages.inviteRoleAdmin}</option>
      </select>
    </label>
    <label>
      {messages.inviteDays}
      <input name="days" type="number" min="1" max="30" value="7" required />
    </label>
    <Button>{messages.inviteCreate}</Button>
  </form>

  <h2>{messages.invitesList}</h2>
  {#if data.invites.length === 0}
    <p>{messages.invitesNone}</p>
  {:else}
    <ul class="invites">
      {#each data.invites as i (i.id)}
        <li>
          <span>{inviteLine(i)}</span>
          {#if i.status === "pending"}
            <form method="POST" action="?/revoke">
              <input type="hidden" name="id" value={i.id} />
              <Button variant="quiet">{messages.inviteRevoke}</Button>
            </form>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
</div>

<style>
  h2 {
    font-size: 1.1rem;
    margin-block: 1.5rem 0.5rem;
  }
  label {
    display: flex;
    flex-direction: column;
    font-weight: 600;
  }
  input,
  select {
    font: inherit;
    font-weight: normal;
    min-block-size: 2.75rem;
    padding-inline: 0.5rem;
    border: 1px solid var(--border);
    border-radius: 0.375rem;
    background: var(--surface);
    color: var(--text);
  }
  .created {
    border: 2px solid var(--accent);
    border-radius: 0.375rem;
    padding: 0 1rem 1rem;
    background: var(--accent-surface);
  }
  .created input {
    inline-size: 100%;
  }
  .row {
    display: flex;
    gap: 0.75rem;
    align-items: center;
    margin-block-start: 0.5rem;
  }
  .invites {
    list-style: none;
    padding: 0;
  }
  .invites li {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 0.5rem;
    padding-block: 0.5rem;
    border-block-end: 1px solid var(--border);
  }
</style>
