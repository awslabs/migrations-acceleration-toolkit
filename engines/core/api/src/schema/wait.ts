/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';

/**
 * Schema for the wait task input
 * Per MAT spec, async tasks receive input, token, and callback in the request body
 */
export const WaitInputSchema = z.object({
  input: z.object({
    seconds: z.number().min(1).describe('Number of seconds to wait'),
  }),
  token: z.string().describe('Unique token identifying this task instance'),
  callback: z.url().describe('Callback URL to call when task completes'),
});

export type IWaitInput = z.TypeOf<typeof WaitInputSchema>;

/**
 * Schema for the wait task output (sent to callback)
 * Also used to generate the outputSchema for /.mat/tasks via z.toJSONSchema()
 */
export const WaitOutputSchema = z.object({
  endTimestamp: z.iso
    .datetime()
    .describe('ISO string timestamp when the wait completed'),
});

export type IWaitOutput = z.TypeOf<typeof WaitOutputSchema>;

/**
 * Schema for getting wait task state by token
 */
export const GetWaitStateInputSchema = z.object({
  token: z.string().describe('Unique token identifying the task instance'),
});

export type IGetWaitStateInput = z.TypeOf<typeof GetWaitStateInputSchema>;

/**
 * Schema for the stored wait task state
 */
export const WaitTaskStateSchema = z.object({
  startTimestamp: z.iso
    .datetime()
    .describe('ISO string timestamp when the wait started'),
  endTimestamp: z.iso
    .datetime()
    .describe('ISO string target timestamp when the wait will complete'),
  seconds: z.number().describe('Number of seconds to wait'),
});

export type IWaitTaskState = z.TypeOf<typeof WaitTaskStateSchema>;
