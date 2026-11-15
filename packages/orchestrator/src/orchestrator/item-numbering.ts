/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { IExecution } from 'bpmn-server';

/**
 * bpmn-server numbers a restored instance's next item from how many items
 * it reloaded, but the flows a gateway evaluated and did not take used up
 * numbers that were never saved. New items would then sort before the step
 * still waiting, and its token would resume from the wrong item.
 */
export function resumeItemNumbering(execution: IExecution): void {
  const uids = (execution as unknown as { uids: Record<string, number> }).uids;
  const next =
    Math.max(-1, ...execution.getItems().map((item) => item.seq)) + 1;
  uids.item = Math.max(uids.item ?? 0, next);
}
