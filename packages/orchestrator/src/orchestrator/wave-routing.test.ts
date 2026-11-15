/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Drives the real oracle execution BPMN through its two roster-count gateways
 * (R1 at the entry, R2 after the Import) with the orchestrator itself, not a
 * reading of the XML.
 *
 * R1 and R2 are the database engine's first sync task, waveRosterSummary, and
 * the gateways after them branch on `data.Activity_R1.output.eligible`. What
 * the structural BPMN tests cannot show is that the orchestrator actually
 * calls the task, stores its answer where the conditions read it, and calls
 * it again when the wave comes back — so a retried Export is routed by the
 * count at that moment, not the one taken on the way in.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import type { ExecutionInstance } from './types.js';
import {
  readDatabaseWorkflow,
  workflowHarness,
} from './workflow-harness.test-support.js';

const WORKFLOW_ID = 'oracle-execution-routing-test';

type Eligible = {
  UB1: number;
  UA1: number;
  AB3: number;
  A1?: number;
  AQ7?: number;
};

/** What waveRosterSummary answers, one entry per call; the last one repeats. */
let summaries: Eligible[];
let summaryCalls: number;

const { orchestrator, waitForItem, proceed, messageOf, finish } =
  workflowHarness({
    syncTasks: {
      waveRosterSummary: () => {
        const eligible =
          summaries[Math.min(summaryCalls, summaries.length - 1)];
        summaryCalls++;
        return { eligible };
      },
    },
    workflows: { [WORKFLOW_ID]: readDatabaseWorkflow('oracle.execution.bpmn') },
  });

beforeEach(() => {
  summaryCalls = 0;
});

/**
 * The elements the instance has entered, in order — without the flows, and
 * without the boundary events, which get an item of their own while the task
 * they are attached to waits.
 */
async function visited(instanceId: string): Promise<string[]> {
  const instance: ExecutionInstance =
    await orchestrator().getExecutionInstance(instanceId);
  return instance.items
    .map((i) => i.elementId)
    .filter((id) => !id.startsWith('Flow_') && !id.startsWith('Event_Retry_'));
}

/** Starts a wave and takes it through settings, IaC and Deploy, up to R1. */
async function startToEntry(label: string): Promise<string> {
  const { instanceId } = await orchestrator().startWorkflow(
    WORKFLOW_ID,
    '1.0.0',
    { migrationId: `mig-${label}`, entities: [{ id: 'e1' }, { id: 'e2' }] },
    { name: label },
  );
  await proceed(instanceId, 'Activity_ConfigureExecution');
  await finish(instanceId, 'Activity_CompleteIac', { ok: true });
  await proceed(instanceId, 'Activity_ReviewIac');
  await proceed(instanceId, 'Activity_Deploy');
  return instanceId;
}

/** From the Export's callback through U2 and the Import, up to R2's answer. */
async function exportAndImport(instanceId: string) {
  await finish(instanceId, 'Activity_A1c');
  await proceed(instanceId, 'Activity_U2');
  await finish(instanceId, 'Activity_A2c');
}

const between = (path: string[], from: string, to: string) =>
  path.slice(path.indexOf(from) + 1, path.indexOf(to));

/**
 * Records the terminal events the instance emits — what the Platform's wave
 * listener acts on — until `stop()`.
 */
function collectTerminalEvents(instanceId: string) {
  const events: string[] = [];
  const controller = new AbortController();
  const collecting = (async () => {
    try {
      for await (const event of orchestrator().subscribeToAllEvents(
        controller.signal,
      )) {
        if (
          event.instanceId === instanceId &&
          (event.type === 'process.end' || event.type === 'process.terminated')
        ) {
          events.push(event.type);
        }
      }
    } catch (err) {
      if ((err as { name?: string }).name !== 'AbortError') throw err;
    }
  })();
  return {
    async stop(): Promise<string[]> {
      await new Promise((r) => setTimeout(r, 200));
      controller.abort();
      await collecting;
      return events;
    },
  };
}

describe('wave routing by roster count (R1, R2)', () => {
  it('takes a wave holding both Paths through UB1, then UA1, then A1', async () => {
    summaries = [{ UB1: 1, UA1: 1, AB3: 1 }];
    const instanceId = await startToEntry('mixed');

    await proceed(instanceId, 'Activity_UB1');
    await proceed(instanceId, 'Activity_UA1');
    await waitForItem(instanceId, 'Activity_A1c');

    const path = await visited(instanceId);
    expect(between(path, 'Activity_R1', 'Activity_A1')).toEqual([
      'Gateway_R1',
      'Activity_UB1',
      'Gateway_R1a',
      'Activity_UA1',
    ]);
    const instance = await orchestrator().getExecutionInstance(instanceId);
    expect((instance.data as any).Activity_R1.output.eligible).toEqual({
      UB1: 1,
      UA1: 1,
      AB3: 1,
    });
  }, 60_000);

  it('skips UA1 for a wave with no Path A database', async () => {
    summaries = [{ UB1: 2, UA1: 0, AB3: 2 }];
    const instanceId = await startToEntry('path-b');

    await proceed(instanceId, 'Activity_UB1');
    await waitForItem(instanceId, 'Activity_A1c');

    const path = await visited(instanceId);
    expect(path).not.toContain('Activity_UA1');
    expect(between(path, 'Activity_R1', 'Activity_A1')).toEqual([
      'Gateway_R1',
      'Activity_UB1',
      'Gateway_R1a',
    ]);
  }, 60_000);

  it('skips UB1 for a wave with no Path B database', async () => {
    summaries = [{ UB1: 0, UA1: 2, AB3: 0 }];
    const instanceId = await startToEntry('path-a');

    await proceed(instanceId, 'Activity_UA1');
    await waitForItem(instanceId, 'Activity_A1c');

    const path = await visited(instanceId);
    expect(path).not.toContain('Activity_UB1');
    expect(between(path, 'Activity_R1', 'Activity_A1')).toEqual([
      'Gateway_R1',
      'Gateway_R1a',
      'Activity_UA1',
    ]);
  }, 60_000);

  it('counts again when a failed Export comes back, and offers only the entry still needed', async () => {
    // On the way in both Paths need their entry; after the failure only a
    // Path A database is left to export.
    summaries = [
      { UB1: 1, UA1: 1, AB3: 1 },
      { UB1: 0, UA1: 1, AB3: 1 },
    ];
    const instanceId = await startToEntry('retry');
    await proceed(instanceId, 'Activity_UB1');
    await proceed(instanceId, 'Activity_UA1');
    const failedExport = await waitForItem(instanceId, 'Activity_A1c');

    await orchestrator().raiseMessageError(
      instanceId,
      messageOf('Activity_A1c'),
      'A1_DATA_PUMP_EXPORT_FAILED',
      '1 of 2 databases failed',
    );
    await proceed(instanceId, 'Activity_UA1');
    await waitForItem(instanceId, 'Activity_A1c', failedExport);

    expect(summaryCalls).toBe(2);
    const instance = await orchestrator().getExecutionInstance(instanceId);
    expect(instance.status).toBe('running');
    // UB1 ran once, on the way in; the retry went R1 → UA1 only.
    const path = await visited(instanceId);
    expect(path.filter((id) => id === 'Activity_UB1')).toHaveLength(1);
    expect(path.filter((id) => id === 'Activity_UA1')).toHaveLength(2);
    expect((instance.data as any).Activity_R1.output.eligible.UB1).toBe(0);
  }, 60_000);

  it('runs the CDC section after the Import while any Path B database needs it', async () => {
    summaries = [{ UB1: 1, UA1: 1, AB3: 1 }];
    const instanceId = await startToEntry('r2-cdc');
    await proceed(instanceId, 'Activity_UB1');
    await proceed(instanceId, 'Activity_UA1');

    await exportAndImport(instanceId);
    await proceed(instanceId, 'Activity_UB2');

    await waitForItem(instanceId, 'Activity_AB3c');
    const path = await visited(instanceId);
    expect(path).not.toContain('Activity_AF3');
    // The target's triggers and jobs are paused before CDC starts.
    expect(between(path, 'Activity_R2', 'Activity_AB3')).toEqual([
      'Gateway_R2',
      'Activity_UB2',
    ]);
  }, 60_000);

  it('goes from the Import straight to AF3 when no database needs CDC', async () => {
    summaries = [{ UB1: 0, UA1: 1, AB3: 0 }];
    const instanceId = await startToEntry('r2-skip');
    await proceed(instanceId, 'Activity_UA1');

    await exportAndImport(instanceId);

    await waitForItem(instanceId, 'Activity_AF3c');
    const path = await visited(instanceId);
    expect(path).not.toContain('Activity_AB3');
    expect(path).not.toContain('Activity_UB2');
    expect(between(path, 'Activity_A2c', 'Activity_AF3')).toEqual([
      'Activity_R2',
      'Gateway_R2',
    ]);
  }, 60_000);

  it('ends the wave as terminated when a User Task reports its failure, as one does on excluding the last database', async () => {
    summaries = [{ UB1: 0, UA1: 2, AB3: 0 }];
    const instanceId = await startToEntry('all-excluded');
    const ua1 = await waitForItem(instanceId, 'Activity_UA1');

    await orchestrator().raiseError(
      instanceId,
      ua1,
      'WAVE_ALL_EXCLUDED',
      'Every database on this wave is excluded',
    );

    const instance = await orchestrator().getExecutionInstance(instanceId);
    expect(instance.status).toBe('terminated');
    expect(await visited(instanceId)).not.toContain('Activity_A1');
  }, 60_000);

  // The Platform's wave listener records the wave from the first terminal event
  // it hears. A process.end ahead of the process.terminated made a wave whose
  // last database was excluded read as completed, with no Re-run.
  it('reports only process.terminated, never process.end, when a User Task fails the wave', async () => {
    summaries = [{ UB1: 0, UA1: 2, AB3: 0 }];
    const instanceId = await startToEntry('all-excluded-events');
    const ua1 = await waitForItem(instanceId, 'Activity_UA1');

    const terminal = collectTerminalEvents(instanceId);

    await orchestrator().raiseError(
      instanceId,
      ua1,
      'WAVE_ALL_EXCLUDED',
      'Every database on this wave is excluded',
    );
    const events = await terminal.stop();

    expect(events[0]).toBe('process.terminated');
    expect(events).not.toContain('process.end');
  }, 60_000);

  // A retried Async Task leaves its receive task's error in the data, and the
  // instance's stored items do not hold the end event yet when process.end
  // fires. Read together, they made a wave that recovered and finished look
  // failed, so its process.end was dropped and the wave never ended.
  it('reports process.end for a wave that finishes after a retried Export', async () => {
    summaries = [{ UB1: 0, UA1: 1, AB3: 0, A1: 0 }];
    const instanceId = await startToEntry('retry-then-end');
    await proceed(instanceId, 'Activity_UA1');
    const failedExport = await waitForItem(instanceId, 'Activity_A1c');
    await orchestrator().raiseMessageError(
      instanceId,
      messageOf('Activity_A1c'),
      'A1_DATA_PUMP_EXPORT_FAILED',
      '1 of 1 databases failed',
    );
    await proceed(instanceId, 'Activity_UA1');
    await waitForItem(instanceId, 'Activity_A1c', failedExport);

    const terminal = collectTerminalEvents(instanceId);

    await orchestrator().deliverMessage(
      instanceId,
      messageOf('Activity_A1c'),
      {},
    );
    await proceed(instanceId, 'Activity_U2');
    await finish(instanceId, 'Activity_A2c');
    await finish(instanceId, 'Activity_AF3c');
    await proceed(instanceId, 'Activity_UA3');
    await proceed(instanceId, 'Activity_F2');
    await proceed(instanceId, 'Activity_UF4');
    const events = await terminal.stop();

    const instance = await orchestrator().getExecutionInstance(instanceId);
    expect((instance.data as any).Activity_A1c?.error).toBeTruthy();
    expect(instance.status).toBe('end');
    expect(events).toEqual(['process.end']);
  }, 60_000);

  // Stage 4-6: a failed AB3 is counted again at R1, so a mixed wave is not
  // walked through a UA1 no database needs.
  it('takes a failed AB3 back through R1 to UB1 only, even on a mixed wave', async () => {
    // R1 on the way in, R2, then R1 again after AB3 fails.
    summaries = [
      { UB1: 1, UA1: 1, AB3: 1 },
      { UB1: 0, UA1: 0, AB3: 1 },
      { UB1: 1, UA1: 0, AB3: 1 },
    ];
    const instanceId = await startToEntry('ab3-retry');
    await proceed(instanceId, 'Activity_UB1');
    await proceed(instanceId, 'Activity_UA1');
    await exportAndImport(instanceId);
    await proceed(instanceId, 'Activity_UB2');
    await waitForItem(instanceId, 'Activity_AB3c');

    await orchestrator().raiseMessageError(
      instanceId,
      messageOf('Activity_AB3c'),
      'AB3_START_DMS_CDC_FAILED',
      '1 of 1 databases failed',
    );
    await proceed(instanceId, 'Activity_UB1');

    // The first A1c completed long ago; this is the second one.
    await waitForItem(instanceId, 'Activity_A1c');
    const path = await visited(instanceId);
    const afterFailure = path.slice(path.lastIndexOf('Activity_R1'));
    expect(afterFailure.slice(0, 5)).toEqual([
      'Activity_R1',
      'Gateway_R1',
      'Activity_UB1',
      'Gateway_R1a',
      'Activity_A1',
    ]);
  }, 60_000);

  describe('after UQ7 (R3)', () => {
    /** A Path B wave through AB3 and AQ7, up to UQ7's decision. */
    async function toUq7(label: string) {
      const instanceId = await startToEntry(label);
      await proceed(instanceId, 'Activity_UB1');
      await exportAndImport(instanceId);
      await proceed(instanceId, 'Activity_UB2');
      await finish(instanceId, 'Activity_AB3c');
      await waitForItem(instanceId, 'Activity_AQ7c');
      await orchestrator().raiseMessageError(
        instanceId,
        messageOf('Activity_AQ7c'),
        'AQ7_READINESS_EVAL_FAILED',
        '1 of 2 databases failed',
      );
      await proceed(instanceId, 'Activity_UQ7');
      return instanceId;
    }

    it('goes back to AQ7 while UQ7 asked for a report again', async () => {
      // R1, R2, then R3.
      summaries = [
        { UB1: 1, UA1: 0, AB3: 1 },
        { UB1: 0, UA1: 0, AB3: 1 },
        { UB1: 0, UA1: 0, AB3: 1, AQ7: 1 },
      ];
      const instanceId = await toUq7('r3-again');

      await waitForItem(instanceId, 'Activity_AQ7c');
      const path = await visited(instanceId);
      expect(path.filter((id) => id === 'Activity_AQ7')).toHaveLength(2);
      expect(path).not.toContain('Activity_UQ7Q');
      expect(summaryCalls).toBe(3);
    }, 60_000);

    it('goes on to UQ7Q when no report is taken again', async () => {
      summaries = [
        { UB1: 1, UA1: 0, AB3: 1 },
        { UB1: 0, UA1: 0, AB3: 1, AQ7: 0 },
      ];
      const instanceId = await toUq7('r3-on');

      await waitForItem(instanceId, 'Activity_UQ7Q');
      const path = await visited(instanceId);
      expect(between(path, 'Activity_UQ7', 'Activity_UQ7Q')).toEqual([
        'Activity_R3',
        'Gateway_R3',
      ]);
    }, 60_000);
  });

  describe('after UA3 (R4)', () => {
    /** A Path A wave through the Import and AF3, up to UA3's decision. */
    async function toUa3(label: string) {
      const instanceId = await startToEntry(label);
      await proceed(instanceId, 'Activity_UA1');
      await exportAndImport(instanceId);
      await finish(instanceId, 'Activity_AF3c');
      await proceed(instanceId, 'Activity_UA3');
      return instanceId;
    }

    it('goes back to A1 while UA3 sent a database back to export again', async () => {
      // R1, R2, then R4.
      summaries = [
        { UB1: 0, UA1: 1, AB3: 0, A1: 1 },
        { UB1: 0, UA1: 0, AB3: 0, A1: 0 },
        { UB1: 0, UA1: 0, AB3: 0, A1: 1 },
      ];
      const instanceId = await toUa3('r4-refresh');

      await waitForItem(instanceId, 'Activity_A1c');
      const path = await visited(instanceId);
      expect(path.filter((id) => id === 'Activity_A1')).toHaveLength(2);
      expect(path).not.toContain('Activity_F2');
      expect(summaryCalls).toBe(3);
    }, 60_000);

    it('goes on to F2 once every database is approved', async () => {
      summaries = [
        { UB1: 0, UA1: 1, AB3: 0, A1: 1 },
        { UB1: 0, UA1: 0, AB3: 0, A1: 0 },
      ];
      const instanceId = await toUa3('r4-pass');

      await waitForItem(instanceId, 'Activity_F2');
      const path = await visited(instanceId);
      expect(between(path, 'Activity_UA3', 'Activity_F2')).toEqual([
        'Activity_R4',
        'Gateway_Q2A',
      ]);
    }, 60_000);
  });
});
