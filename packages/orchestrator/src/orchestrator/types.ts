/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
export type {
  ExecutionInstance,
  ExecutionInstanceSummary,
  ExecutionItem,
  WorkflowEvent,
  WorkflowEventData,
  ExecutionStatus,
  ExecutionItemStatus,
} from '../schemas/execution.js';

/** Configuration for the WorkflowOrchestrator. */
export interface OrchestratorConfig {
  /** Path to store workflow definitions (default: $MAT_DATA_DIR/workflows) */
  workflowStorePath?: string;
  /** Path to store execution data (default: $MAT_DATA_DIR/data) */
  dataStorePath?: string;
  /** Path to store discovered task definitions (default: $MAT_DATA_DIR/tasks) */
  tasksStorePath?: string;
  /** Path to store runtime task instance metadata (default: $MAT_DATA_DIR/task-instances) */
  taskInstancesStorePath?: string;
  /** Path to store pending messages for early async callbacks (default: $MAT_DATA_DIR/pending-messages) */
  pendingMessagesStorePath?: string;
}
