<!--
This Source Code Form is subject to the terms of the Lyra Public License,
v1.0. If a copy of the Lyra Public License was not distributed with this file,
You can obtain one here:
www.meshiplaw.com/lyra.
-->

<script lang="ts">
  import { onDestroy } from "svelte";
  import { ApiError, beginDeviceLogin, claimDeviceLogin } from "./api";
  import { getAuth } from "./auth.svelte.ts";

  interface Props {
    ondone?: () => void;
    onback: () => void;
  }

  let { ondone, onback }: Props = $props();

  const auth = getAuth();
  const POLL_MS = 3000;
  const DISABLED =
    "Signing in from another device isn’t available while authentication is disabled on this server.";

  type Step =
    | { kind: "starting" }
    | { kind: "waiting"; code: string; secret: string; deadline: number }
    | { kind: "expired" }
    | { kind: "failed"; message: string };

  let step = $state<Step>({ kind: "starting" });
  let now = $state(Date.now());
  // Bumped on every new code and on teardown, so a poll for an older code
  // stops on its own.
  let attempt = 0;
  let poll: ReturnType<typeof setTimeout> | undefined;
  const clock = setInterval(() => (now = Date.now()), 1000);

  // Only for the countdown: approving extends the code's life on the server,
  // so the server alone says when it has expired.
  let minutesLeft = $derived(
    step.kind === "waiting" ? Math.ceil((step.deadline - now) / 60_000) : 0,
  );

  function stop() {
    attempt += 1;
    clearTimeout(poll);
  }

  async function start() {
    stop();
    const current = attempt;
    step = { kind: "starting" };
    try {
      const begun = await beginDeviceLogin();
      if (current !== attempt) return;
      // The server's clock may differ from this one, so the code lives as
      // long here as the server says, counted from now.
      const lifetime =
        new Date(begun.expires_at).getTime() -
        new Date(begun.created_at).getTime();
      now = Date.now();
      step = {
        kind: "waiting",
        code: begun.code,
        secret: begun.secret,
        deadline: now + lifetime,
      };
      schedule(current, begun.secret);
    } catch (err) {
      if (current !== attempt) return;
      const status = err instanceof ApiError ? err.status : null;
      step = {
        kind: "failed",
        message:
          status === 429
            ? "Too many sign-in attempts from this network. Wait a while before trying again."
            : status === 403
              ? DISABLED
              : "Unable to get a code. Check your connection and try again.",
      };
    }
  }

  function schedule(current: number, secret: string) {
    poll = setTimeout(() => void check(current, secret), POLL_MS);
  }

  async function check(current: number, secret: string) {
    try {
      const claim = await claimDeviceLogin(secret);
      if (current !== attempt) return;
      if (claim.status === "complete") {
        stop();
        auth.login({ token: claim.token });
        ondone?.();
        return;
      }
    } catch (err) {
      if (current !== attempt) return;
      // Unknown means expired, or the approval no longer holds. Anything
      // else, such as a dropped connection, is retried on the next poll.
      const status = err instanceof ApiError ? err.status : null;
      if (status === 404 || status === 403) {
        stop();
        step =
          status === 404
            ? { kind: "expired" }
            : { kind: "failed", message: DISABLED };
        return;
      }
    }
    schedule(current, secret);
  }

  // Where a signed-in device approves codes, as this server is reached here.
  // Without the scheme, it reads well enough to type.
  const linkAddress = `${window.location.host}${window.location.pathname}#/link`;

  function grouped(code: string): string {
    return code.match(/.{1,3}/g)?.join(" ") ?? code;
  }

  void start();

  onDestroy(() => {
    stop();
    clearInterval(clock);
  });
</script>

<div class="space-y-4">
  {#if step.kind === "starting"}
    <p
      role="status"
      class="text-center text-sm text-slate-600 dark:text-neutral-300"
    >
      Getting a code…
    </p>
  {:else if step.kind === "waiting"}
    <p class="text-sm text-slate-600 dark:text-neutral-300">
      On a device where you’re signed in, go to
      <span class="font-medium break-words text-slate-900 dark:text-neutral-100"
        >{linkAddress}</span
      >
      and enter this code. If Lyra is already open there, choose Sign in a device
      from its menu.
    </p>
    <p
      class="rounded-md bg-slate-100 py-4 text-center font-mono text-3xl font-semibold tracking-[0.2em] text-slate-900 select-all dark:bg-neutral-800 dark:text-neutral-100"
    >
      <span aria-hidden="true">{grouped(step.code)}</span>
      <span class="sr-only">{step.code.split("").join(" ")}</span>
    </p>
    <p
      role="status"
      class="text-center text-sm text-slate-500 dark:text-neutral-400"
    >
      Waiting for approval.
      {#if minutesLeft > 0}
        The code expires in {minutesLeft}
        {minutesLeft === 1 ? "minute" : "minutes"}.
      {/if}
    </p>
  {:else if step.kind === "expired"}
    <p class="text-sm text-slate-600 dark:text-neutral-300">
      This code is no longer valid.
    </p>
    <button
      type="button"
      onclick={start}
      class="w-full rounded-md bg-[#E6CEE3] px-4 py-1.5 text-sm font-medium text-slate-900 hover:bg-[#d4b5cf] dark:bg-[#BB7FB5] dark:text-white dark:hover:bg-[#cfa2c9]"
      >Get a new code</button
    >
  {:else}
    <p role="alert" class="text-sm text-red-600 dark:text-red-400">
      {step.message}
    </p>
    <button
      type="button"
      onclick={start}
      class="w-full rounded-md bg-[#E6CEE3] px-4 py-1.5 text-sm font-medium text-slate-900 hover:bg-[#d4b5cf] dark:bg-[#BB7FB5] dark:text-white dark:hover:bg-[#cfa2c9]"
      >Try again</button
    >
  {/if}
  <button
    type="button"
    onclick={onback}
    class="w-full text-center text-sm text-slate-600 underline underline-offset-2 dark:text-neutral-300"
    >Use a password instead</button
  >
</div>
