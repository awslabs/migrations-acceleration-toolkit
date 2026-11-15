/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { publicProcedure } from '../init.js';
import {
  ApproveInputSchema,
  GetApproveStateInputSchema,
  SubmitApprovalInputSchema,
  type IApproveTaskState,
} from '../schema/approve.js';
import fs from 'fs/promises';
import path from 'path';

const TASKS_DIR = '/tmp/mat-core/tasks';

async function ensureTasksDir(): Promise<void> {
  try {
    await fs.mkdir(TASKS_DIR, { recursive: true });
  } catch {
    // Directory might already exist
  }
}

function getTaskFilePath(token: string): string {
  const safeToken = token.replace(/[^a-zA-Z0-9_-]/g, '_');
  return path.join(TASKS_DIR, `approve-${safeToken}.json`);
}

/** Initiates an approve user task. Stores state and waits for user decision via submitApproval. */
export const approve = publicProcedure
  .input(ApproveInputSchema)
  .mutation(async (opts) => {
    const { input, token, callback } = opts.input;
    const { title, description } = input;

    await ensureTasksDir();

    const taskState: IApproveTaskState = {
      title,
      description,
      callback,
      createdAt: new Date().toISOString(),
      status: 'pending',
    };

    const filePath = getTaskFilePath(token);
    await fs.writeFile(filePath, JSON.stringify(taskState, null, 2), 'utf-8');

    console.log(`[ApproveTask] Created approve task ${token}: "${title}"`);

    // User tasks return immediately — the task stays pending until submitApproval is called
    return {};
  });

/** Gets the current state of an approve task by token. */
export const getApproveState = publicProcedure
  .input(GetApproveStateInputSchema)
  .query(async (opts) => {
    const { token } = opts.input;
    const filePath = getTaskFilePath(token);

    const content = await fs.readFile(filePath, 'utf-8');
    return JSON.parse(content) as IApproveTaskState;
  });

/** Submits an approval decision. Calls back to MAT to complete the user task. */
export const submitApproval = publicProcedure
  .input(SubmitApprovalInputSchema)
  .mutation(async (opts) => {
    const { token, approved, message } = opts.input;
    const filePath = getTaskFilePath(token);

    const content = await fs.readFile(filePath, 'utf-8');
    const taskState = JSON.parse(content) as IApproveTaskState;

    if (taskState.status !== 'pending') {
      throw new Error(
        `Task already completed with status: ${taskState.status}`,
      );
    }

    const decidedAt = new Date().toISOString();

    // Update task state
    taskState.status = approved ? 'approved' : 'rejected';
    taskState.message = message;
    taskState.decidedAt = decidedAt;
    await fs.writeFile(filePath, JSON.stringify(taskState, null, 2), 'utf-8');

    console.log(
      `[ApproveTask] Decision for ${token}: ${approved ? 'APPROVED' : 'REJECTED'} — "${message}"`,
    );

    // Call back to MAT with the result
    const callbackBody = approved
      ? {
          token,
          status: 'success' as const,
          output: { approved, message, decidedAt },
        }
      : {
          token,
          status: 'failure' as const,
          error: { code: 'REJECTED', message },
        };

    try {
      const response = await fetch(taskState.callback, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(callbackBody),
      });

      if (!response.ok) {
        console.error(
          `[ApproveTask] Callback failed for token ${token}: ${response.status} ${response.statusText}`,
        );
      } else {
        console.log(`[ApproveTask] Callback successful for token ${token}`);
      }
    } catch (error) {
      console.error(`[ApproveTask] Callback error for token ${token}:`, error);
    }

    return { status: taskState.status };
  });
