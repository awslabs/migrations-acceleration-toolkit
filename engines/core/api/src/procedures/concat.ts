/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { publicProcedure } from '../init.js';
import {
  ConcatInputSchema,
  ConcatOutputSchema,
  GetConcatResultInputSchema,
  ConcatTaskDataSchema,
  IConcatTaskData,
} from '../schema/concat.js';
import { TRPCError } from '@trpc/server';
import { promises as fs } from 'fs';
import { join } from 'path';

// Data directory for storing task results
const DATA_DIR = process.env.DATA_DIR || '/data';
const TASKS_DIR = join(DATA_DIR, 'tasks');

async function ensureTasksDir(): Promise<void> {
  try {
    await fs.mkdir(TASKS_DIR, { recursive: true });
  } catch {
    // Directory might already exist
  }
}

function getTaskFilePath(token: string): string {
  const sanitizedToken = token.replace(/[^a-zA-Z0-9-_]/g, '');
  return join(TASKS_DIR, `${sanitizedToken}.json`);
}

/**
 * Concat task - Synchronous task that concatenates two arrays
 * Accepts two arrays "left" and "right" of any JSON-serializable items and
 * returns a single "result" array containing left followed by right.
 */
export const concat = publicProcedure
  .input(ConcatInputSchema)
  .output(ConcatOutputSchema)
  .mutation(async (opts) => {
    const { input, token } = opts.input;
    const { left, right } = input;

    const result = [...left, ...right];

    await ensureTasksDir();

    const taskData: IConcatTaskData = {
      input: { left, right },
      output: { result },
      completedAt: new Date().toISOString(),
    };

    const filePath = getTaskFilePath(token);
    await fs.writeFile(filePath, JSON.stringify(taskData, null, 2), 'utf-8');

    return { result };
  });

/**
 * Get concat task result by token
 */
export const getConcatResult = publicProcedure
  .input(GetConcatResultInputSchema)
  .output(ConcatTaskDataSchema)
  .query(async (opts) => {
    const { token } = opts.input;

    const filePath = getTaskFilePath(token);

    try {
      const data = await fs.readFile(filePath, 'utf-8');
      return JSON.parse(data) as IConcatTaskData;
    } catch {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Task result not found for token: ${token}`,
      });
    }
  });
