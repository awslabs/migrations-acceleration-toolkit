/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { publicProcedure } from '../init.js';
import {
  WaitInputSchema,
  WaitTaskStateSchema,
  GetWaitStateInputSchema,
  type IWaitTaskState,
} from '../schema/wait.js';
import { TRPCError } from '@trpc/server';
import { promises as fs } from 'fs';
import { join } from 'path';

// Data directory for storing task state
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
  return join(TASKS_DIR, `wait-${sanitizedToken}.json`);
}

/**
 * Async task that waits for a specified number of seconds, then calls back to MAT.
 */
export const wait = publicProcedure
  .input(WaitInputSchema)
  .mutation(async (opts) => {
    const { input, token, callback } = opts.input;
    const { seconds } = input;

    // Store the task state (start + end timestamps) in a JSON file
    await ensureTasksDir();

    const now = new Date();
    const endDate = new Date(now.getTime() + seconds * 1000);

    const startTimestamp = now.toISOString();
    const endTimestamp = endDate.toISOString();

    const taskState: IWaitTaskState = {
      startTimestamp,
      endTimestamp,
      seconds,
    };

    const filePath = getTaskFilePath(token);
    await fs.writeFile(filePath, JSON.stringify(taskState, null, 2), 'utf-8');

    console.log(
      `[WaitTask] Started wait task ${token}: ${seconds}s (${startTimestamp} → ${endTimestamp})`,
    );

    // Set an interval to check every second whether we've reached the endTimestamp
    const interval = setInterval(async () => {
      const currentTime = Date.now();
      const targetTime = endDate.getTime();

      if (currentTime >= targetTime) {
        clearInterval(interval);

        console.log(
          `[WaitTask] Wait complete for token ${token}, calling callback: ${callback}`,
        );

        try {
          const response = await fetch(callback, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              token,
              status: 'success',
              output: {
                endTimestamp: new Date().toISOString(),
              },
            }),
          });

          if (!response.ok) {
            console.error(
              `[WaitTask] Callback failed for token ${token}: ${response.status} ${response.statusText}`,
            );
          } else {
            console.log(`[WaitTask] Callback successful for token ${token}`);
          }
        } catch (error) {
          console.error(`[WaitTask] Callback error for token ${token}:`, error);
        }
      }
    }, 1000);

    // Return empty object per MAT async task spec
    return {};
  });

/**
 * Get wait task state by token
 * This allows the pilet UI to fetch task-specific data (start/end timestamps)
 * using the token for rendering a progress bar
 */
export const getWaitState = publicProcedure
  .input(GetWaitStateInputSchema)
  .output(WaitTaskStateSchema)
  .query(async (opts) => {
    const { token } = opts.input;

    const filePath = getTaskFilePath(token);

    try {
      const data = await fs.readFile(filePath, 'utf-8');
      const taskState = JSON.parse(data) as IWaitTaskState;
      return taskState;
    } catch (error) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Wait task state not found for token: ${token}`,
      });
    }
  });
