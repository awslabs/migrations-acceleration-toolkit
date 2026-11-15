/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';
import { serverFailureMarkdown } from './failure-markdown.js';

/** What a SQL Server step returns for each server. */
export const ServerResultSchema = z.object({
  dbIdentifier: z.string(),
  databases: z
    .array(
      z.object({
        databaseName: z.string(),
        outcome: z.string(),
        message: z.string().optional(),
      }),
    )
    .optional(),
  warnings: z.array(z.string()).optional(),
  /** What stopped the server before its databases, already as markdown (with its warnings). */
  failure: z.string().optional(),
});
export type IServerResult = z.infer<typeof ServerResultSchema>;

/** A database the step failed on, and why. */
export function failedDatabase(
  databaseName: string,
  message: string,
): { databaseName: string; outcome: 'failed'; message: string } {
  return { databaseName, outcome: 'failed', message };
}

/** Fails the server's step with what failed on it, and its warnings under that. */
export function assertServerSucceeded(server: IServerResult): void {
  if (server.failure) throw new Error(server.failure);
  const failures = (server.databases ?? [])
    .filter((database) => database.outcome === 'failed')
    .map(({ databaseName, message }) => ({
      databaseName,
      message: message ?? 'Failed.',
    }));
  if (failures.length === 0) return;
  throw new Error(serverFailureMarkdown(failures, server.warnings));
}
