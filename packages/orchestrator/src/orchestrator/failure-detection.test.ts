/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import type { IInstanceData } from 'bpmn-server';
import {
  markFailedInstance,
  resolveInstanceStatus,
} from './failure-detection.js';

function instance(partial: {
  status: string;
  data?: Record<string, unknown>;
  items?: Array<{
    type?: string;
    status?: string;
    statusDetails?: { bpmnError?: string; errorHandler?: string };
  }>;
}): IInstanceData {
  return partial as unknown as IInstanceData;
}

const startEvent = { type: 'bpmn:StartEvent', status: 'end' };
const endEvent = { type: 'bpmn:EndEvent', status: 'end' };

describe('resolveInstanceStatus', () => {
  describe('runs with no recorded failure', () => {
    it('leaves a completed run as end', () => {
      expect(
        resolveInstanceStatus(
          instance({
            status: 'end',
            data: { $input: {}, Activity_1: { output: { ok: true } } },
            items: [
              startEvent,
              { type: 'bpmn:UserTask', status: 'end' },
              endEvent,
            ],
          }),
        ),
      ).toBe('end');
    });

    it('leaves a run waiting on a task as wait', () => {
      expect(
        resolveInstanceStatus(
          instance({
            status: 'wait',
            data: { $input: {} },
            items: [startEvent, { type: 'bpmn:ReceiveTask', status: 'wait' }],
          }),
        ),
      ).toBe('wait');
    });

    it('leaves an instance with no data untouched', () => {
      expect(resolveInstanceStatus(instance({ status: 'running' }))).toBe(
        'running',
      );
    });

    it('leaves a user-cancelled run as terminated', () => {
      expect(
        resolveInstanceStatus(
          instance({
            status: 'terminated',
            data: { $input: {} },
            items: [
              startEvent,
              { type: 'bpmn:UserTask', status: 'terminated' },
            ],
          }),
        ),
      ).toBe('terminated');
    });
  });

  describe('unrecovered failures', () => {
    // Verified against a real persisted instance: an async task callback
    // reported failure ('Request has expired.'), the engine raised
    // ASSESSMENT_FAILED and routed it through a boundary error event (so the
    // item carries an errorHandler), the run never reached an end event, and
    // the engine still reported the instance as 'end'. This must read as failed.
    it('reports a failure caught by a boundary event but not routed to an end event as terminated', () => {
      expect(
        resolveInstanceStatus(
          instance({
            status: 'end',
            data: {
              $input: {},
              Activity_1adkvw5: { error: 'Request has expired.' },
              errorCode: 'ASSESSMENT_FAILED',
            },
            items: [
              startEvent,
              { type: 'bpmn:SendTask', status: 'end' },
              {
                type: 'bpmn:ReceiveTask',
                status: 'end',
                statusDetails: {
                  bpmnError: 'ASSESSMENT_FAILED',
                  errorHandler: 'boundary-item-id',
                },
              },
              { type: 'bpmn:BoundaryEvent', status: 'end' },
            ],
          }),
        ),
      ).toBe('terminated');
    });

    it('reports a stuck running instance whose items are all terminal as terminated', () => {
      expect(
        resolveInstanceStatus(
          instance({
            status: 'running',
            data: {
              $input: {},
              Activity_1o8rnpx: {
                error:
                  'Failed to invoke engine task: Async task mat-database:discovery initiation failed with status 404',
              },
            },
            items: [
              startEvent,
              { type: 'bpmn:SequenceFlow', status: 'end' },
              { type: 'bpmn:UserTask', status: 'end' },
            ],
          }),
        ),
      ).toBe('terminated');
    });

    it('reports a run that ended without reaching an end event as terminated', () => {
      expect(
        resolveInstanceStatus(
          instance({
            status: 'end',
            data: {
              $input: {},
              Activity_1adkvw5: {
                error: 'AWS was not able to validate the provided credentials',
              },
            },
            items: [
              startEvent,
              { type: 'bpmn:UserTask', status: 'end' },
              { type: 'bpmn:BoundaryEvent', status: 'end' },
              { type: 'bpmn:ReceiveTask', status: 'error' },
            ],
          }),
        ),
      ).toBe('terminated');
    });

    it('reports a workflow-level $error as terminated', () => {
      expect(
        resolveInstanceStatus(
          instance({
            status: 'terminated',
            data: { $error: { code: 'TASK_FAILED', message: 'boom' } },
            items: [],
          }),
        ),
      ).toBe('terminated');
    });

    it('reports a failure on any element, not just the last one', () => {
      expect(
        resolveInstanceStatus(
          instance({
            status: 'end',
            data: {
              Activity_1: { error: 'discovery failed' },
              Activity_2: { output: { ok: true } },
            },
            items: [startEvent, { type: 'bpmn:ServiceTask', status: 'error' }],
          }),
        ),
      ).toBe('terminated');
    });
  });

  describe('failures the workflow recovered from', () => {
    it('keeps a run that failed but reached an end event as end', () => {
      expect(
        resolveInstanceStatus(
          instance({
            status: 'end',
            data: { Activity_1: { error: 'transient failure' } },
            items: [
              startEvent,
              {
                type: 'bpmn:ServiceTask',
                status: 'end',
                statusDetails: {
                  bpmnError: 'SERVICE_ERROR',
                  errorHandler: 'boundary-item-id',
                },
              },
              { type: 'bpmn:BoundaryEvent', status: 'end' },
              endEvent,
            ],
          }),
        ),
      ).toBe('end');
    });

    it('keeps a failed run with a waiting item as running', () => {
      expect(
        resolveInstanceStatus(
          instance({
            status: 'running',
            data: { Activity_1: { error: 'first attempt failed' } },
            items: [
              startEvent,
              { type: 'bpmn:ServiceTask', status: 'error' },
              { type: 'bpmn:ReceiveTask', status: 'wait' },
            ],
          }),
        ),
      ).toBe('running');
    });

    it('keeps a boundary-routed error with a live item still recovering as running', () => {
      // The engine raised a bpmnError and routed it to a boundary event, but a
      // cleanup/retry task is still waiting — the run may yet recover, so the
      // engine-level bpmnError alone must not flip it to terminated.
      expect(
        resolveInstanceStatus(
          instance({
            status: 'running',
            data: { $input: {} },
            items: [
              startEvent,
              {
                type: 'bpmn:ServiceTask',
                status: 'end',
                statusDetails: {
                  bpmnError: 'SERVICE_ERROR',
                  errorHandler: 'boundary-item-id',
                },
              },
              { type: 'bpmn:BoundaryEvent', status: 'end' },
              { type: 'bpmn:ReceiveTask', status: 'wait' },
            ],
          }),
        ),
      ).toBe('running');
    });

    it('keeps a healthy actively-running instance as running', () => {
      expect(
        resolveInstanceStatus(
          instance({
            status: 'running',
            data: { $input: {}, Activity_1: { output: { ok: true } } },
            items: [
              startEvent,
              { type: 'bpmn:ServiceTask', status: 'end' },
              { type: 'bpmn:UserTask', status: 'start' },
            ],
          }),
        ),
      ).toBe('running');
    });

    it('does not treat an unreached end event as recovery', () => {
      expect(
        resolveInstanceStatus(
          instance({
            status: 'end',
            data: { Activity_1: { error: 'failed' } },
            items: [
              startEvent,
              { type: 'bpmn:ServiceTask', status: 'error' },
              { type: 'bpmn:EndEvent', status: 'terminated' },
            ],
          }),
        ),
      ).toBe('terminated');
    });
  });

  describe('failure detection edge cases', () => {
    it('ignores errors under $-prefixed keys', () => {
      expect(
        resolveInstanceStatus(
          instance({
            status: 'end',
            data: { $history: [{ error: 'a previous attempt failed' }] },
            items: [startEvent, { type: 'bpmn:UserTask', status: 'end' }],
          }),
        ),
      ).toBe('end');
    });

    it('ignores empty, null, and non-string error values', () => {
      expect(
        resolveInstanceStatus(
          instance({
            status: 'end',
            data: {
              Activity_1: { error: '' },
              Activity_2: null,
              Activity_3: { error: false },
              Activity_4: { output: {} },
            },
            items: [startEvent, { type: 'bpmn:UserTask', status: 'end' }],
          }),
        ),
      ).toBe('end');
    });
  });
});

describe('markFailedInstance', () => {
  const endedAt = new Date('2026-07-28T10:00:00Z');

  it('stamps status and endedAt on a stuck failed run', () => {
    const stuck = instance({
      status: 'running',
      data: { Activity_1: { error: 'engine task returned 404' } },
      items: [startEvent, { type: 'bpmn:UserTask', status: 'end' }],
    });

    expect(markFailedInstance(stuck, endedAt)).toBe(true);
    expect(stuck.status).toBe('terminated');
    expect(stuck.endedAt).toBe(endedAt);
  });

  it('flips a boundary-caught failure that never reached an end event', () => {
    const failed = instance({
      status: 'end',
      data: { Activity_1adkvw5: { error: 'Request has expired.' } },
      items: [
        startEvent,
        {
          type: 'bpmn:ReceiveTask',
          status: 'end',
          statusDetails: {
            bpmnError: 'ASSESSMENT_FAILED',
            errorHandler: 'boundary-item-id',
          },
        },
        { type: 'bpmn:BoundaryEvent', status: 'end' },
      ],
    });

    expect(markFailedInstance(failed, endedAt)).toBe(true);
    expect(failed.status).toBe('terminated');
  });

  it('preserves an endedAt the engine already set', () => {
    const alreadyEnded = new Date('2026-07-28T09:00:00Z');
    const failed = instance({
      status: 'end',
      data: { Activity_1: { error: 'credentials rejected' } },
      items: [startEvent, { type: 'bpmn:ReceiveTask', status: 'error' }],
    });
    failed.endedAt = alreadyEnded;

    expect(markFailedInstance(failed, endedAt)).toBe(true);
    expect(failed.status).toBe('terminated');
    expect(failed.endedAt).toBe(alreadyEnded);
  });

  it('leaves a healthy run untouched', () => {
    const healthy = instance({
      status: 'running',
      data: { $input: {} },
      items: [startEvent, { type: 'bpmn:ReceiveTask', status: 'wait' }],
    });

    expect(markFailedInstance(healthy, endedAt)).toBe(false);
    expect(healthy.status).toBe('running');
    expect(healthy.endedAt).toBeUndefined();
  });

  it('reports no change when already terminated, so the event fires once', () => {
    const terminated = instance({
      status: 'terminated',
      data: { Activity_1: { error: 'engine task returned 404' } },
      items: [startEvent, { type: 'bpmn:UserTask', status: 'end' }],
    });

    expect(markFailedInstance(terminated, endedAt)).toBe(false);
    expect(terminated.status).toBe('terminated');
  });

  it('does not flip a failed run that recovered and reached an end event', () => {
    const recovered = instance({
      status: 'end',
      data: { Activity_1: { error: 'transient failure' } },
      items: [
        startEvent,
        { type: 'bpmn:ServiceTask', status: 'error' },
        endEvent,
      ],
    });

    expect(markFailedInstance(recovered, endedAt)).toBe(false);
    expect(recovered.status).toBe('end');
  });
});
