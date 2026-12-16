<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { enhance } from "$app/forms";
  import Alert from "#lib/components/Alert.svelte";
  import Button from "#lib/components/Button.svelte";
  import PasswordField from "#lib/components/PasswordField.svelte";
  import TextField from "#lib/components/TextField.svelte";
  import { messages } from "#lib/messages.ts";

  let { data, form } = $props();
  let busy = $state(false);
</script>

<svelte:head><title>{messages.setupTitle}</title></svelte:head>

<div class="narrow">
  <h1>{messages.setupTitle}</h1>
  <p>{messages.setupIntro}</p>

  {#if data.publicUrl}
    <section aria-labelledby="address">
      <h2 id="address">{messages.setupAddress}</h2>
      <p><code>{data.publicUrl}</code></p>
      {#if data.addressMismatch}
        <Alert>{messages.setupAddressMismatch(data.publicUrl, data.addressMismatch)}</Alert>
      {/if}
    </section>
  {/if}

  {#if data.checks.length > 0}
    <section aria-labelledby="checks">
      <h2 id="checks">{messages.setupChecks}</h2>
      <ul>
        {#each data.checks as check (check)}<li>{check}</li>{/each}
      </ul>
    </section>
  {/if}

  {#if form?.message}<Alert>{form.message}</Alert>{/if}
  <form
    method="POST"
    use:enhance={() => {
      busy = true;
      return async ({ update }) => {
        await update({ reset: false });
        busy = false;
      };
    }}
  >
    <TextField
      name="setupToken"
      label={messages.setupToken}
      hint={messages.setupTokenHint}
      value={form?.values?.["setupToken"] ?? data.token}
      error={form?.fields?.["setupToken"]}
      autocomplete="off"
      spellcheck="false"
      required
    />
    <TextField
      name="username"
      label={messages.fieldUsername}
      hint={messages.fieldUsernameHint}
      value={form?.values?.["username"] ?? ""}
      error={form?.fields?.["username"]}
      autocomplete="username"
      autocapitalize="none"
      spellcheck="false"
      required
    />
    <TextField
      name="displayName"
      label={messages.fieldDisplayName}
      hint={messages.fieldDisplayNameHint}
      value={form?.values?.["displayName"] ?? ""}
      error={form?.fields?.["displayName"]}
      autocomplete="name"
    />
    <TextField
      name="email"
      type="email"
      label={messages.fieldEmail}
      hint={messages.fieldEmailHint}
      value={form?.values?.["email"] ?? ""}
      error={form?.fields?.["email"]}
      autocomplete="email"
    />
    <PasswordField
      name="password"
      label={messages.fieldPassword}
      hint={messages.fieldPasswordHint}
      autocomplete="new-password"
      error={form?.fields?.["password"]}
    />
    {#if data.aiBudget}
      <TextField
        name="aiMonthlyBudget"
        type="number"
        min="0"
        step="0.01"
        inputmode="decimal"
        label={messages.setupBudget(data.aiBudget.currency)}
        hint={messages.setupBudgetHint}
        value={form?.values?.["aiMonthlyBudget"] ?? String(data.aiBudget.limit)}
        error={form?.fields?.["aiMonthlyBudget"]}
      />
    {/if}
    <label class="check">
      <input type="checkbox" name="sample" checked />
      {messages.setupSample}
    </label>
    <label class="check">
      <input type="checkbox" name="importers" />
      {messages.setupImporters}
    </label>
    <p class="help">{messages.setupLater}</p>
    <Button disabled={busy}>{messages.setupSubmit}</Button>
  </form>
</div>

<style>
  h2 {
    font-size: 1.1rem;
    margin-block: 1.25rem 0.25rem;
  }
  code {
    overflow-wrap: anywhere;
  }
  .check {
    display: flex;
    gap: 0.5rem;
    align-items: flex-start;
  }
  .check input {
    inline-size: 1.25rem;
    block-size: 1.25rem;
    flex: none;
  }
</style>
