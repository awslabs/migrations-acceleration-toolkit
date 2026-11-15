/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';
import { ServerResultSchema } from '../execution-runtime/server-result.js';

const DatabaseRestoreResultSchema = z.object({
  databaseName: z.string(),
  outcome: z.enum([
    'restored',
    'already-online',
    'already-restoring',
    'failed',
  ]),
  message: z.string().optional(),
});
export type IDatabaseRestoreResult = z.TypeOf<
  typeof DatabaseRestoreResultSchema
>;

export const ServerRestoreResultSchema = ServerResultSchema.extend({
  databases: z.array(DatabaseRestoreResultSchema),
});
export type IServerRestoreResult = z.TypeOf<typeof ServerRestoreResultSchema>;
