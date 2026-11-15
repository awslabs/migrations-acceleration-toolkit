/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';
import {
  TaskEnvelopeSchema,
  TaskTokenInputSchema,
  TaskWaveIdSchema,
  UserTaskStateSchema,
} from './task.js';

// ─── Task Input/Output ───────────────────────────────────────────────────────

export const ReviewRefineIacInputSchema = TaskEnvelopeSchema.extend({
  input: z.object({}),
  waveId: TaskWaveIdSchema,
});

export type IReviewRefineIacInput = z.TypeOf<typeof ReviewRefineIacInputSchema>;

export const ReviewRefineIacOutputSchema = z.object({
  approved: z.boolean(),
  message: z.string().optional(),
});

export type IReviewRefineIacOutput = z.TypeOf<
  typeof ReviewRefineIacOutputSchema
>;

// ─── Task State ──────────────────────────────────────────────────────────────

export const ReviewRefineIacTaskStateSchema = UserTaskStateSchema.extend({
  waveId: z.string().optional(),
  generateIacToken: z
    .string()
    .describe('Token of the generate-iac task to get original IaC'),
  originalPath: z.string().describe('Path to original generated IaC'),
  refinedPath: z.string().describe('Path to refined/editable copy'),
  archivePath: z.string().describe('Path to zip archive of refined version'),
  decidedAt: z.string().optional(),
  message: z.string().optional(),
  /** ID of the currently active agent task, if any. Set when agent starts, cleared when it finishes. */
  activeAgentTaskId: z.string().optional(),
  /** Status of the active agent task */
  activeAgentStatus: z.enum(['running', 'completed', 'failed']).optional(),
});

export type IReviewRefineIacTaskState = z.TypeOf<
  typeof ReviewRefineIacTaskStateSchema
>;

// ─── File Operations ─────────────────────────────────────────────────────────

export const GetReviewRefineIacFilesOutputSchema = z.object({
  files: z.array(
    z.object({
      path: z.string(),
      size: z.number().int(),
      isDirectory: z.boolean(),
    }),
  ),
  projectName: z.string(),
});

export const GetReviewRefineIacFileContentInputSchema =
  TaskTokenInputSchema.extend({
    filePath: z.string().describe('Relative path of the file to read'),
  });

export const GetReviewRefineIacFileContentOutputSchema = z.object({
  content: z.string(),
  language: z.string().describe('Language hint for syntax highlighting'),
});

export const UpdateReviewRefineIacFileInputSchema = TaskTokenInputSchema.extend(
  {
    filePath: z.string(),
    content: z.string(),
  },
);

export const UpdateReviewRefineIacFileOutputSchema = z.object({
  success: z.boolean(),
});

// ─── Reset ───────────────────────────────────────────────────────────────────

export const ResetReviewRefineIacOutputSchema = z.object({
  success: z.boolean(),
});

// ─── Download ────────────────────────────────────────────────────────────────

export const GetReviewRefineIacDownloadOutputSchema = z.object({
  archiveUrl: z.string().describe('URL to download the .zip archive'),
  fileName: z.string(),
});

// ─── Submit ──────────────────────────────────────────────────────────────────

export const SubmitReviewRefineIacInputSchema = TaskTokenInputSchema.extend({
  approved: z.boolean(),
  message: z.string().optional(),
});

export const SubmitReviewRefineIacOutputSchema = z.object({
  success: z.boolean(),
});

// ─── Agent Refine IaC ───────────────────────────────────────────────────────

export const AgentRefineIacInputSchema = z.object({
  token: z
    .string()
    .describe('Unique token identifying the review-refine-iac task instance'),
  prompt: z
    .string()
    .describe(
      'Natural language instructions for the IaC agent describing what changes to make to the generated infrastructure code. ' +
        'All relevant context about the assessment results (target platform, instance sizing, migration strategy, storage configuration, etc.) ' +
        'should be included in this prompt so the agent has full context to make informed changes.',
    ),
});

export type IAgentRefineIacInput = z.TypeOf<typeof AgentRefineIacInputSchema>;

export const AgentRefineIacOutputSchema = z.object({
  agentTaskId: z
    .string()
    .describe(
      'Unique identifier for the background agent task. Use this to poll for completion.',
    ),
  status: z.enum(['started', 'error']),
  message: z.string().optional(),
});

export type IAgentRefineIacOutput = z.TypeOf<typeof AgentRefineIacOutputSchema>;

// ─── Agent Refine IaC Status ─────────────────────────────────────────────────

export const AgentRefineIacTaskInputSchema = z.object({
  token: z.string().describe('The review-refine-iac task token'),
  agentTaskId: z.string().describe('The agent task ID returned by agentRefine'),
});

export const AgentRefineIacStatusSchema = z.object({
  status: z.enum(['running', 'completed', 'failed']),
  message: z.string().optional(),
  completedAt: z.string().optional(),
  /** Accumulated agent stdout output text */
  output: z.string().optional(),
});

export type IAgentRefineIacStatus = z.TypeOf<typeof AgentRefineIacStatusSchema>;

export const AgentRefineIacProgressUpdateSchema = z.object({
  status: z.enum(['running', 'completed', 'failed']),
  /** Incremental text chunk from the agent's stdout output */
  text: z.string().optional(),
  message: z.string().optional(),
  completedAt: z.string().optional(),
});

export type IAgentRefineIacProgressUpdate = z.TypeOf<
  typeof AgentRefineIacProgressUpdateSchema
>;
