/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';
import { SourceEngineSchema } from './source-engine.js';
import {
  TaskEnvelopeSchema,
  TaskWaveIdSchema,
  UserTaskStateSchema,
} from './task.js';

// ─── Task Input/Output ───────────────────────────────────────────────────────

export const DataMigrationInputSchema = TaskEnvelopeSchema.extend({
  input: z.object({
    engine: SourceEngineSchema.describe(
      'Source database engine this task targets',
    ),
  }),
  waveId: TaskWaveIdSchema,
});

export type IDataMigrationInput = z.TypeOf<typeof DataMigrationInputSchema>;

export const DataMigrationOutputSchema = z.object({
  proceededAt: z.string(),
});

export type IDataMigrationOutput = z.TypeOf<typeof DataMigrationOutputSchema>;

// ─── Task State ──────────────────────────────────────────────────────────────

export const DataMigrationTaskStateSchema = UserTaskStateSchema.extend({
  waveId: z.string().optional(),
  engine: SourceEngineSchema,
  proceededAt: z.string().optional(),
});

export type IDataMigrationTaskState = z.TypeOf<
  typeof DataMigrationTaskStateSchema
>;

// ─── Get Guidance ─────────────────────────────────────────────────────────────

export const GetDataMigrationGuidanceOutputSchema = z.object({
  markdown: z.string(),
});

// ─── Proceed ─────────────────────────────────────────────────────────────────

export const ProceedDataMigrationOutputSchema = z.object({
  success: z.boolean(),
});
