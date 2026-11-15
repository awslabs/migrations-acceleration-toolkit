/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';

/**
 * Schema for the add task input
 * Per MAT spec, sync tasks receive input and token in the request body
 */
export const AddInputSchema = z.object({
  input: z.object({
    x: z.number().describe('First number to add'),
    y: z.number().describe('Second number to add'),
  }),
  token: z.string().describe('Unique token identifying this task instance'),
});

export type IAddInput = z.TypeOf<typeof AddInputSchema>;

/**
 * Schema for the add task output
 */
export const AddOutputSchema = z.object({
  sum: z.number().describe('The sum of x and y'),
});

export type IAddOutput = z.TypeOf<typeof AddOutputSchema>;

/**
 * Schema for getting task result by token
 */
export const GetAddResultInputSchema = z.object({
  token: z.string().describe('Unique token identifying the task instance'),
});

export type IGetAddResultInput = z.TypeOf<typeof GetAddResultInputSchema>;

/**
 * Schema for the stored task data (input + output)
 */
export const AddTaskDataSchema = z.object({
  input: z.object({
    x: z.number(),
    y: z.number(),
  }),
  output: z.object({
    sum: z.number(),
  }),
  completedAt: z.string(),
});

export type IAddTaskData = z.TypeOf<typeof AddTaskDataSchema>;
