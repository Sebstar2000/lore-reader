<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { enhance } from "$app/forms";
  import Alert from "#lib/components/Alert.svelte";
  import Button from "#lib/components/Button.svelte";
  import PasswordField from "#lib/components/PasswordField.svelte";
  import { messages } from "#lib/messages.ts";

  let { data, form } = $props();
  let busy = $state(false);
  const dead: Record<string, string> = {
    invalid: messages.resetInvalid,
    used: messages.resetUsed,
    expired: messages.resetExpired,
    revoked: messages.resetInvalid,
  };
</script>

<svelte:head><title>{messages.resetTitle}</title></svelte:head>

<div class="narrow">
  <h1>{messages.resetTitle}</h1>
  {#if data.state !== "pending"}
    <Alert>{dead[data.state]}</Alert>
  {:else}
    {#if data.link?.username}<p>{messages.resetFor(data.link.username)}</p>{/if}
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
      <input type="hidden" name="token" value={data.token} />
      <PasswordField
        name="password"
        label={messages.fieldNewPassword}
        hint={messages.fieldPasswordHint}
        autocomplete="new-password"
        error={form?.fields?.["password"]}
      />
      <Button disabled={busy}>{messages.resetSubmit}</Button>
    </form>
  {/if}
</div>
