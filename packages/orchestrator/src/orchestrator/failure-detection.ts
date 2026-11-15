/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { IInstanceData } from 'bpmn-server';
import {
  isTerminalExecutionStatus,
  isTerminalItemStatus,
} from '../schemas/execution.js';
import type { ExecutionStatus } from './types.js';

function hasFailedElement(data: Record<string, unknown> | undefined): boolean {
  if (!data) return false;
  if (data.$error) return true;

  return Object.entries(data).some(([key, value]) => {
    if (key.startsWith('$')) return false;
    const error = (value as { error?: unknown } | null)?.error;
    return typeof error === 'string' && error.length > 0;
  });
}

/**
 * bpmn-server has no failed instance status. A task error with no boundary
 * error event in the workflow model leaves the instance 'running' forever with
 * no process event, and an error routed to a boundary event can end the run at
 * 'end' without ever reaching an end event. Neither reads as a failure, so this
 * guards against workflows whose authors did not model error handling by
 * keying off MAT's own `data[elementId].error` plus whether the run reached an
 * end event, rather than the engine's error routing.
 *
 * A retried task does *not* clear its own error. `preserveHistory` moves the
 * previous attempt into `$history` for sync and async service tasks, but the
 * receive-task half of an Async Task never reaches that code (`serviceCalled`
 * is not called for it — measured), so `data[elementId].error` outlives the
 * failure it describes. That is why a recovered failure is recognised here by
 * the run still having somewhere to go, not by the error field being gone: the
 * live item that the boundary event created is the evidence of recovery.
 */
type ItemState = { type?: string; status?: string };

function hasUnrecoveredFailure(
  instance: IInstanceData,
  items: ItemState[] = (instance.items ?? []) as ItemState[],
): boolean {
  if (!hasFailedElement(instance.data)) return false;

  // Reaching an end event means the workflow completed its modelled path, so
  // it routed around the failure itself.
  const reachedEndEvent = items.some(
    (i) => i.type === 'bpmn:EndEvent' && i.status === 'end',
  );
  if (reachedEndEvent) return false;

  if (isTerminalExecutionStatus(instance.status)) return true;

  // A live item means a boundary event or retry loop may yet recover.
  return !items.some((i) => !isTerminalItemStatus(i.status ?? ''));
}

/**
 * Whether a run that has just ended (`process.end`) ended on a failure nothing
 * recovered from, judged against the execution's live items.
 *
 * `instance.items` cannot be used here: bpmn-server rewrites it only when it
 * saves, and `Execution.end()` emits `process.end` before that save, so the
 * stored items do not hold the end event the run has just reached. Together
 * with the error a retried receive task never clears, the stale items would
 * make a run that recovered and finished read as failed.
 */
export function endedOnUnrecoveredFailure(
  instance: IInstanceData,
  liveItems: ItemState[],
): boolean {
  return hasUnrecoveredFailure(instance, liveItems);
}

export function resolveInstanceStatus(
  instance: IInstanceData,
): ExecutionStatus {
  return hasUnrecoveredFailure(instance)
    ? 'terminated'
    : (instance.status as ExecutionStatus);
}

/**
 * Stamp a failed status onto the instance the engine is about to persist.
 * `Execution.save()` emits `process.saving` with the very object it then writes,
 * so mutating it here is what stops a failed run from being stored — and read
 * back — as still running.
 *
 * @returns true if this call flipped the instance to terminated.
 */
export function markFailedInstance(
  instance: IInstanceData,
  now: Date = new Date(),
): boolean {
  if (instance.status === 'terminated') return false;
  if (!hasUnrecoveredFailure(instance)) return false;

  instance.status = 'terminated';
  instance.endedAt = instance.endedAt || now;
  return true;
}
