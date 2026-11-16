/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * `scheduleDeliveryRetry` runs its retry from a `setTimeout` callback, which has
 * no caller to propagate a rejection to. It used to launch that retry as
 * `void this.changeInstance(...)` — and `changeInstance` deliberately returns the
 * *rejecting* promise (it keeps a separately-swallowed copy for its queue), so
 * `void` left the rejection unhandled. Node answers an unhandled rejection by
 * killing the process, and `mat-backend.service` is `Restart=always`, so a retry
 * that threw took down every in-flight migration and answered every browser with
 * an ALB 502 until systemd got the backend listening again.
 *
 * `attemptRetry` guards its own body, but its first `await` — the
 * `pendingMessageStore` read that decides whether the message is still pending —
 * sits *outside* that try, so the hole is reachable by a plain filesystem error
 * (a partially-written JSON file, EIO, a bad permission).
 *
 * This pins the contract: a retry whose pending-message read fails must be
 * reported and dropped, and must NOT surface as an unhandled rejection.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { WorkflowOrchestrator } from './orchestrator.js';

/** Private surface this test drives directly — there is no product path to it. */
interface OrchestratorInternals {
  scheduleDeliveryRetry(
    instanceId: string,
    messageId: string,
    data: Record<string, unknown>,
    matchingElementIds: Set<string>,
  ): void;
  pendingMessageStore: { has: (i: string, m: string) => Promise<boolean> };
}

const RETRY_DELAY_MS = 500;

const dirs: string[] = [];

async function newOrchestrator(): Promise<WorkflowOrchestrator> {
  const base = await mkdtemp(join(tmpdir(), 'mat-delivery-retry-'));
  dirs.push(base);
  return new WorkflowOrchestrator({
    workflowStorePath: join(base, 'workflows'),
    dataStorePath: join(base, 'data'),
    tasksStorePath: join(base, 'tasks'),
    taskInstancesStorePath: join(base, 'task-instances'),
    pendingMessagesStorePath: join(base, 'pending-messages'),
  });
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })),
  );
});

describe('scheduleDeliveryRetry', () => {
  it('reports a failed pending-message read instead of crashing the process', async () => {
    const orchestrator = await newOrchestrator();
    const internals = orchestrator as unknown as OrchestratorInternals;

    const readError = new Error('EIO: pending-messages read failed');
    vi.spyOn(internals.pendingMessageStore, 'has').mockRejectedValue(readError);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});

    // Anything reaching the process-level handler would have killed the backend
    // in production, so fail the test on it rather than letting it pass silently.
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);

    try {
      internals.scheduleDeliveryRetry(
        'instance-1',
        'Message_test',
        {},
        new Set(['Activity_1']),
      );

      // Past the retry delay, plus room for the rejection to propagate through
      // the changeInstance queue and settle.
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS + 300));
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }

    expect(unhandled).toEqual([]);
    expect(errors).toHaveBeenCalledWith(
      expect.stringContaining("Attempt 1 for message 'Message_test' failed"),
      readError.message,
    );
  });
});
