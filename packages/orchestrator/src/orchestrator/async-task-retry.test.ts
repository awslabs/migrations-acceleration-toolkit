/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Drives the real oracle execution BPMN through an Async Task failure and the
 * retry that follows, twice over: failure → retry → success, and failure →
 * retry → failure.
 *
 * Both outcomes were broken by one field. `raiseError` writes
 * `data[<receiveTaskId>].error` and nothing ever clears it — the app-delegate
 * hook that would (`serviceCalled`'s ReceiveTask branch) is never called for a
 * receive task. `mapAndEnrichItems` then forced the *re-entered* receive task to
 * `status: 'error'`, so every `status === 'wait'` filter in this file missed the
 * item that was actually waiting:
 *
 * - the retry's own success callback had nowhere to be delivered and was
 *   buffered in PendingMessageStore forever (the wave stalled at the export);
 * - a second failure found no waiting item and `raiseMessageError` took its
 *   no-waiting-items branch, which hard-sets the instance to `terminated` —
 *   "the retry worked once, then the migration silently died", with no product
 *   path back.
 *
 * Both are covered here because they are the same bug seen from two sides, and
 * neither is visible in a test that stops at the landing task: the boundary
 * event routes correctly in both, and only the *second* outcome tells you
 * whether the failed attempt's error is still being read as current.
 *
 * There was no test anywhere for `raiseError`/`raiseMessageError` before this.
 */
import { describe, it, expect } from 'vitest';
import type { ExecutionInstance, ExecutionItem } from './types.js';
import {
  readDatabaseWorkflow,
  workflowHarness,
} from './workflow-harness.test-support.js';

const CONFIGURE = 'Activity_ConfigureExecution';
const COMPLETE_IAC = 'Activity_CompleteIac';
const REVIEW_IAC = 'Activity_ReviewIac';
const DEPLOY = 'Activity_Deploy';
const UA1 = 'Activity_UA1';
const A1C = 'Activity_A1c';
const U2 = 'Activity_U2';

const { orchestrator, waitForItem, proceed, messageOf, finish } =
  workflowHarness({
    // waveRosterSummary (R1, R2): a Path A wave of one database that has not
    // exported yet, so R1 sends it to UA1.
    syncTasks: {
      waveRosterSummary: () => ({ eligible: { UB1: 0, UA1: 1, AB3: 0 } }),
    },
    workflows: {
      'oracle-execution-retry-test': readDatabaseWorkflow(
        'oracle.execution.bpmn',
      ),
    },
  });

const itemsFor = (instance: ExecutionInstance, elementId: string) =>
  instance.items.filter((i) => i.elementId === elementId);

/**
 * Runs a Path A wave as far as the export's callback (`Activity_A1c` waiting),
 * which is where an Async Task failure is raised.
 */
async function runToExportWait(label: string): Promise<string> {
  const started = await orchestrator().startWorkflow(
    'oracle-execution-retry-test',
    '1.0.0',
    {
      migrationId: `mig-${label}`,
      entities: [
        { id: 'e1', metadata: { recMigrationStrategy: 'oracle-data-pump' } },
      ],
    },
    { name: label },
  );
  const instanceId = started.instanceId;

  // No `manual` in the output, so Gateway_Manual takes its Hybrid default.
  await proceed(instanceId, CONFIGURE);
  await finish(instanceId, COMPLETE_IAC, { ok: true });
  await proceed(instanceId, REVIEW_IAC);
  await proceed(instanceId, DEPLOY);
  await proceed(instanceId, UA1);

  await waitForItem(instanceId, A1C);
  return instanceId;
}

/**
 * Fails the export, walks the recovery (boundary event → R1 → UA1) and returns
 * the ids of the failed attempt and the fresh one now waiting on the same
 * element.
 */
async function failAndRetryExport(
  instanceId: string,
  message: string,
): Promise<{ failedItemId: string; retriedItemId: string }> {
  const failedItemId = await waitForItem(instanceId, A1C);

  await orchestrator().raiseMessageError(
    instanceId,
    messageOf(A1C),
    'EXPORT_FAILED',
    message,
  );

  // The boundary event routes through R1 back to this wave's entry User Task —
  // there is no retry node; that task's own Proceed is the retry.
  await proceed(instanceId, UA1);

  const retriedItemId = await waitForItem(instanceId, A1C, failedItemId);
  return { failedItemId, retriedItemId };
}

describe('Async Task failure and retry', () => {
  it('keeps the error on the failed attempt and lets the retry succeed', async () => {
    const instanceId = await runToExportWait('retry-success');
    const { failedItemId, retriedItemId } = await failAndRetryExport(
      instanceId,
      'first export failed',
    );

    expect(retriedItemId).not.toBe(failedItemId);

    const instance = await orchestrator().getExecutionInstance(instanceId);
    const byId = new Map<string, ExecutionItem>(
      itemsFor(instance, A1C).map((i) => [i.id, i]),
    );

    // The message stays with the attempt it describes…
    const failed = byId.get(failedItemId)!;
    expect(failed.error).toBe('first export failed');
    expect(failed.status).not.toBe('wait');

    // …and the new attempt is clean, which is what every `status === 'wait'`
    // filter in the orchestrator depends on. Before this, the re-entered task
    // read as `error` and the retry's callback had nowhere to go.
    const retried = byId.get(retriedItemId)!;
    expect(retried.status).toBe('wait');
    expect(retried.error).toBeUndefined();

    // The stored error is scoped to the attempt that failed, not to the element.
    const data = instance.data as Record<string, any>;
    expect(data[A1C]?.error).toBe('first export failed');
    expect(data[A1C]?.$errorItemId).toBe(failedItemId);

    // The retry's own success callback is delivered, and the wave moves on.
    await finish(instanceId, A1C, { dumpFiles: ['e1.dmp'] });
    await waitForItem(instanceId, U2);

    const after = await orchestrator().getExecutionInstance(instanceId);
    expect(after.status).toBe('running');
  }, 60_000);

  it('survives a second failure instead of terminating the wave', async () => {
    const instanceId = await runToExportWait('retry-failure');
    const { retriedItemId } = await failAndRetryExport(
      instanceId,
      'first export failed',
    );

    await orchestrator().raiseMessageError(
      instanceId,
      messageOf(A1C),
      'EXPORT_FAILED',
      'second export failed',
    );

    // Same recovery as the first failure: the wave parks on UA1 again. The
    // instance previously went `terminated` here, with `data.$error` set and no
    // way back.
    await waitForItem(instanceId, UA1);

    const instance = await orchestrator().getExecutionInstance(instanceId);
    expect(instance.status).toBe('running');
    expect((instance.data as Record<string, any>).$error).toBeUndefined();

    // The second failure's message replaces the first, scoped to the attempt
    // that just failed.
    const data = instance.data as Record<string, any>;
    expect(data[A1C]?.error).toBe('second export failed');
    expect(data[A1C]?.$errorItemId).toBe(retriedItemId);
  }, 60_000);
});
