/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Log an unhandled fault with the detail needed to find the faulting path.
 *
 * Logging the **stack** is the point. The deployed e2e suite failed for a month
 * on one shape: the backend went down ~2s after a task submit advanced a
 * workflow, the ALB answered 502, the Piral shell rendered its fatal
 * "Error: loading" boundary, and the spec timed out waiting for a task card. The
 * faulting path was never identified because nothing survived to log it — Node's
 * default for an unhandled rejection is to kill the process, and the stack died
 * with it.
 */
export function logUnhandledFault(kind: string, error: unknown): void {
  console.error(
    `[${kind}] Unhandled fault — this is a bug, please fix the faulting path:`,
    error instanceof Error ? (error.stack ?? error.message) : error,
  );
}

/** Injection seam so tests can assert the exit without ending the worker. */
export interface CrashGuardOptions {
  exit?: (code: number) => void;
}

/**
 * Install the process-level fault handlers. Call once, before anything else does
 * async work, so nothing can fault ahead of the handlers.
 *
 * The two events are treated **differently**, on purpose:
 *
 * - `unhandledRejection` → log and keep serving. The backend is a long-running
 *   supervisor for many independent migrations and tRPC already isolates
 *   per-request errors, so letting one fire-and-forget rejection kill every
 *   in-flight workflow is the wrong trade. It is still a bug to fix at its
 *   source; this makes it findable instead of fatal.
 *
 * - `uncaughtException` → log, then **exit non-zero**. Node makes no guarantee
 *   about process state after a synchronous throw: a half-applied orchestrator
 *   change, a held lock or a half-open socket can all be left behind, and
 *   serving traffic on top of that is worse than restarting. `mat-backend.service`
 *   is `Restart=always` / `RestartSec=1` (packages/infra/src/ec2-hosting.ts), so
 *   exiting costs about a second.
 *
 *   Swallowing this one is actively dangerous, not merely unclean: a fatal
 *   startup fault arrives as an uncaught exception, and `server.ts` calls
 *   `server.listen(BACKEND_PORT)` with no `'error'` listener — so an EADDRINUSE
 *   would be logged while the process stayed alive and never listened. Because it
 *   never exits, systemd never restarts it, and the ALB returns 502 *indefinitely*
 *   instead of recovering in a second. Verified: with a log-and-continue handler
 *   the process sat at `listening=false` forever. That is the very outage this
 *   module exists to shorten, made permanent.
 *
 * @returns a function that removes the handlers again (for tests).
 */
export function installCrashGuard({
  exit = (code) => process.exit(code),
}: CrashGuardOptions = {}): () => void {
  const onRejection = (reason: unknown) =>
    logUnhandledFault('UnhandledRejection', reason);

  const onException = (error: unknown) => {
    logUnhandledFault('UncaughtException', error);
    // Hand the process back to the supervisor rather than carrying on in a
    // state Node tells us not to trust.
    exit(1);
  };

  process.on('unhandledRejection', onRejection);
  process.on('uncaughtException', onException);

  return () => {
    process.off('unhandledRejection', onRejection);
    process.off('uncaughtException', onException);
  };
}
