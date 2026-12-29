<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Your account (part of WEB-40). Works without scripts: every control is a form. -->
<script lang="ts">
  import Alert from "#lib/components/Alert.svelte";
  import Button from "#lib/components/Button.svelte";
  import PasswordField from "#lib/components/PasswordField.svelte";
  import { formatDate } from "#lib/format.ts";
  import { messages } from "#lib/messages.ts";
  import type { SessionView } from "./+page.server.ts";

  let { data, form } = $props();
  const done: Record<string, string> = {
    password: messages.accountPasswordChanged,
    ended: messages.accountSessionEnded,
  };
  const others = $derived(data.sessions.filter((s) => !s.current));

  const nameOf = (s: SessionView): string => s.deviceName ?? messages.accountBrowser;
</script>

<svelte:head><title>{messages.accountTitle}</title></svelte:head>

<div class="narrow">
  <h1>{messages.accountTitle}</h1>
  {#if data.user}<p>{messages.accountUsername(data.user.username)}</p>{/if}

  {#if form?.message}
    <Alert>{form.message}</Alert>
  {:else if data.done && done[data.done]}
    <Alert tone="info">{done[data.done]}</Alert>
  {/if}

  <h2>{messages.accountPassword}</h2>
  <form method="POST" action="?/password">
    <PasswordField
      name="currentPassword"
      label={messages.accountCurrentPassword}
      autocomplete="current-password"
      error={form?.fields?.["currentPassword"]}
    />
    <PasswordField
      name="newPassword"
      label={messages.fieldNewPassword}
      hint={messages.fieldPasswordHint}
      autocomplete="new-password"
      error={form?.fields?.["newPassword"]}
    />
    <label class="check">
      <input type="checkbox" name="keepOthers" />
      {messages.accountKeepOthers}
    </label>
    <Button>{messages.accountPasswordSubmit}</Button>
  </form>

  <h2>{messages.accountSessions}</h2>
  <p class="help">{messages.accountSessionsHelp}</p>
  <ul>
    {#each data.sessions as s (s.id)}
      <li>
        <span>
          {nameOf(s)}
          <span class="help">
            {s.current
              ? messages.accountThisDevice
              : messages.accountSessionDates(formatDate(s.createdAt), formatDate(s.lastSeenAt))}
          </span>
        </span>
        {#if !s.current}
          <form method="POST" action="?/end">
            <input type="hidden" name="id" value={s.id} />
            <Button variant="quiet" aria-label={messages.accountEndSession(nameOf(s), formatDate(s.createdAt))}>
              {messages.signOut}
            </Button>
          </form>
        {/if}
      </li>
    {/each}
  </ul>
  {#if others.length > 0}
    <form method="POST" action="?/endOthers">
      <Button variant="quiet">{messages.accountEndOthers}</Button>
    </form>
  {/if}
</div>

<style>
  h2 {
    font-size: 1.1rem;
    margin-block: 2rem 0.5rem;
  }
  .check {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-block-size: 1.5rem;
  }
  .check input {
    inline-size: 1.25rem;
    block-size: 1.25rem;
    flex: none;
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
    gap: 0.5rem;
    padding-block: 0.5rem;
    border-block-end: 1px solid var(--border);
  }
  li .help {
    display: block;
  }
  li form {
    margin-block: 0;
  }
</style>
