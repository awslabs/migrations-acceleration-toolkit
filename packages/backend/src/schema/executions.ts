/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';
import {
  ExecutionStatusSchema,
  ExecutionItemStatusSchema,
  ExecutionItemSchema,
  ExecutionInstanceSchema,
  ExecutionInstanceSummarySchema,
  WorkflowEventDataSchema,
  WorkflowEventSchema,
} from ':mat/orchestrator';

export { ExecutionStatusSchema, ExecutionItemStatusSchema };

/**
 * API version of ExecutionItemSchema with ISO string datetimes for JSON serialization.
 * Extends the base schema from orchestrator, replacing Date fields with ISO strings.
 */
export const ExecutionItemApiSchema = ExecutionItemSchema.omit({
  startedAt: true,
  endedAt: true,
}).extend({
  startedAt: z.iso.datetime().optional(),
  endedAt: z.iso.datetime().optional(),
  /** Error message if the item failed. */
  error: z.string().optional(),
});

/**
 * API version of ExecutionInstanceSchema with ISO string datetimes for JSON serialization.
 * Extends the base schema from orchestrator, replacing Date fields with ISO strings.
 */
export const ExecutionInstanceApiSchema = ExecutionInstanceSchema.omit({
  items: true,
  startedAt: true,
  endedAt: true,
}).extend({
  items: z.array(ExecutionItemApiSchema),
  startedAt: z.iso.datetime(),
  endedAt: z.iso.datetime().optional(),
});

/**
 * API version of ExecutionInstanceSummarySchema with ISO string datetimes for JSON serialization.
 * Extends the base schema from orchestrator, replacing Date fields with ISO strings.
 */
export const ExecutionInstanceSummaryApiSchema =
  ExecutionInstanceSummarySchema.omit({
    startedAt: true,
    endedAt: true,
  }).extend({
    startedAt: z.iso.datetime(),
    endedAt: z.iso.datetime().optional(),
  });

/**
 * API version of WorkflowEventSchema with ISO string datetimes for JSON serialization.
 * Extends the base schema from orchestrator, replacing Date fields with ISO strings.
 */
export const WorkflowEventApiSchema = WorkflowEventSchema.omit({
  timestamp: true,
}).extend({
  timestamp: z.iso.datetime(),
});

export { WorkflowEventDataSchema };

export const StartExecutionInputSchema = z.object({
  workflowId: z.string(),
  version: z.string(),
  /** Optional human-readable name for this migration. */
  name: z.string().optional(),
  /** Optional description of the migration's purpose or scope. */
  description: z.string().optional(),
  /** Optional tags for categorising or labelling this migration. */
  tags: z.array(z.string()).optional(),
  input: z.record(z.string(), z.unknown()).optional(),
  /**
   * Which migration role template to seed this migration's roles from. Omitted
   * means the default template; if there is none, the migration gets its
   * code-owned roles only.
   */
  roleTemplateId: z.string().min(1).optional(),
});

export const GetExecutionInputSchema = z.object({
  instanceId: z.string(),
});

export const ListExecutionsInputSchema = z.object({
  workflowId: z.string().optional(),
  status: ExecutionStatusSchema.optional(),
  limit: z.number().int().positive().max(100).optional(),
  offset: z.number().int().nonnegative().optional(),
});

export const InvokeItemInputSchema = z.object({
  instanceId: z.string(),
  itemId: z.string(),
  data: z.record(z.string(), z.unknown()).optional(),
});

export const SubscribeExecutionInputSchema = z.object({
  instanceId: z.string(),
});

export const ListExecutionsOutputSchema = z.object({
  executions: z.array(
    ExecutionInstanceSummaryApiSchema.extend({
      migrationId: z.string().uuid().optional(),
    }),
  ),
  total: z.number().int().nonnegative(),
});

/**
 * Engine callback input schema.
 * Per MAT spec, the engine calls back with token, status, output/error.
 */
export const EngineCallbackInputSchema = z.object({
  token: z.string().describe('Task token identifying which task completed'),
  status: z.enum(['success', 'failure']).describe('Task completion status'),
  output: z
    .record(z.string(), z.any())
    .optional()
    .describe('Task output data (on success)'),
  error: z
    .object({
      code: z.string().optional(),
      message: z.string().optional(),
      details: z.any().optional(),
      timestamp: z.string().optional(),
    })
    .optional()
    .describe('Error details (on failure)'),
});

export type EngineCallbackInput = z.infer<typeof EngineCallbackInputSchema>;

export type StartExecutionInput = z.infer<typeof StartExecutionInputSchema>;
export type GetExecutionInput = z.infer<typeof GetExecutionInputSchema>;
export type ListExecutionsInput = z.infer<typeof ListExecutionsInputSchema>;
export type InvokeItemInput = z.infer<typeof InvokeItemInputSchema>;
export type SubscribeExecutionInput = z.infer<
  typeof SubscribeExecutionInputSchema
>;

export type ExecutionItemApi = z.infer<typeof ExecutionItemApiSchema>;
export type ExecutionInstanceApi = z.infer<typeof ExecutionInstanceApiSchema>;
export type ExecutionInstanceSummaryApi = z.infer<
  typeof ExecutionInstanceSummaryApiSchema
>;
export type WorkflowEventApi = z.infer<typeof WorkflowEventApiSchema>;
