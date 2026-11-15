/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { EventEmitter } from 'events';
import { z } from 'zod';

/**
 * Unified engine progress event types.
 * These cover all phases of engine operations:
 * - Container lifecycle (pulling, deploying, running, stopping)
 * - Task discovery (waiting, discovering, registered)
 * - Operations (deleting)
 */
export const EngineProgressEventTypeEnum = z.enum([
  // Container lifecycle events
  'pulling', // Pulling Docker image
  'pulled', // Docker image pulled successfully
  'deploying', // Deploying container
  'running', // Container is running
  'pull_failed', // Failed to pull Docker image
  'deploy_failed', // Failed to deploy container
  'stopping', // Stopping container
  'stopped', // Container stopped
  // Task discovery events
  'waiting_for_engine', // Waiting for engine to be ready
  'engine_ready', // Engine is ready (health check passed)
  'discovering_tasks', // Discovering tasks from engine
  'tasks_registered', // All tasks have been registered
  'discovery_failed', // Task discovery failed
  // Delete operation events
  'deleting', // Deleting engine
  'deleted', // Engine deleted
  // Final status events
  'ready', // Engine is fully ready
  'error', // An error occurred
]);

export type EngineProgressEventType = z.infer<
  typeof EngineProgressEventTypeEnum
>;

/**
 * Unified engine progress event schema.
 * A single event type that covers all engine operations.
 */
export const EngineProgressEventSchema = z.object({
  engineId: z.string(),
  eventType: EngineProgressEventTypeEnum,
  message: z.string().optional(),
  /** Engine name from metadata (available after engine_ready) */
  engineMetadataName: z.string().optional(),
  /** Engine description from metadata (available after engine_ready) */
  engineMetadataDescription: z.string().optional(),
  /** Total tasks registered (available for tasks_registered) */
  totalTasks: z.number().optional(),
  /** Error message (available for error events) */
  error: z.string().optional(),
});

export type EngineProgressEvent = z.infer<typeof EngineProgressEventSchema>;

class EngineEventEmitter extends EventEmitter {
  /**
   * Emit a unified engine progress event.
   */
  emitProgressEvent(event: EngineProgressEvent) {
    this.emit('progress', event);
  }
}

export const engineEvents = new EngineEventEmitter();
