/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';

/**
 * Any JSON-serializable value. Uses z.unknown() to avoid recursive $ref/$defs
 * in the generated JSON Schema, which would break OpenAPI spec resolution.
 */
const JsonValueSchema = z.unknown();

/**
 * Schema for the concat task input
 * Per MAT spec, sync tasks receive input and token in the request body
 */
export const ConcatInputSchema = z.object({
  input: z.object({
    left: z.array(JsonValueSchema).describe('First array to concatenate'),
    right: z.array(JsonValueSchema).describe('Second array to concatenate'),
  }),
  token: z.string().describe('Unique token identifying this task instance'),
});

export type IConcatInput = z.TypeOf<typeof ConcatInputSchema>;

/**
 * Schema for the concat task output
 */
export const ConcatOutputSchema = z.object({
  result: z
    .array(JsonValueSchema)
    .describe('The concatenated array (left followed by right)'),
});

export type IConcatOutput = z.TypeOf<typeof ConcatOutputSchema>;

/**
 * Schema for getting task result by token
 */
export const GetConcatResultInputSchema = z.object({
  token: z.string().describe('Unique token identifying the task instance'),
});

export type IGetConcatResultInput = z.TypeOf<typeof GetConcatResultInputSchema>;

/**
 * Schema for the stored task data (input + output)
 */
export const ConcatTaskDataSchema = z.object({
  input: z.object({
    left: z.array(JsonValueSchema),
    right: z.array(JsonValueSchema),
  }),
  output: z.object({
    result: z.array(JsonValueSchema),
  }),
  completedAt: z.string(),
});

export type IConcatTaskData = z.TypeOf<typeof ConcatTaskDataSchema>;
