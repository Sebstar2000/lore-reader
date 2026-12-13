<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { enhance } from "$app/forms";
  import Alert from "#lib/components/Alert.svelte";
  import Button from "#lib/components/Button.svelte";
  import PasswordField from "#lib/components/PasswordField.svelte";
  import TextField from "#lib/components/TextField.svelte";
  import { messages } from "#lib/messages.ts";

  let { form } = $props();
  let busy = $state(false);
</script>

<svelte:head><title>{messages.signInTitle}</title></svelte:head>

<div class="narrow">
  <h1>{messages.signInTitle}</h1>
  {#if form?.message}<Alert>{form.message}</Alert>{/if}
  <form
    method="POST"
    use:enhance={() => {
      busy = true;
      return async ({ update }) => {
        await update();
        busy = false;
      };
    }}
  >
    <TextField
      name="identifier"
      label={messages.fieldIdentifier}
      value={form?.values?.["identifier"] ?? ""}
      error={form?.fields?.["identifier"]}
      autocomplete="username"
      autocapitalize="none"
      spellcheck="false"
      required
    />
    <PasswordField
      name="password"
      label={messages.fieldPassword}
      autocomplete="current-password"
      error={form?.fields?.["password"]}
    />
    <Button disabled={busy}>{messages.signInSubmit}</Button>
  </form>
  <p class="help">{messages.signInHelp}</p>
</div>
