<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { enhance } from "$app/forms";
  import Alert from "#lib/components/Alert.svelte";
  import Button from "#lib/components/Button.svelte";
  import PasswordField from "#lib/components/PasswordField.svelte";
  import TextField from "#lib/components/TextField.svelte";
  import { dateLocale, messages } from "#lib/messages.ts";

  let { data, form } = $props();
  let busy = $state(false);
  const dead: Record<string, string> = {
    missing: messages.inviteMissing,
    invalid: messages.inviteInvalid,
    used: messages.inviteUsed,
    expired: messages.inviteExpired,
    revoked: messages.inviteRevoked,
  };
  const expires = $derived(
    data.link ? new Intl.DateTimeFormat(dateLocale, { dateStyle: "long" }).format(new Date(data.link.expiresAt)) : "",
  );
</script>

<svelte:head><title>{messages.inviteTitle(data.meta.displayName)}</title></svelte:head>

<div class="narrow">
  <h1>{messages.inviteTitle(data.meta.displayName)}</h1>
  {#if data.state !== "pending"}
    <Alert>{dead[data.state]}</Alert>
    {#if data.state === "used"}<p><a href="/sign-in">{messages.signInTitle}</a></p>{/if}
  {:else}
    <p>{messages.inviteRole(data.link?.role ?? "member")} {messages.inviteExpires(expires)}</p>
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
      <input type="hidden" name="token" value={data.token} />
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
      <Button disabled={busy}>{messages.inviteSubmit}</Button>
    </form>
  {/if}
</div>
