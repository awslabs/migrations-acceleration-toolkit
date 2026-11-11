/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Keep a stray async fault from taking the whole platform down with it.
 *
 * Node's default for an unhandled rejection is to kill the process, and
 * `mat-backend.service` is `Restart=always` / `RestartSec=1`
 * (packages/infra/src/ec2-hosting.ts), so one rejection that nothing awaited
 * meant: every in-flight migration loses its orchestrator state, every connected
 * browser gets an ALB 502 until systemd has the process listening again, and —
 * because the stack died with the process — the logs say nothing about what
 * actually threw.
 *
 * That last part is what makes this more than belt-and-braces. The deployed e2e
 * suite failed for a month on exactly this shape: the backend went down ~2s
 * after a task submit advanced a workflow, the ALB answered 502, the Piral shell
 * rendered its fatal "Error: loading" boundary, and the spec timed out waiting
 * for a task card. The faulting path was never identified because nothing
 * survived to log it.
 *
 * Trade-off, deliberately taken: the backend is a long-running supervisor for
 * many independent migrations, and tRPC already isolates per-request errors, so
 * dying is strictly worse than carrying on with a loud log line. A fire-and-
 * forget path that rejects is still a bug to fix at its source — this makes it
 * findable instead of fatal.
 */
export function logUnhandledFault(kind: string, error: unknown): void {
  console.error(
    `[${kind}] The backend survived an unhandled fault — this is a bug, ` +
      `please fix the faulting path:`,
    error instanceof Error ? (error.stack ?? error.message) : error,
  );
}

/**
 * Install the process-level handlers. Call once, before anything else does async
 * work, so nothing can fault ahead of the handlers.
 *
 * @returns a function that removes them again (for tests).
 */
export function installCrashGuard(): () => void {
  const onRejection = (reason: unknown) =>
    logUnhandledFault('UnhandledRejection', reason);
  const onException = (error: unknown) =>
    logUnhandledFault('UncaughtException', error);

  process.on('unhandledRejection', onRejection);
  process.on('uncaughtException', onException);

  return () => {
    process.off('unhandledRejection', onRejection);
    process.off('uncaughtException', onException);
  };
}
