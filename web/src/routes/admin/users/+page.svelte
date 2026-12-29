<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Users (part of WEB-43). An admin's own account has no controls here, so nobody locks themselves out by
     a slip; the server also refuses to lose the last admin (SRV-18). -->
<script lang="ts">
  import Alert from "#lib/components/Alert.svelte";
  import Button from "#lib/components/Button.svelte";
  import { formatDate } from "#lib/format.ts";
  import { messages } from "#lib/messages.ts";
  import type { AdminUser } from "./+page.server.ts";

  let { data, form: result } = $props();
  const form = $derived(
    result as {
      message?: string;
      changed?: AdminUser;
      link?: { url: string; expiresAt: string; username: string };
    } | null,
  );
  let copied = $state(false);

  function about(u: AdminUser): string {
    const parts = [u.role === "admin" ? messages.inviteRoleAdmin : messages.inviteRoleMember];
    if (u.status === "disabled") parts.push(messages.userDisabled);
    parts.push(u.lastSeenAt ? messages.userLastSeen(formatDate(u.lastSeenAt)) : messages.userNeverSeen);
    return parts.join(" · ");
  }

  async function copy(url: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(url);
      copied = true;
    } catch {
      (document.getElementById("reset-link") as HTMLInputElement | null)?.select();
    }
  }
</script>

<svelte:head><title>{messages.adminUsers}</title></svelte:head>

<h1>{messages.adminUsers}</h1>
<p>{messages.usersIntro} <a href="/admin/invites">{messages.adminInvites}</a></p>

{#if form?.message}<Alert>{form.message}</Alert>{/if}
{#if form?.changed}<Alert tone="info">{messages.userChanged(form.changed.username)}</Alert>{/if}

{#if form?.link}
  <section class="created" aria-labelledby="created">
    <h2 id="created">{messages.userResetCreated(form.link.username)}</h2>
    <p>{messages.userResetHelp(formatDate(form.link.expiresAt))}</p>
    <label for="reset-link">{messages.userResetLink}</label>
    <input id="reset-link" readonly value={form.link.url} onfocus={(e) => e.currentTarget.select()} />
    <div class="row">
      <Button type="button" onclick={() => copy(form.link!.url)}>{messages.inviteCopy}</Button>
      {#if copied}<span role="status">{messages.inviteCopied}</span>{/if}
    </div>
  </section>
{/if}

<ul>
  {#each data.users as u (u.id)}
    <li>
      <span>
        <strong>{u.displayName}</strong>
        {#if u.displayName !== u.username}<span class="help">{u.username}</span>{/if}
        <span class="help about">{about(u)}</span>
      </span>
      {#if u.id === data.user?.id}
        <a href="/account">{messages.userYou}</a>
      {:else}
        <div class="row">
          {#if u.status === "active"}
            <form method="POST" action="?/reset">
              <input type="hidden" name="id" value={u.id} />
              <input type="hidden" name="username" value={u.username} />
              {@render action(messages.userReset, u.username)}
            </form>
          {/if}
          <form method="POST" action="?/role">
            <input type="hidden" name="id" value={u.id} />
            <input type="hidden" name="role" value={u.role === "admin" ? "member" : "admin"} />
            {@render action(u.role === "admin" ? messages.userMakeMember : messages.userMakeAdmin, u.username)}
          </form>
          <form method="POST" action="?/status">
            <input type="hidden" name="id" value={u.id} />
            <input type="hidden" name="status" value={u.status === "active" ? "disabled" : "active"} />
            {@render action(u.status === "active" ? messages.userDisable : messages.userEnable, u.username)}
          </form>
        </div>
      {/if}
    </li>
  {/each}
</ul>

{#snippet action(label: string, username: string)}
  <Button variant="quiet" aria-label={messages.userFor(label, username)}>{label}</Button>
{/snippet}

<style>
  h2 {
    font-size: 1.1rem;
    margin-block: 1rem 0.5rem;
  }
  .created {
    border: 2px solid var(--accent);
    border-radius: 0.375rem;
    padding: 0 1rem 1rem;
    background: var(--accent-surface);
  }
  .created label {
    font-weight: 600;
  }
  .created input {
    font: inherit;
    inline-size: 100%;
    min-block-size: 2.75rem;
    padding-inline: 0.5rem;
    margin-block-end: 0.5rem;
    border: 1px solid var(--border);
    border-radius: 0.375rem;
    background: var(--surface);
    color: var(--text);
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    align-items: center;
  }
  ul {
    list-style: none;
    padding: 0;
  }
  li {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 0.5rem 1rem;
    padding-block: 0.75rem;
    border-block-end: 1px solid var(--border);
  }
  .about {
    display: block;
  }
</style>
