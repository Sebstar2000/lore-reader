<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- A password field. Paste is always allowed (accessible authentication, WEB-52). The "show password"
     toggle needs scripts, so it appears only once the page is interactive; the field works without it. -->
<script lang="ts">
  import { onMount } from "svelte";
  import { messages } from "#lib/messages.ts";
  import TextField from "./TextField.svelte";

  interface Props {
    name: string;
    label: string;
    autocomplete: "current-password" | "new-password";
    hint?: string | undefined;
    error?: string | undefined;
  }
  let { name, label, autocomplete, hint, error }: Props = $props();
  let interactive = $state(false);
  let shown = $state(false);
  onMount(() => (interactive = true));
</script>

<div class="password">
  <TextField {name} {label} {hint} {error} {autocomplete} type={shown ? "text" : "password"} required />
  {#if interactive}
    <label class="toggle">
      <input type="checkbox" bind:checked={shown} aria-controls="field-{name}" />
      {messages.showPassword}
    </label>
  {/if}
</div>

<style>
  .password {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  .toggle {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    min-block-size: 1.5rem;
  }
  .toggle input {
    inline-size: 1.25rem;
    block-size: 1.25rem;
  }
</style>
