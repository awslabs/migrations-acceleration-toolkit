/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';

export const ExecutionStatusSchema = z.enum([
  'running',
  'wait',
  'end',
  'terminated',
]);

export const ExecutionItemStatusSchema = z.enum([
  'enter',
  'start',
  'wait',
  'end',
  'terminated',
  'error',
]);

/**
 * Represents a single execution of a BPMN element.
 *
 * - `id`: Runtime instance identifier, unique per execution. Use this to invoke waiting items.
 * - `elementId`: BPMN element identifier from the workflow definition (XML id attribute).
 *   Multiple items can share the same elementId if the element executes multiple times (e.g., loops).
 */
export const ExecutionItemSchema = z.object({
  /** Runtime instance identifier, unique per execution. Use this to invoke waiting items. */
  id: z.string(),
  /** BPMN element identifier from the workflow definition. */
  elementId: z.string(),
  /** Human-readable name of the element (from BPMN name attribute). */
  name: z.string().optional(),
  /** BPMN element type (e.g., 'bpmn:ServiceTask', 'bpmn:UserTask'). */
  type: z.string(),
  /** Current status of this item execution. */
  status: ExecutionItemStatusSchema,
  /** When this item started executing. */
  startedAt: z.date().optional(),
  /** When this item finished executing. */
  endedAt: z.date().optional(),
  /** Input data passed to this item. */
  input: z.record(z.string(), z.unknown()).optional(),
  /** Output data produced by this item. */
  output: z.record(z.string(), z.unknown()).optional(),
  /** Error message if the item failed. */
  error: z.string().optional(),
  /** Task token for invoking this item (for user/async tasks). */
  taskToken: z.string().optional(),
  /** Engine name that executed this task. */
  engineName: z.string().optional(),
  /** Pilet extension slot name for rendering task UI. */
  extensionSlot: z.string().optional(),

  // CallActivity-specific fields
  /** Child execution instance ID (for CallActivity elements). */
  childInstanceId: z.string().optional(),
  /** Called workflow ID (for CallActivity elements). */
  calledWorkflowId: z.string().optional(),
  /** Called workflow version (for CallActivity elements). */
  calledWorkflowVersion: z.string().optional(),
  /** Called workflow name (for CallActivity elements). */
  calledWorkflowName: z.string().optional(),
});

export const ExecutionInstanceSchema = z.object({
  instanceId: z.string(),
  /** Optional human-readable name for this migration (e.g. "My Workflow - 2026-02-24 13:20"). */
  name: z.string().optional(),
  /** Optional tags for categorising or labelling this migration. */
  tags: z.array(z.string()).optional(),
  workflowId: z.string(),
  workflowVersion: z.string(),
  status: ExecutionStatusSchema,
  /** Original input data passed when starting the workflow (stored in data.$input). */
  input: z.record(z.string(), z.unknown()).optional(),
  /** Workflow output data (from the end event's output). */
  output: z.record(z.string(), z.unknown()).optional(),
  /** Current workflow data state (accumulated during execution). */
  data: z.record(z.string(), z.unknown()),
  items: z.array(ExecutionItemSchema),
  startedAt: z.date().optional(),
  endedAt: z.date().optional(),
});

export const ExecutionInstanceSummarySchema = z.object({
  instanceId: z.string(),
  /** Optional human-readable name for this migration. */
  name: z.string().optional(),
  /** Optional tags for categorising or labelling this migration. */
  tags: z.array(z.string()).optional(),
  workflowId: z.string(),
  workflowVersion: z.string(),
  workflowName: z.string().optional(),
  status: ExecutionStatusSchema,
  startedAt: z.date().optional(),
  endedAt: z.date().optional(),
  /** Item id in the parent workflow that spawned this instance via CallActivity. Absent for top-level runs. */
  parentItemId: z.string().optional(),
});

export const WorkflowEventDataSchema = z.object({
  elementId: z.string().optional(),
  elementName: z.string().optional(),
  elementType: z.string().optional(),
  status: z.string().optional(),
  instanceData: z.record(z.string(), z.unknown()).optional(),
});

export const WorkflowEventSchema = z.object({
  type: z.string(),
  timestamp: z.date(),
  instanceId: z.string(),
  data: WorkflowEventDataSchema,
});

export type ExecutionStatus = z.infer<typeof ExecutionStatusSchema>;
export type ExecutionItemStatus = z.infer<typeof ExecutionItemStatusSchema>;
export type ExecutionItem = z.infer<typeof ExecutionItemSchema>;
export type ExecutionInstance = z.infer<typeof ExecutionInstanceSchema>;
export type ExecutionInstanceSummary = z.infer<
  typeof ExecutionInstanceSummarySchema
>;
export type WorkflowEventData = z.infer<typeof WorkflowEventDataSchema>;
export type WorkflowEvent = z.infer<typeof WorkflowEventSchema>;

// ─── Status helpers ─────────────────────────────────────────────────────────

const TERMINAL_EXECUTION_STATUSES: Set<string> = new Set(['end', 'terminated']);
const TERMINAL_ITEM_STATUSES: Set<string> = new Set([
  'end',
  'terminated',
  'error',
]);

/** Returns true if the execution status is terminal (end or terminated). */
export function isTerminalExecutionStatus(status: string): boolean {
  return TERMINAL_EXECUTION_STATUSES.has(status);
}

/** Returns true if the item status is terminal (end, terminated, or error). */
export function isTerminalItemStatus(status: string): boolean {
  return TERMINAL_ITEM_STATUSES.has(status);
}
