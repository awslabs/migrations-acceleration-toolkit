/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Workflow Store Interface
 *
 * Defines the contract for storing and retrieving BPMN workflow definitions.
 * Implementations can use filesystem, database, or other storage mechanisms.
 *
 * Key design decisions:
 * - Workflows only contain an ID - all data is in versions
 * - Workflow versions use semantic versioning (e.g., "1.0.0")
 * - A workflow version is uniquely identified by workflowId + version combination
 * - Versions are immutable - updating creates a new version
 * - Storage structure: {workflowId}/{version}/metadata.json and workflow.bpmn
 */

import {
  WorkflowVersion,
  WorkflowWithVersions,
  WorkflowVersionSummary,
  CreateWorkflowInput,
  UpdateWorkflowInput,
  ListWorkflowsFilter,
} from '../schemas/index.js';

/**
 * Interface for workflow storage operations
 */
export interface IWorkflowStore {
  /**
   * Create a new workflow with an initial version (1.0.0)
   *
   * @param input - Workflow creation input
   * @returns The created workflow version
   */
  createWorkflow(input: CreateWorkflowInput): Promise<WorkflowVersion>;

  /**
   * Get a workflow by ID with all its versions
   *
   * @param workflowId - Workflow UUID
   * @returns The workflow with versions or null if not found
   */
  getWorkflow(workflowId: string): Promise<WorkflowWithVersions | null>;

  /**
   * Update a workflow (creates a new version)
   * Inherits unchanged fields from the previous latest version
   *
   * @param workflowId - Workflow UUID
   * @param input - Update input with changeType and fields to update
   * @returns The new workflow version
   */
  updateWorkflow(
    workflowId: string,
    input: UpdateWorkflowInput,
  ): Promise<WorkflowVersion>;

  /**
   * Delete a workflow and all its versions
   *
   * @param workflowId - Workflow UUID
   */
  deleteWorkflow(workflowId: string): Promise<void>;

  /**
   * List all workflows with optional filtering
   * Returns the latest version summary for each workflow
   *
   * @param filter - Optional filter criteria
   * @returns Array of workflow version summaries (latest version of each workflow)
   */
  listWorkflows(
    filter?: ListWorkflowsFilter,
  ): Promise<WorkflowVersionSummary[]>;

  /**
   * List all versions of a workflow
   * Returns versions sorted by version number descending (newest first)
   *
   * @param workflowId - Workflow UUID
   * @returns Array of workflow version summaries
   */
  listWorkflowVersions(workflowId: string): Promise<WorkflowVersionSummary[]>;

  /**
   * Get a specific workflow version with full details including XML
   *
   * @param workflowId - Workflow UUID
   * @param version - Semantic version string (e.g., "1.0.0")
   * @returns The workflow version or null if not found
   */
  getWorkflowVersion(
    workflowId: string,
    version: string,
  ): Promise<WorkflowVersion | null>;

  /**
   * Delete a specific workflow version
   * Cannot delete the only version of a workflow
   *
   * @param workflowId - Workflow UUID
   * @param version - Semantic version string
   */
  deleteWorkflowVersion(workflowId: string, version: string): Promise<void>;
}
