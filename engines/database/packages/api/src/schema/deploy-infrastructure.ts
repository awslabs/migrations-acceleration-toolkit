/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';
import { ExecutionModeSchema } from './execution-settings.js';
import { SourceEngineSchema } from './source-engine.js';
import {
  TaskEnvelopeSchema,
  TaskWaveIdSchema,
  UserTaskStateSchema,
} from './task.js';

// ─── Task Input/Output ───────────────────────────────────────────────────────

export const DeployInfrastructureInputSchema = TaskEnvelopeSchema.extend({
  input: z.object({
    engine: SourceEngineSchema.describe(
      'Source database engine this task targets',
    ),
    entityIds: z
      .array(z.string())
      .optional()
      .describe(
        "The wave's databases, from its $input.entities: the rows of the deployment check, and the servers the guidance is built for.",
      ),
  }),
  waveId: TaskWaveIdSchema,
});

export type IDeployInfrastructureInput = z.TypeOf<
  typeof DeployInfrastructureInputSchema
>;

export const DeployInfrastructureOutputSchema = z.object({
  proceededAt: z.string(),
});

export type IDeployInfrastructureOutput = z.TypeOf<
  typeof DeployInfrastructureOutputSchema
>;

// ─── Task State ──────────────────────────────────────────────────────────────

export const DeployInfrastructureTaskStateSchema = UserTaskStateSchema.extend({
  waveId: z.string().optional(),
  engine: SourceEngineSchema,
  entityIds: z.array(z.string()).optional(),
  proceededAt: z.string().optional(),
});

export type IDeployInfrastructureTaskState = z.TypeOf<
  typeof DeployInfrastructureTaskStateSchema
>;

// ─── Get Guidance ─────────────────────────────────────────────────────────────

export const GetDeployInfrastructureGuidanceOutputSchema = z.object({
  markdown: z.string(),
});

// ─── Proceed ─────────────────────────────────────────────────────────────────

export const ProceedDeployInfrastructureOutputSchema = z.object({
  success: z.boolean(),
});

// ─── Deployment check (Stage 3-3 / 3-5) ─────────────────────────────────────

/**
 * One database's deployment as MAT reads it before the wave starts (06 D-4
 * (i)): whether MAT can assume its executor role in the Target account, find
 * its RDS stack and read the endpoint from it, and whether the Source DB
 * secret has been filled in — the same reads A1 / A2 make later, made while
 * nothing has been stopped yet. A problem is shown, not enforced.
 */
export const DeployCheckRowSchema = z.object({
  dbIdentifier: z.string(),
  mode: ExecutionModeSchema,
  targetAwsAccountId: z.string().optional(),
  region: z.string().optional(),
  /** `<project>-rds`. */
  stackName: z.string(),
  /** `not-checked`: DBA mode, where MAT never reaches the Target account. */
  result: z.enum(['ready', 'problem', 'not-checked']),
  /** The first read that failed. */
  failedStep: z
    .enum(['account', 'assume-role', 'stack', 'outputs', 'source-secret'])
    .optional(),
  message: z.string().optional(),
  endpoint: z
    .object({ host: z.string(), port: z.string(), serviceName: z.string() })
    .optional(),
  /** Hybrid mode only. Only its state is reported, never its values. */
  sourceSecret: z
    .object({
      name: z.string(),
      state: z.enum(['populated', 'placeholders', 'missing', 'unreadable']),
    })
    .optional(),
  checkedAt: z.string(),
});
export type IDeployCheckRow = z.TypeOf<typeof DeployCheckRowSchema>;

export const GetDeployInfrastructureDatabasesOutputSchema = z.object({
  rows: z.array(DeployCheckRowSchema),
});
