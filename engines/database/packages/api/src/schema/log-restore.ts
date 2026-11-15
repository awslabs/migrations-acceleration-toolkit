/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';
import { ServerResultSchema } from '../execution-runtime/server-result.js';

const DatabaseLogRestoresSchema = z.object({
  databaseName: z.string(),
  outcome: z.enum(['restoring', 'caught-up', 'waiting', 'failed']),
  caughtUpTo: z.string().optional(),
  queued: z.array(z.string()).optional(),
  message: z.string().optional(),
  /** Waiting does not fix its failure: the database is not restoring on the target, or RDS keeps failing the same log. */
  cannotContinue: z.literal(true).optional(),
  /** The log RDS failed last, which MAT restores again. */
  failedRestore: z
    .object({
      fileName: z.string(),
      taskId: z.string(),
      lifecycle: z.string(),
      taskInfo: z.string(),
    })
    .optional(),
});
export type IDatabaseLogRestores = z.TypeOf<typeof DatabaseLogRestoresSchema>;

export const ServerLogRestoresSchema = ServerResultSchema.extend({
  logBackupIntervalMinutes: z.number().optional(),
  databases: z.array(DatabaseLogRestoresSchema),
});
export type IServerLogRestores = z.TypeOf<typeof ServerLogRestoresSchema>;
