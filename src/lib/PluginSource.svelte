<!--
This Source Code Form is subject to the terms of the Lyra Public License,
v1.0. If a copy of the Lyra Public License was not distributed with this file,
You can obtain one here:
www.meshiplaw.com/lyra.
-->

<script lang="ts">
  import { shortOrigin } from "./pluginSource";

  interface Props {
    official: boolean;
    origin: string;
  }

  let { official, origin }: Props = $props();
</script>

{#if official}
  <span
    class="rounded-full bg-[#E6CEE3]/60 px-1.5 py-0.5 text-[10px] font-medium text-slate-700 dark:bg-[#BB7FB5]/25 dark:text-[#E6CEE3]"
    title={origin}>Official</span
  >
{:else}
  <span
    class="text-xs break-all text-slate-500 dark:text-neutral-400"
    title={origin}>From {shortOrigin(origin)}</span
  >
{/if}
