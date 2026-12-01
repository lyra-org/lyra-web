<!--
This Source Code Form is subject to the terms of the Lyra Public License,
v1.0. If a copy of the Lyra Public License was not distributed with this file,
You can obtain one here:
www.meshiplaw.com/lyra.
-->

<script lang="ts">
  import { ApiError, approveDeviceLogin, previewDeviceLogin } from "./api";
  import { getAuth } from "./auth.svelte.ts";
  import { getSetup } from "./setup.svelte.ts";
  import type { DeviceLoginPreview } from "./types";

  const auth = getAuth();
  const setup = getSetup();
  let code = $state("");
  // The code the preview was read for, so editing the field can't approve a
  // different device than the one shown.
  let previewed = $state<{ code: string; device: DeviceLoginPreview } | null>(
    null,
  );
  let approved = $state<DeviceLoginPreview | null>(null);
  let busy = $state(false);
  let error = $state<string | null>(null);
  let input = $state<HTMLInputElement>();

  $effect(() => {
    input?.focus();
  });

  const primaryButton =
    "w-full rounded-md bg-[#E6CEE3] px-4 py-2 text-sm font-medium text-slate-900 hover:bg-[#d4b5cf] disabled:opacity-50 dark:bg-[#BB7FB5] dark:text-white dark:hover:bg-[#cfa2c9]";
  const quietLink =
    "w-full text-center text-sm text-slate-600 underline underline-offset-2 disabled:opacity-50 dark:text-neutral-300";

  function failure(err: unknown, action: string): string {
    const status = err instanceof ApiError ? err.status : null;
    if (status === 404)
      return "No device is waiting with that code. Check it, or get a new one on the device.";
    if (status === 409) return "That code was already approved.";
    if (status === 403)
      return "Devices can’t be signed in with a code while authentication is disabled on this server.";
    if (status === 429)
      return "Too many codes didn’t match. Wait a while before trying again.";
    return `Unable to ${action}. Check your connection and try again.`;
  }

  function grouped(code: string): string {
    return (
      code
        .toUpperCase()
        .match(/.{1,3}/g)
        ?.join(" ") ?? code
    );
  }

  function deviceName(device: DeviceLoginPreview): string {
    return device.client_name == null ? "Unnamed" : `“${device.client_name}”`;
  }

  async function lookUp(e: SubmitEvent) {
    e.preventDefault();
    const typed = code.replace(/\s/g, "");
    if (busy || !typed) return;
    busy = true;
    error = null;
    try {
      previewed = { code: typed, device: await previewDeviceLogin(typed) };
    } catch (err) {
      error = failure(err, "look up the code");
    } finally {
      busy = false;
    }
  }

  async function approve() {
    if (busy || !previewed) return;
    const { code: chosen, device } = previewed;
    busy = true;
    error = null;
    try {
      await approveDeviceLogin(chosen);
      approved = device;
      previewed = null;
      code = "";
    } catch (err) {
      previewed = null;
      error = failure(err, "approve the device");
    } finally {
      busy = false;
    }
  }

  function another() {
    approved = null;
    error = null;
  }
</script>

<div class="mx-auto w-full max-w-sm space-y-6 pt-6">
  <h1 class="text-2xl font-semibold text-slate-900 dark:text-neutral-100">
    Sign in a device
  </h1>
  {#if setup.info?.auth_enabled === false}
    <p class="text-sm text-slate-600 dark:text-neutral-300">
      Devices can’t be signed in with a code while authentication is disabled on
      this server.
    </p>
  {:else if approved}
    <p
      role="status"
      class="text-sm break-words text-slate-700 dark:text-neutral-200"
    >
      {approved.client_name == null
        ? "The device"
        : `“${approved.client_name}”`} is signing in.
    </p>
    <div class="space-y-3">
      <button type="button" class={primaryButton} onclick={another}
        >Sign in another device</button
      >
      <a href="#/" class="{quietLink} block">Back to Lyra</a>
    </div>
  {:else if previewed}
    <div class="space-y-4">
      <p class="text-sm text-slate-700 dark:text-neutral-200">
        Sign in this device as {auth.me?.username ?? "you"}?
      </p>
      <!-- The device names itself, so its name stays apart from the question. -->
      <dl
        class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-md bg-slate-100 px-4 py-3 text-sm dark:bg-neutral-800"
      >
        <dt class="text-slate-500 dark:text-neutral-400">Device</dt>
        <dd class="break-words text-slate-900 dark:text-neutral-100">
          {deviceName(previewed.device)}
        </dd>
        <dt class="text-slate-500 dark:text-neutral-400">Address</dt>
        <dd class="font-mono break-all text-slate-900 dark:text-neutral-100">
          {previewed.device.address ?? "Unknown"}
        </dd>
        <dt class="text-slate-500 dark:text-neutral-400">Code</dt>
        <dd
          class="font-mono tracking-[0.2em] text-slate-900 dark:text-neutral-100"
        >
          {grouped(previewed.code)}
        </dd>
      </dl>
      <p class="text-sm text-slate-500 dark:text-neutral-400">
        It gets the same access as you. Only approve a device you started
        signing in yourself.
      </p>
      <div class="space-y-3">
        <button
          type="button"
          onclick={approve}
          disabled={busy}
          class={primaryButton}>{busy ? "Signing in…" : "Sign in"}</button
        >
        <button
          type="button"
          onclick={() => (previewed = null)}
          disabled={busy}
          class={quietLink}>Cancel</button
        >
      </div>
    </div>
  {:else}
    <form class="space-y-4" onsubmit={lookUp}>
      <div>
        <label
          for="device-login-code"
          class="mb-1 block text-sm font-medium text-slate-700 dark:text-neutral-300"
          >Code shown on the other device</label
        >
        <input
          id="device-login-code"
          bind:this={input}
          bind:value={code}
          disabled={busy}
          required
          autocomplete="off"
          autocapitalize="characters"
          spellcheck={false}
          class="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-center font-mono text-2xl tracking-[0.3em] text-slate-900 uppercase focus:ring-2 focus:ring-[#BB7FB5] focus:outline-none dark:border-neutral-600 dark:bg-[#1b1d1e] dark:text-neutral-100"
        />
      </div>
      <button
        type="submit"
        disabled={busy || !code.trim()}
        class={primaryButton}>{busy ? "Checking…" : "Continue"}</button
      >
    </form>
  {/if}
  {#if error}
    <p role="alert" class="text-sm text-red-600 dark:text-red-400">{error}</p>
  {/if}
</div>
