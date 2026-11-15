/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { publicProcedure } from '../init.js';
import {
  AddInputSchema,
  AddOutputSchema,
  GetAddResultInputSchema,
  AddTaskDataSchema,
  IAddTaskData,
} from '../schema/add.js';
import { TRPCError } from '@trpc/server';
import { promises as fs } from 'fs';
import { join } from 'path';

// Data directory for storing task results
const DATA_DIR = process.env.DATA_DIR || '/data';
const TASKS_DIR = join(DATA_DIR, 'tasks');

/**
 * Ensure the tasks directory exists
 */
async function ensureTasksDir(): Promise<void> {
  try {
    await fs.mkdir(TASKS_DIR, { recursive: true });
  } catch (error) {
    // Directory might already exist
  }
}

/**
 * Get the file path for a task token
 */
function getTaskFilePath(token: string): string {
  // Sanitize token to prevent path traversal
  const sanitizedToken = token.replace(/[^a-zA-Z0-9-_]/g, '');
  return join(TASKS_DIR, `${sanitizedToken}.json`);
}

/**
 * Add task - Synchronous task that adds two numbers
 * Per MAT spec, this is a sync task that:
 * 1. Accepts input via POST with JSON body including `input` and `token`
 * 2. Processes the request synchronously
 * 3. Returns the result
 * 4. Stores input/output in a JSON file based on the token
 *
 * Note: For tRPC, mutations are POST requests at /api/<procedureName>
 */
export const add = publicProcedure
  .input(AddInputSchema)
  .output(AddOutputSchema)
  .mutation(async (opts) => {
    const { input, token } = opts.input;
    const { x, y } = input;

    // Calculate the sum
    const sum = x + y;

    // Store the task data (input + output) in a JSON file
    await ensureTasksDir();

    const taskData: IAddTaskData = {
      input: { x, y },
      output: { sum },
      completedAt: new Date().toISOString(),
    };

    const filePath = getTaskFilePath(token);
    await fs.writeFile(filePath, JSON.stringify(taskData, null, 2), 'utf-8');

    return { sum };
  });

/**
 * Get add task result by token
 * This allows the pilet UI to fetch task-specific data using the token
 */
export const getAddResult = publicProcedure
  .input(GetAddResultInputSchema)
  .output(AddTaskDataSchema)
  .query(async (opts) => {
    const { token } = opts.input;

    const filePath = getTaskFilePath(token);

    try {
      const data = await fs.readFile(filePath, 'utf-8');
      const taskData = JSON.parse(data) as IAddTaskData;
      return taskData;
    } catch (error) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Task result not found for token: ${token}`,
      });
    }
  });
