/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';
import { JsonSchemaSchema } from './json-schema.js';

/**
 * Semantic version string schema (e.g., "1.0.0", "2.1.3")
 */
export const SemVerSchema = z
  .string()
  .regex(/^\d+\.\d+\.\d+$/, 'Must be valid semver (e.g., "1.0.0")');

/**
 * Change type for version increments
 */
export const ChangeTypeSchema = z.enum(['major', 'minor', 'patch']);

/**
 * Workflow schema - only contains ID and metadata
 * All workflow data is stored in versions
 */
export const WorkflowTypeSchema = z.enum(['workflow', 'migration-workflow']);

export const WorkflowSchema = z.object({
  /** Unique identifier for the workflow (UUID) */
  id: z.string(),

  /** When the workflow was first created */
  createdAt: z.date(),

  /** The latest version string (e.g., "1.2.0") */
  latestVersion: SemVerSchema,

  /** If true, this workflow was registered by an engine and cannot be edited */
  immutable: z.boolean().optional(),

  /** The engine that registered this workflow (if immutable) */
  engineName: z.string().optional(),

  /** Workflow type: 'workflow' (default) or 'migration-workflow' (has assessment + execution phases) */
  type: WorkflowTypeSchema.optional(),
});

export const WorkflowVersionIdentifierSchema = z.object({
  /** UUID of the parent workflow */
  workflowId: z.string(),

  /** Semantic version string (e.g., "1.0.0", "1.1.0", "2.0.0") */
  version: SemVerSchema,
});

/**
 * Workflow version schema - contains all workflow data
 * Versions are immutable
 */
export const WorkflowVersionSchema = WorkflowVersionIdentifierSchema.extend({
  /** Human-readable name for the workflow */
  name: z.string().min(1).max(255),

  /** Optional description of the workflow's purpose */
  description: z.string().optional(),

  /** Optional tags for categorization and filtering */
  tags: z.array(z.string()).optional(),

  /** BPMN XML definition */
  xml: z.string(),

  /** JSON Schema for workflow inputs (for CallActivity) */
  inputSchema: JsonSchemaSchema.optional(),

  /** JSON Schema for workflow outputs (for CallActivity) */
  outputSchema: JsonSchemaSchema.optional(),

  /** When this version was created */
  createdAt: z.date(),

  /** User who created this version */
  createdBy: z.string().optional(),

  /** Flag indicating if this is the latest version */
  isLatest: z.boolean(),

  /** Short title for changes (max 72 chars, like git commit) */
  changeTitle: z.string().max(72).optional(),

  /** Detailed description of changes in this version */
  changeDescription: z.string().optional(),
});

/**
 * Workflow version summary schema (without XML)
 * Used in list responses
 */
export const WorkflowVersionSummarySchema = z.object({
  /** UUID of the parent workflow */
  workflowId: z.string(),

  /** Semantic version string */
  version: SemVerSchema,

  /** Human-readable name */
  name: z.string().min(1).max(255),

  /** Optional description */
  description: z.string().optional(),

  /** Optional tags */
  tags: z.array(z.string()).optional(),

  /** When this version was created */
  createdAt: z.date(),

  /** User who created this version */
  createdBy: z.string().optional(),

  /** Flag indicating if this is the latest version */
  isLatest: z.boolean(),

  /** Short title for changes */
  changeTitle: z.string().max(72).optional(),

  /** Detailed description of changes */
  changeDescription: z.string().optional(),

  /** Workflow type (from parent workflow metadata, included in list responses) */
  type: WorkflowTypeSchema.optional(),
});

/**
 * Workflow with versions schema
 * Returned by getWorkflow
 */
export const WorkflowWithVersionsSchema = z.object({
  /** The workflow */
  workflow: WorkflowSchema,

  /** All versions of the workflow (newest first) */
  versions: z.array(WorkflowVersionSummarySchema),

  /** The latest version details */
  latestVersion: WorkflowVersionSchema,
});

/**
 * Input for creating a new workflow (creates initial version 1.0.0)
 */
export const CreateWorkflowInputSchema = z.object({
  /** Human-readable name for the workflow */
  name: z.string().min(1).max(255),

  /** Optional description of the workflow's purpose */
  description: z.string().optional(),

  /** Optional tags for categorization */
  tags: z.array(z.string()).optional(),

  /** User creating the workflow */
  createdBy: z.string().optional(),

  /** BPMN XML (optional - can be empty workflow) */
  xml: z.string().optional(),

  /** JSON Schema for workflow inputs */
  inputSchema: JsonSchemaSchema.optional(),

  /** JSON Schema for workflow outputs */
  outputSchema: JsonSchemaSchema.optional(),

  /** Execution workflow BPMN XML (creates paired :execution workflow) */
  executionXml: z.string().optional(),

  /** JSON Schema for execution workflow inputs */
  executionInputSchema: JsonSchemaSchema.optional(),

  /** JSON Schema for execution workflow outputs */
  executionOutputSchema: JsonSchemaSchema.optional(),
});

/**
 * Input for updating a workflow (creates a new version)
 * All fields are optional - only provided fields will be updated from the previous version
 * Note: workflowId is passed separately to the store method
 */
export const UpdateWorkflowInputSchema = z.object({
  /** Version increment type */
  changeType: ChangeTypeSchema,

  /** Updated name (optional - inherits from previous version if not provided) */
  name: z.string().min(1).max(255).optional(),

  /** Updated description */
  description: z.string().optional(),

  /** Updated tags */
  tags: z.array(z.string()).optional(),

  /** Updated BPMN XML */
  xml: z.string().optional(),

  /** Updated input schema */
  inputSchema: JsonSchemaSchema.optional(),

  /** Updated output schema */
  outputSchema: JsonSchemaSchema.optional(),

  /** User creating this version */
  createdBy: z.string().optional(),

  /** Short title for changes (max 72 chars) */
  changeTitle: z.string().max(72).optional(),

  /** Detailed description of changes */
  changeDescription: z.string().optional(),
});

/**
 * Filter options for listing workflows
 */
export const ListWorkflowsFilterSchema = z.object({
  /** Filter by name (partial match) */
  name: z.string().optional(),

  /** Filter by tags (any match) */
  tags: z.array(z.string()).optional(),

  /** Filter by engine name (exact match, for engine-registered workflows) */
  engineName: z.string().optional(),

  /** Maximum number of results */
  limit: z.number().int().positive().max(100).optional(),

  /** Offset for pagination */
  offset: z.number().int().nonnegative().optional(),
});

export const WorkflowVersionOutputSchema = WorkflowVersionSchema;
export const WorkflowVersionSummaryOutputSchema = WorkflowVersionSummarySchema;
export const WorkflowWithVersionsOutputSchema = WorkflowWithVersionsSchema;

export const WorkflowListOutputSchema = z.object({
  workflows: z.array(WorkflowVersionSummarySchema),
  total: z.number().int().nonnegative(),
});

export const WorkflowVersionListOutputSchema = z.object({
  versions: z.array(WorkflowVersionSummarySchema),
  total: z.number().int().nonnegative(),
});

export const DeleteWorkflowOutputSchema = z.object({
  workflowId: z.string(),
});

export const DeleteWorkflowVersionOutputSchema = z.object({
  workflowId: z.string(),
  version: SemVerSchema,
});

export type WorkflowType = z.infer<typeof WorkflowTypeSchema>;
export type Workflow = z.infer<typeof WorkflowSchema>;
export type WorkflowVersionIdentifier = z.infer<
  typeof WorkflowVersionIdentifierSchema
>;
export type WorkflowVersion = z.infer<typeof WorkflowVersionSchema>;
export type WorkflowVersionSummary = z.infer<
  typeof WorkflowVersionSummarySchema
>;
export type WorkflowWithVersions = z.infer<typeof WorkflowWithVersionsSchema>;
export type CreateWorkflowInput = z.infer<typeof CreateWorkflowInputSchema>;
export type UpdateWorkflowInput = z.infer<typeof UpdateWorkflowInputSchema>;
export type ListWorkflowsFilter = z.infer<typeof ListWorkflowsFilterSchema>;
export type ChangeType = z.infer<typeof ChangeTypeSchema>;
