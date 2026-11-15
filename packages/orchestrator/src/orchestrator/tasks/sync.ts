/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { serviceTokenHeaders } from ':mat/common';
import type { StoredTaskDefinition } from '../task-manager.js';

/**
 * Error thrown when a task invocation fails
 */
export class TaskInvocationError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'TaskInvocationError';
  }
}

/**
 * Invoke a sync task on a migration engine.
 *
 * @param task - The task definition from TaskManager
 * @param input - Input data for the task
 * @param token - Pre-generated task token
 * @param instanceId - The execution instance ID
 * @param activityId - BPMN activity id (e.g. Activity_xyz) that invoked this task
 * @param migrationId - The platform migration UUID (from workflow $input.migrationId)
 * @param waveId - The wave UUID (from workflow $input.waveId, present during execution phase)
 * @returns Task output data
 * @throws TaskInvocationError if the task fails
 */
export async function invokeSyncTask(
  task: StoredTaskDefinition,
  input: Record<string, unknown>,
  token: string,
  instanceId: string,
  activityId: string,
  migrationId?: string,
  waveId?: string,
): Promise<Record<string, unknown>> {
  // Build request URL
  const url = `${task.engineUrl}${task.path}`;

  // Build request body per MAT spec
  const requestBody: Record<string, unknown> = {
    input,
    token,
    activityId,
    ...(migrationId ? { migrationId } : {}),
    ...(waveId ? { waveId } : {}),
  };

  console.log(`[SyncTask] Invoking sync task ${task.name} at ${url}`);
  console.log(`[SyncTask] Token: ${token}`);
  console.log(`[SyncTask] Input:`, JSON.stringify(input, null, 2));

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        // The platform calling an engine on a user's behalf (R11). The request has already
        // been authorized — by the procedure the user called — and it travels the same
        // Traefik route the browser uses, where MAT now authorizes engine traffic
        // (middleware/engine-authz.ts). The service token is what distinguishes this
        // internal hop from a browser request, so the gateway lets it through instead of
        // looking for a user it would never find.
        ...serviceTokenHeaders('platform'),
      },
      body: JSON.stringify(requestBody),
    });

    if (!response.ok) {
      // Try to parse error response
      let errorData: { error?: { code?: string; message?: string } } = {};
      try {
        errorData = (await response.json()) as {
          error?: { code?: string; message?: string };
        };
      } catch {
        // Ignore JSON parse errors
      }

      const errorCode = errorData.error?.code || `HTTP_${response.status}`;
      const errorMessage =
        errorData.error?.message ||
        `Task ${task.name} failed with status ${response.status}`;

      throw new TaskInvocationError(errorMessage, errorCode, errorData);
    }

    // Parse response based on protocol
    const responseData = await response.json();
    let output: Record<string, unknown>;

    if (task.protocol === 'trpc') {
      // tRPC protocol: response is nested under result.data
      const trpcResponse = responseData as {
        result?: { data?: Record<string, unknown> };
      };

      if (!trpcResponse.result?.data) {
        throw new TaskInvocationError(
          `Invalid tRPC response from task ${task.name}: missing result.data`,
          'INVALID_TRPC_RESPONSE',
          { response: responseData },
        );
      }

      output = trpcResponse.result.data;
    } else {
      // rest-json protocol: response is the direct output
      output = responseData as Record<string, unknown>;
    }

    console.log(
      `[SyncTask] Task ${task.name} completed successfully:`,
      JSON.stringify(output, null, 2),
    );

    return output;
  } catch (error) {
    if (error instanceof TaskInvocationError) {
      throw error;
    }

    // Network or other errors
    const message =
      error instanceof Error ? error.message : 'Unknown error occurred';
    throw new TaskInvocationError(
      `Failed to invoke task ${task.name}: ${message}`,
      'INVOCATION_FAILED',
      { originalError: message },
    );
  }
}
