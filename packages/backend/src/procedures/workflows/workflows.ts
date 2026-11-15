/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { publicProcedure } from '../../init.js';
import { z } from 'zod';
import {
  FilesystemWorkflowStore,
  CreateWorkflowInputSchema,
  UpdateWorkflowInputSchema,
  ListWorkflowsFilterSchema,
  WorkflowVersionSchema,
  WorkflowSchema,
  WorkflowVersionSummarySchema,
  SemVerSchema,
  type CreateWorkflowInput,
  type UpdateWorkflowInput,
} from ':mat/orchestrator';
import { TRPCError } from '@trpc/server';

// Create a singleton workflow store instance
const workflowStore = new FilesystemWorkflowStore();

const WorkflowListOutputSchema = z.object({
  workflows: z.array(WorkflowVersionSummarySchema),
  total: z.number().int().nonnegative(),
});

const WorkflowVersionListOutputSchema = z.object({
  versions: z.array(WorkflowVersionSummarySchema),
  total: z.number().int().nonnegative(),
});

const DeleteWorkflowOutputSchema = z.object({
  workflowId: z.string(),
});

const DeleteWorkflowVersionOutputSchema = z.object({
  workflowId: z.string(),
  version: SemVerSchema,
});

// Output schema for getWorkflow - includes workflow metadata, version list, and requested version details
export const GetWorkflowOutputSchema = z.object({
  /** The workflow metadata */
  workflow: WorkflowSchema,
  /** All versions of the workflow (newest first) */
  versions: z.array(WorkflowVersionSummarySchema),
  /** The requested version with full details (including XML) */
  version: WorkflowVersionSchema,
});

const UpdateWorkflowProcedureInputSchema = UpdateWorkflowInputSchema.extend({
  workflowId: z.string(),
});

/**
 * Create a new workflow with initial version 1.0.0
 * If execution fields are provided, also creates a paired :execution workflow.
 */
export const createWorkflow = publicProcedure
  .input(CreateWorkflowInputSchema)
  .output(WorkflowVersionSchema)
  .mutation(async ({ input, ctx }) => {
    // Ownership is the server's to record, never the client's to claim (defect
    // D5): `input.createdBy` was trusted whenever no user was authenticated,
    // which in a deployment made workflow ownership spoofable. In local mode
    // there is no authenticated user and no owner to record.
    const createdBy = ctx.authenticatedUser?.username;
    const createInput: CreateWorkflowInput = {
      name: input.name,
      description: input.description,
      tags: input.tags,
      xml: input.xml,
      inputSchema: input.inputSchema,
      outputSchema: input.outputSchema,
      createdBy,
    };
    const version = await workflowStore.createWorkflow(createInput);

    // Create paired execution workflow if execution fields provided
    if (input.executionXml) {
      await workflowStore.createWorkflowWithId({
        workflowId: `${version.workflowId}:execution`,
        name: `${input.name} (Execution)`,
        xml: input.executionXml,
        inputSchema: input.executionInputSchema,
        outputSchema: input.executionOutputSchema,
        createdBy,
        internal: true,
      });
    }

    return version;
  });

/**
 * Update a workflow (creates a new version)
 * If the workflow doesn't exist and is an internal :execution workflow,
 * it will be auto-created instead.
 */
export const updateWorkflow = publicProcedure
  .input(UpdateWorkflowProcedureInputSchema)
  .output(WorkflowVersionSchema)
  .mutation(async ({ input, ctx }) => {
    // Server-recorded, never client-claimed (defect D5), as in createWorkflow.
    const createdBy = ctx.authenticatedUser?.username;

    // Verify workflow exists
    const workflow = await workflowStore.getWorkflow(input.workflowId);

    // Auto-create if this is an :execution workflow that doesn't exist yet
    if (!workflow && input.workflowId.endsWith(':execution')) {
      const version = await workflowStore.createWorkflowWithId({
        workflowId: input.workflowId,
        name: input.name || `Execution Workflow`,
        xml: input.xml || '',
        inputSchema: input.inputSchema,
        outputSchema: input.outputSchema,
        createdBy,
        internal: true,
      });
      return version;
    }

    if (!workflow) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Workflow ${input.workflowId} not found`,
      });
    }

    // Prevent editing immutable workflows (registered by engines)
    if (workflow.workflow.immutable) {
      throw new TRPCError({
        code: 'FORBIDDEN',
        message: `Workflow ${input.workflowId} is immutable (registered by engine ${workflow.workflow.engineName}). Clone it to create an editable copy.`,
      });
    }

    const updateInput: UpdateWorkflowInput = {
      changeType: input.changeType,
      name: input.name,
      description: input.description,
      tags: input.tags,
      xml: input.xml,
      inputSchema: input.inputSchema,
      outputSchema: input.outputSchema,
      changeTitle: input.changeTitle,
      changeDescription: input.changeDescription,
      createdBy,
    };
    const version = await workflowStore.updateWorkflow(
      input.workflowId,
      updateInput,
    );
    return version;
  });

/**
 * Get a workflow with all versions and specified version details
 * If version is not specified or is "latest", returns the latest version
 */
export const getWorkflow = publicProcedure
  .meta({
    mcp: {
      enabled: true,
      name: 'workflows_get',
      description:
        'Get a workflow by ID with all version summaries and the full details of a specific version. If version is not specified or is "latest", returns the latest version.',
    },
  })
  .input(
    z.object({
      workflowId: z.string(),
      version: z.string().optional(), // If not provided or "latest", returns latest version
    }),
  )
  .output(GetWorkflowOutputSchema)
  .query(async ({ input }) => {
    // Get workflow with all versions
    const workflowData = await workflowStore.getWorkflow(input.workflowId);
    if (!workflowData) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Workflow ${input.workflowId} not found`,
      });
    }

    // Determine which version to return
    let versionData = workflowData.latestVersion;

    if (input.version && input.version !== 'latest') {
      // Get specific version
      const specificVersion = await workflowStore.getWorkflowVersion(
        input.workflowId,
        input.version,
      );
      if (!specificVersion) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: `Version ${input.version} not found for workflow ${input.workflowId}`,
        });
      }
      versionData = specificVersion;
    }

    return {
      workflow: workflowData.workflow,
      versions: workflowData.versions,
      version: versionData,
    };
  });

/**
 * List all workflows (returns latest version summary for each)
 */
export const listWorkflows = publicProcedure
  .meta({
    mcp: {
      enabled: true,
      name: 'workflows_list',
      description:
        'List all workflows. Returns the latest version summary for each workflow. Optionally filter by tags or search terms.',
    },
  })
  .input(ListWorkflowsFilterSchema.optional())
  .output(WorkflowListOutputSchema)
  .query(async ({ input }) => {
    const workflows = await workflowStore.listWorkflows(input);
    return {
      workflows,
      total: workflows.length,
    };
  });

/**
 * List all versions of a workflow (newest to oldest)
 */
export const listWorkflowVersions = publicProcedure
  .meta({
    mcp: {
      enabled: true,
      name: 'workflows_list_versions',
      description:
        'List all versions of a specific workflow, ordered newest to oldest.',
    },
  })
  .input(z.object({ workflowId: z.string() }))
  .output(WorkflowVersionListOutputSchema)
  .query(async ({ input }) => {
    // Verify workflow exists
    const workflow = await workflowStore.getWorkflow(input.workflowId);
    if (!workflow) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Workflow ${input.workflowId} not found`,
      });
    }

    const versions = await workflowStore.listWorkflowVersions(input.workflowId);
    return {
      versions,
      total: versions.length,
    };
  });

/**
 * Delete a workflow and all its versions
 */
export const deleteWorkflow = publicProcedure
  .input(z.object({ workflowId: z.string() }))
  .output(DeleteWorkflowOutputSchema)
  .mutation(async ({ input }) => {
    const workflow = await workflowStore.getWorkflow(input.workflowId);
    if (!workflow) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Workflow ${input.workflowId} not found`,
      });
    }

    if (workflow.workflow.immutable) {
      throw new TRPCError({
        code: 'FORBIDDEN',
        message: `Workflow ${input.workflowId} is immutable (registered by engine ${workflow.workflow.engineName}). It cannot be deleted.`,
      });
    }

    await workflowStore.deleteWorkflow(input.workflowId);
    return { workflowId: input.workflowId };
  });

/**
 * Delete a specific workflow version
 */
export const deleteWorkflowVersion = publicProcedure
  .input(
    z.object({
      workflowId: z.string(),
      version: SemVerSchema,
    }),
  )
  .output(DeleteWorkflowVersionOutputSchema)
  .mutation(async ({ input }) => {
    const workflow = await workflowStore.getWorkflow(input.workflowId);
    if (!workflow) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Workflow ${input.workflowId} not found`,
      });
    }

    if (workflow.workflow.immutable) {
      throw new TRPCError({
        code: 'FORBIDDEN',
        message: `Workflow ${input.workflowId} is immutable (registered by engine ${workflow.workflow.engineName}). It cannot be modified.`,
      });
    }

    const version = workflow.versions.find((v) => v.version === input.version);
    if (!version) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Version ${input.version} not found for workflow ${input.workflowId}`,
      });
    }

    try {
      await workflowStore.deleteWorkflowVersion(
        input.workflowId,
        input.version,
      );
      return {
        workflowId: input.workflowId,
        version: input.version,
      };
    } catch (error) {
      if (error instanceof Error && error.message.includes('only version')) {
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: error.message,
        });
      }
      throw error;
    }
  });

/**
 * Clone a workflow version into a new mutable workflow.
 * Works for both immutable (engine-registered) and mutable workflows.
 * For migration-workflow types (those with a paired :execution workflow),
 * both the assessment and execution workflows are cloned together.
 */
export const cloneWorkflowVersion = publicProcedure
  .input(
    z.object({
      workflowId: z.string(),
      version: SemVerSchema,
      name: z.string().min(1).max(255).optional(),
    }),
  )
  .output(WorkflowVersionSchema)
  .mutation(async ({ input, ctx }) => {
    const sourceVersion = await workflowStore.getWorkflowVersion(
      input.workflowId,
      input.version,
    );
    if (!sourceVersion) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Version ${input.version} not found for workflow ${input.workflowId}`,
      });
    }

    const cloneName = input.name || `${sourceVersion.name} (clone)`;
    const createdBy =
      ctx.authenticatedUser?.username ?? `cloned from ${input.workflowId}`;

    // Create a new mutable workflow from the source version
    const clonedVersion = await workflowStore.createWorkflow({
      name: cloneName,
      description: sourceVersion.description,
      tags: sourceVersion.tags,
      xml: sourceVersion.xml,
      inputSchema: sourceVersion.inputSchema,
      outputSchema: sourceVersion.outputSchema,
      createdBy,
    });

    // Check if this is a migration-workflow (has a paired :execution workflow)
    const executionWorkflowId = `${input.workflowId}:execution`;
    const executionWorkflow =
      await workflowStore.getWorkflow(executionWorkflowId);

    if (executionWorkflow) {
      // Use the same version if available, otherwise use the latest
      const execVersionToClone =
        (await workflowStore.getWorkflowVersion(
          executionWorkflowId,
          input.version,
        )) ?? executionWorkflow.latestVersion;
      const executionVersion = execVersionToClone;
      // Clone the execution workflow with the matching :execution ID pattern (mutable)
      const clonedExecutionId = `${clonedVersion.workflowId}:execution`;
      await workflowStore.createWorkflowWithId({
        workflowId: clonedExecutionId,
        name: `${cloneName} (Execution)`,
        description: executionVersion.description,
        xml: executionVersion.xml,
        inputSchema: executionVersion.inputSchema,
        outputSchema: executionVersion.outputSchema,
        createdBy,
        internal: true,
      });
    }

    return clonedVersion;
  });

/**
 * Export a workflow version as a JSON bundle containing BPMN XML and metadata.
 * Returns the data needed to register this workflow on another engine.
 */
export const exportWorkflowVersion = publicProcedure
  .meta({
    mcp: {
      enabled: true,
      name: 'workflows_export',
      description:
        'Export a workflow version as a JSON bundle containing BPMN XML and metadata. Returns the data needed to register this workflow on another engine.',
    },
  })
  .input(
    z.object({
      workflowId: z.string(),
      version: SemVerSchema,
    }),
  )
  .output(
    z.object({
      workflow: z.object({
        id: z.string(),
        name: z.string(),
        description: z.string().optional(),
        version: z.string(),
        inputSchema: z.record(z.string(), z.any()).optional(),
        outputSchema: z.record(z.string(), z.any()).optional(),
        bpmnXml: z.string(),
      }),
    }),
  )
  .query(async ({ input }) => {
    const versionData = await workflowStore.getWorkflowVersion(
      input.workflowId,
      input.version,
    );
    if (!versionData) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Version ${input.version} not found for workflow ${input.workflowId}`,
      });
    }

    return {
      workflow: {
        id: input.workflowId,
        name: versionData.name,
        description: versionData.description,
        version: versionData.version,
        inputSchema: versionData.inputSchema,
        outputSchema: versionData.outputSchema,
        bpmnXml: versionData.xml,
      },
    };
  });
