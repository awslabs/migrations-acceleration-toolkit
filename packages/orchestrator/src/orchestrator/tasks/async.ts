/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { serviceTokenHeaders } from ':mat/common';
import type { StoredTaskDefinition } from '../task-manager.js';
import { TaskInvocationError } from './sync.js';

/**
 * Invoke an async task on a migration engine.
 *
 * Per MAT spec, async tasks:
 * 1. Accept input via POST with JSON body including `input`, `token`, `activityId`, `migrationId`, `waveId`, and `callback`
 * 2. Return 200 OK with empty body immediately
 * 3. Later call the callback URL with results including the token
 *
 * @param task - The task definition from TaskManager
 * @param input - Input data for the task
 * @param token - Pre-generated task token
 * @param instanceId - The execution instance ID
 * @param callbackUrl - URL the engine should call when the task completes
 * @param activityId - BPMN activity id (e.g. Activity_xyz) that invoked this task
 * @param migrationId - The platform migration UUID (from workflow $input.migrationId)
 * @param waveId - The wave UUID (from workflow $input.waveId, present during execution phase)
 * @throws TaskInvocationError if the initiation request fails
 */
export async function invokeAsyncTask(
  task: StoredTaskDefinition,
  input: Record<string, unknown>,
  token: string,
  instanceId: string,
  callbackUrl: string,
  activityId: string,
  migrationId?: string,
  waveId?: string,
): Promise<void> {
  // Build request URL
  const url = `${task.engineUrl}${task.path}`;

  // Build request body per MAT spec for async tasks
  const requestBody: Record<string, unknown> = {
    input,
    token,
    callback: callbackUrl,
    activityId,
    ...(migrationId ? { migrationId } : {}),
    ...(waveId ? { waveId } : {}),
  };

  console.log(`[AsyncTask] Invoking async task ${task.name} at ${url}`);
  console.log(`[AsyncTask] Token: ${token}`);
  console.log(`[AsyncTask] Callback: ${callbackUrl}`);
  console.log(`[AsyncTask] Input:`, JSON.stringify(input, null, 2));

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
        `Async task ${task.name} initiation failed with status ${response.status}`;

      throw new TaskInvocationError(errorMessage, errorCode, errorData);
    }

    console.log(
      `[AsyncTask] Task ${task.name} initiated successfully (waiting for callback)`,
    );
  } catch (error) {
    if (error instanceof TaskInvocationError) {
      throw error;
    }

    // Network or other errors
    const message =
      error instanceof Error ? error.message : 'Unknown error occurred';
    throw new TaskInvocationError(
      `Failed to invoke async task ${task.name}: ${message}`,
      'INVOCATION_FAILED',
      { originalError: message },
    );
  }
}
