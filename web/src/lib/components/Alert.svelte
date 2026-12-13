<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- A visible message. Errors use role="alert" so they are announced when they appear (WEB-8). -->
<script lang="ts">
  import type { Snippet } from "svelte";

  let { tone = "error", children }: { tone?: "error" | "info"; children: Snippet } = $props();
</script>

<div class="alert {tone}" role={tone === "error" ? "alert" : "status"}>
  {@render children()}
</div>

<style>
  .alert {
    padding: 0.75rem 1rem;
    border-radius: 0.375rem;
    border-inline-start: 0.25rem solid;
  }
  .error {
    border-color: var(--danger);
    background: var(--danger-surface);
  }
  .info {
    border-color: var(--accent);
    background: var(--accent-surface);
  }
</style>
