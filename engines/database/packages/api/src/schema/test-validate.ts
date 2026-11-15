/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';
import {
  TaskEnvelopeSchema,
  TaskWaveIdSchema,
  UserTaskStateSchema,
} from './task.js';

// ─── Task Input/Output ───────────────────────────────────────────────────────

export const TestValidateInputSchema = TaskEnvelopeSchema.extend({
  input: z.object({}),
  waveId: TaskWaveIdSchema,
});

export type ITestValidateInput = z.TypeOf<typeof TestValidateInputSchema>;

export const TestValidateOutputSchema = z.object({
  proceededAt: z.string(),
});

export type ITestValidateOutput = z.TypeOf<typeof TestValidateOutputSchema>;

// ─── Task State ──────────────────────────────────────────────────────────────

export const TestValidateTaskStateSchema = UserTaskStateSchema.extend({
  waveId: z.string().optional(),
  proceededAt: z.string().optional(),
});

export type ITestValidateTaskState = z.TypeOf<
  typeof TestValidateTaskStateSchema
>;

// ─── Get Guidance ─────────────────────────────────────────────────────────────

export const GetTestValidateGuidanceOutputSchema = z.object({
  markdown: z.string(),
});

// ─── Proceed ─────────────────────────────────────────────────────────────────

export const ProceedTestValidateOutputSchema = z.object({
  success: z.boolean(),
});
