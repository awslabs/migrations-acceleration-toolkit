/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';
import {
  AsyncTaskStateSchema,
  AsyncTaskStatusSchema,
  TaskActivityIdSchema,
  TaskEnvelopeSchema,
  TaskProgressSchema,
  TaskTokenInputSchema,
  TaskWaveIdSchema,
} from './task.js';

/**
 * Schema for the generate-iac async task input.
 * Per MAT spec, async tasks receive input, token, callback, and migrationId in the request body.
 */
export const GenerateIacInputSchema = TaskEnvelopeSchema.extend({
  input: z.object({
    entityIds: z
      .array(z.string())
      .optional()
      .describe(
        'Entity ids (dbIdentifier) to generate IaC for. Supplied by the execution workflow from its wave $input.entities so records can be resolved across sub-workflow scopes. When omitted, falls back to the latest assessment revision in the invoking activity scope.',
      ),
  }),
  activityId: TaskActivityIdSchema,
  waveId: TaskWaveIdSchema,
});

export type IGenerateIacInput = z.TypeOf<typeof GenerateIacInputSchema>;

/**
 * Schema for the generate-iac async task output (sent to callback).
 */
export const GenerateIacOutputSchema = z.object({
  message: z.string().describe('Human-readable status message'),
  generatedAt: z
    .string()
    .datetime()
    .describe('ISO 8601 timestamp when generation completed'),
  outputPath: z.string().optional().describe('Path to generated files on disk'),
  archivePath: z.string().optional().describe('Path to zip archive on disk'),
  filesGenerated: z
    .number()
    .int()
    .optional()
    .describe('Number of files generated'),
});

export type IGenerateIacOutput = z.TypeOf<typeof GenerateIacOutputSchema>;

/**
 * Stored state for a generate-iac task.
 */
export const GenerateIacTaskStateSchema = AsyncTaskStateSchema.extend({
  activityId: z.string().optional(),
  waveId: z.string().optional(),
  outputPath: z.string().optional(),
  archivePath: z.string().optional(),
  filesGenerated: z.number().int().optional(),
  target: z.string().optional(),
  migrationStrategy: z.string().optional(),
  /**
   * Non-blocking warnings surfaced during generation (e.g. the target region
   * offers no engine version for the recommended major version).
   */
  warnings: z.array(z.string()).optional(),
});

export type IGenerateIacTaskState = z.TypeOf<typeof GenerateIacTaskStateSchema>;

/**
 * Schema for each progress update yielded by the subscription.
 */
export const GenerateIacProgressUpdateSchema = z.object({
  status: AsyncTaskStatusSchema,
  progress: TaskProgressSchema,
  message: z.string().optional(),
});

export type IGenerateIacProgressUpdate = z.TypeOf<
  typeof GenerateIacProgressUpdateSchema
>;

// ─── File Listing ────────────────────────────────────────────────────────────

export const GenerateIacFileEntrySchema = z.object({
  path: z.string().describe('Relative file path within the generated project'),
  size: z.number().int().describe('File size in bytes'),
  isDirectory: z.boolean(),
});

export const GetGenerateIacFilesOutputSchema = z.object({
  files: z.array(GenerateIacFileEntrySchema),
  projectName: z.string(),
});

export type IGenerateIacFileEntry = z.TypeOf<typeof GenerateIacFileEntrySchema>;

// ─── File Content ────────────────────────────────────────────────────────────

export const GetGenerateIacFileContentInputSchema = TaskTokenInputSchema.extend(
  {
    filePath: z.string().describe('Relative path of the file to read'),
  },
);

export const GetGenerateIacFileContentOutputSchema = z.object({
  content: z.string(),
  language: z.string().describe('Language hint for syntax highlighting'),
});

// ─── File Update ─────────────────────────────────────────────────────────────

export const UpdateGenerateIacFileInputSchema = TaskTokenInputSchema.extend({
  filePath: z.string(),
  content: z.string(),
});

export const UpdateGenerateIacFileOutputSchema = z.object({
  success: z.boolean(),
});

// ─── Download ────────────────────────────────────────────────────────────────

export const GetGenerateIacDownloadOutputSchema = z.object({
  archiveUrl: z.string().describe('URL to download the .zip archive'),
  fileName: z.string(),
});
