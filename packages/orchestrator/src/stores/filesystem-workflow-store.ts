/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { IWorkflowStore } from '../interfaces/workflow-store.js';
import {
  Workflow,
  WorkflowVersion,
  WorkflowWithVersions,
  WorkflowVersionSummary,
  CreateWorkflowInput,
  UpdateWorkflowInput,
  ListWorkflowsFilter,
  JsonSchema,
} from '../schemas/index.js';
import { incrementSemVer, compareSemVer } from '../utils/semver.js';
import { promises as fs } from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { atomicWriteFile, matDataPath } from ':mat/common';

const DEFAULT_WORKFLOW_STORE_DIR = matDataPath('workflows');
const INITIAL_VERSION = '1.0.0';

/**
 * Metadata stored in workflow.json (workflow-level)
 */
interface WorkflowMetadata {
  id: string;
  createdAt: string;
  latestVersion: string;
  immutable?: boolean;
  engineName?: string;
  /** If true, this workflow is internal (e.g., execution sub-workflow) and hidden from the workflow list. */
  internal?: boolean;
  /** Workflow type: 'workflow' (default) or 'migration-workflow' (has assessment + execution phases) */
  type?: 'workflow' | 'migration-workflow';
}

/**
 * Metadata stored in {version}/metadata.json (version-level)
 */
interface VersionMetadata {
  workflowId: string;
  version: string;
  name: string;
  description?: string;
  tags?: string[];
  inputSchema?: JsonSchema;
  outputSchema?: JsonSchema;
  createdAt: string;
  createdBy?: string;
  isLatest: boolean;
  changeTitle?: string;
  changeDescription?: string;
}

/**
 * Default empty BPMN workflow XML
 */
const DEFAULT_BPMN_XML = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
                  xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI"
                  xmlns:dc="http://www.omg.org/spec/DD/20100524/DC"
                  id="Definitions_1"
                  targetNamespace="http://bpmn.io/schema/bpmn">
  <bpmn:process id="Process_1" isExecutable="true">
    <bpmn:startEvent id="StartEvent_1"/>
  </bpmn:process>
  <bpmndi:BPMNDiagram id="BPMNDiagram_1">
    <bpmndi:BPMNPlane id="BPMNPlane_1" bpmnElement="Process_1">
      <bpmndi:BPMNShape id="_BPMNShape_StartEvent_1" bpmnElement="StartEvent_1">
        <dc:Bounds x="179" y="79" width="36" height="36"/>
      </bpmndi:BPMNShape>
    </bpmndi:BPMNPlane>
  </bpmndi:BPMNDiagram>
</bpmn:definitions>`;

/**
 * Filesystem Workflow Store Implementation
 *
 * Stores BPMN workflow definitions as XML files with JSON metadata.
 *
 * Storage Structure:
 * data/workflows/
 * ├── {workflowId-1}/
 * │   ├── workflow.json          # Workflow metadata (id, createdAt, latestVersion)
 * │   ├── 1.0.0/
 * │   │   ├── metadata.json      # Version metadata (name, description, tags, etc.)
 * │   │   └── workflow.bpmn      # BPMN XML content
 * │   ├── 1.1.0/
 * │   │   ├── metadata.json
 * │   │   └── workflow.bpmn
 * │   └── 2.0.0/
 * │       ├── metadata.json
 * │       └── workflow.bpmn
 * └── {workflowId-2}/
 *     └── ...
 */
export class FilesystemWorkflowStore implements IWorkflowStore {
  private readonly workflowDir: string;

  constructor(workflowDir: string = DEFAULT_WORKFLOW_STORE_DIR) {
    this.workflowDir = workflowDir;
  }

  async createWorkflow(input: CreateWorkflowInput): Promise<WorkflowVersion> {
    const workflowId = randomUUID();
    const now = new Date();

    // Create workflow metadata (only ID and timestamps)
    const workflowMetadata: WorkflowMetadata = {
      id: workflowId,
      createdAt: now.toISOString(),
      latestVersion: INITIAL_VERSION,
    };

    // Create initial version metadata (all workflow data is here)
    const versionMetadata: VersionMetadata = {
      workflowId,
      version: INITIAL_VERSION,
      name: input.name,
      description: input.description,
      tags: input.tags,
      inputSchema: input.inputSchema,
      outputSchema: input.outputSchema,
      createdAt: now.toISOString(),
      createdBy: input.createdBy,
      isLatest: true,
      changeTitle: 'Initial version',
      changeDescription: 'Initial workflow creation',
    };

    // Save workflow and initial version
    await this.saveWorkflowMetadata(workflowId, workflowMetadata);
    await this.saveVersionMetadata(
      workflowId,
      INITIAL_VERSION,
      versionMetadata,
    );
    await this.saveVersionXml(
      workflowId,
      INITIAL_VERSION,
      input.xml ?? DEFAULT_BPMN_XML,
    );

    return this.versionMetadataToWorkflowVersion(
      versionMetadata,
      input.xml ?? DEFAULT_BPMN_XML,
    );
  }

  async getWorkflow(workflowId: string): Promise<WorkflowWithVersions | null> {
    try {
      const workflowMetadata = await this.loadWorkflowMetadata(workflowId);
      const versions = await this.listWorkflowVersions(workflowId);
      const latestVersion = await this.getWorkflowVersion(
        workflowId,
        workflowMetadata.latestVersion,
      );

      if (!latestVersion) {
        return null;
      }

      return {
        workflow: this.metadataToWorkflow(workflowMetadata),
        versions,
        latestVersion,
      };
    } catch (error: unknown) {
      if (this.isNotFoundError(error)) {
        return null;
      }
      throw error;
    }
  }

  async updateWorkflow(
    workflowId: string,
    input: UpdateWorkflowInput,
  ): Promise<WorkflowVersion> {
    const workflowMetadata = await this.loadWorkflowMetadata(workflowId);
    const previousVersion = await this.getWorkflowVersion(
      workflowId,
      workflowMetadata.latestVersion,
    );

    if (!previousVersion) {
      throw new Error(
        `Latest version ${workflowMetadata.latestVersion} not found for workflow ${workflowId}`,
      );
    }

    const now = new Date();
    const newVersion = incrementSemVer(
      workflowMetadata.latestVersion,
      input.changeType,
    );

    // Mark previous latest as not latest
    const previousMetadata = await this.loadVersionMetadata(
      workflowId,
      previousVersion.version,
    );
    previousMetadata.isLatest = false;
    await this.saveVersionMetadata(
      workflowId,
      previousVersion.version,
      previousMetadata,
    );

    // Create new version metadata - inherit from previous version, override with provided values
    const versionMetadata: VersionMetadata = {
      workflowId,
      version: newVersion,
      name: input.name ?? previousVersion.name,
      description: input.description ?? previousVersion.description,
      tags: input.tags ?? previousVersion.tags,
      inputSchema: input.inputSchema ?? previousVersion.inputSchema,
      outputSchema: input.outputSchema ?? previousVersion.outputSchema,
      createdAt: now.toISOString(),
      createdBy: input.createdBy,
      isLatest: true,
      changeTitle: input.changeTitle,
      changeDescription: input.changeDescription,
    };

    // Use provided XML or inherit from previous version
    const xml = input.xml ?? previousVersion.xml;

    // Save new version
    await this.saveVersionMetadata(workflowId, newVersion, versionMetadata);
    await this.saveVersionXml(workflowId, newVersion, xml);

    // Update workflow metadata with new latest version
    workflowMetadata.latestVersion = newVersion;
    await this.saveWorkflowMetadata(workflowId, workflowMetadata);

    return this.versionMetadataToWorkflowVersion(versionMetadata, xml);
  }

  /**
   * Create a workflow with a specific ID (not random UUID).
   * Used for creating paired workflows (e.g., execution sub-workflows for migration-workflow clones).
   * The created workflow is mutable (not engine-owned).
   */
  async createWorkflowWithId(params: {
    workflowId: string;
    name: string;
    description?: string;
    xml: string;
    inputSchema?: JsonSchema;
    outputSchema?: JsonSchema;
    createdBy?: string;
    /** If true, this workflow is internal and hidden from the workflow list. */
    internal?: boolean;
  }): Promise<WorkflowVersion> {
    const now = new Date();

    const workflowMetadata: WorkflowMetadata = {
      id: params.workflowId,
      createdAt: now.toISOString(),
      latestVersion: INITIAL_VERSION,
      internal: params.internal,
    };

    const versionMetadata: VersionMetadata = {
      workflowId: params.workflowId,
      version: INITIAL_VERSION,
      name: params.name,
      description: params.description,
      inputSchema: params.inputSchema,
      outputSchema: params.outputSchema,
      createdAt: now.toISOString(),
      createdBy: params.createdBy,
      isLatest: true,
      changeTitle: 'Initial version',
      changeDescription: 'Initial workflow creation',
    };

    await this.saveWorkflowMetadata(params.workflowId, workflowMetadata);
    await this.saveVersionMetadata(
      params.workflowId,
      INITIAL_VERSION,
      versionMetadata,
    );
    await this.saveVersionXml(params.workflowId, INITIAL_VERSION, params.xml);

    return this.versionMetadataToWorkflowVersion(versionMetadata, params.xml);
  }

  /**
   * Register a workflow from an engine. Creates or updates an immutable workflow.
   * The workflowId is the engine-prefixed ID (e.g., "mat-core:my-workflow").
   */
  async registerEngineWorkflow(params: {
    workflowId: string;
    engineName: string;
    name: string;
    description?: string;
    version: string;
    xml: string;
    inputSchema?: JsonSchema;
    outputSchema?: JsonSchema;
    /** If true, this workflow is internal and hidden from the workflow list. */
    internal?: boolean;
    /** Workflow type: 'workflow' or 'migration-workflow' */
    type?: 'workflow' | 'migration-workflow';
  }): Promise<WorkflowVersion> {
    const now = new Date();

    // Check if workflow already exists
    let workflowMetadata: WorkflowMetadata;
    try {
      workflowMetadata = await this.loadWorkflowMetadata(params.workflowId);
      // Update latest version
      workflowMetadata.latestVersion = params.version;
    } catch {
      // Create new workflow metadata
      workflowMetadata = {
        id: params.workflowId,
        createdAt: now.toISOString(),
        latestVersion: params.version,
        immutable: true,
        engineName: params.engineName,
        internal: params.internal,
        type: params.type,
      };
    }

    await this.saveWorkflowMetadata(params.workflowId, workflowMetadata);

    // Create version metadata
    const versionMetadata: VersionMetadata = {
      workflowId: params.workflowId,
      version: params.version,
      name: params.name,
      description: params.description,
      inputSchema: params.inputSchema,
      outputSchema: params.outputSchema,
      createdAt: now.toISOString(),
      createdBy: `engine:${params.engineName}`,
      isLatest: true,
      changeTitle: `Registered from engine ${params.engineName}`,
    };

    await this.saveVersionMetadata(
      params.workflowId,
      params.version,
      versionMetadata,
    );
    await this.saveVersionXml(params.workflowId, params.version, params.xml);

    return this.versionMetadataToWorkflowVersion(versionMetadata, params.xml);
  }

  async deleteWorkflow(workflowId: string): Promise<void> {
    const workflowPath = this.getWorkflowPath(workflowId);

    try {
      await fs.rm(workflowPath, { recursive: true, force: true });
    } catch (error: unknown) {
      if (!this.isNotFoundError(error)) {
        throw new Error(`Failed to delete workflow ${workflowId}: ${error}`);
      }
    }
  }

  /**
   * Delete all workflows registered by a specific engine.
   * Used when an engine is deleted or reloaded.
   */
  async deleteEngineWorkflows(engineName: string): Promise<number> {
    let deletedCount = 0;

    try {
      await fs.mkdir(this.workflowDir, { recursive: true });
      const entries = await fs.readdir(this.workflowDir, {
        withFileTypes: true,
      });

      for (const entry of entries) {
        if (entry.isDirectory()) {
          try {
            const metadata = await this.loadWorkflowMetadata(entry.name);
            if (metadata.engineName === engineName) {
              await this.deleteWorkflow(entry.name);
              deletedCount++;
            }
          } catch {
            // Skip invalid workflow directories
          }
        }
      }
    } catch (error: unknown) {
      if (!this.isNotFoundError(error)) {
        throw new Error(
          `Failed to delete engine workflows for ${engineName}: ${error}`,
        );
      }
    }

    return deletedCount;
  }

  async listWorkflows(
    filter?: ListWorkflowsFilter,
  ): Promise<WorkflowVersionSummary[]> {
    const summaries: WorkflowVersionSummary[] = [];

    try {
      await fs.mkdir(this.workflowDir, { recursive: true });
      const entries = await fs.readdir(this.workflowDir, {
        withFileTypes: true,
      });

      for (const entry of entries) {
        if (entry.isDirectory()) {
          try {
            const workflowMetadata = await this.loadWorkflowMetadata(
              entry.name,
            );

            // Skip internal workflows (e.g., execution sub-workflows)
            if (workflowMetadata.internal) {
              continue;
            }

            // Filter by engineName if specified
            if (
              filter?.engineName &&
              workflowMetadata.engineName !== filter.engineName
            ) {
              continue;
            }

            const latestVersionMetadata = await this.loadVersionMetadata(
              entry.name,
              workflowMetadata.latestVersion,
            );
            const summary = this.versionMetadataToSummary(
              latestVersionMetadata,
            );
            if (workflowMetadata.type) {
              (summary as any).type = workflowMetadata.type;
            }
            summaries.push(summary);
          } catch {
            // Skip invalid workflow directories
          }
        }
      }
    } catch (error: unknown) {
      if (this.isNotFoundError(error)) {
        return [];
      }
      throw new Error(`Failed to list workflows: ${error}`);
    }

    // Apply filters
    let filtered = summaries;

    if (filter?.name) {
      const searchTerm = filter.name.toLowerCase();
      filtered = filtered.filter((w) =>
        w.name.toLowerCase().includes(searchTerm),
      );
    }

    if (filter?.tags && filter.tags.length > 0) {
      const filterTags = filter.tags;
      filtered = filtered.filter((w) =>
        filterTags.some((tag) => w.tags?.includes(tag)),
      );
    }

    // Sort by creation date (newest first)
    filtered.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

    // Apply pagination
    const offset = filter?.offset ?? 0;
    const limit = filter?.limit ?? filtered.length;

    return filtered.slice(offset, offset + limit);
  }

  async listWorkflowVersions(
    workflowId: string,
  ): Promise<WorkflowVersionSummary[]> {
    const summaries: WorkflowVersionSummary[] = [];
    const workflowPath = this.getWorkflowPath(workflowId);

    try {
      const entries = await fs.readdir(workflowPath, { withFileTypes: true });

      for (const entry of entries) {
        // Skip workflow.json file, only process version directories
        if (entry.isDirectory()) {
          try {
            const versionMetadata = await this.loadVersionMetadata(
              workflowId,
              entry.name,
            );
            summaries.push(this.versionMetadataToSummary(versionMetadata));
          } catch {
            // Skip invalid version directories
          }
        }
      }
    } catch (error: unknown) {
      if (this.isNotFoundError(error)) {
        return [];
      }
      throw new Error(
        `Failed to list versions for workflow ${workflowId}: ${error}`,
      );
    }

    // Sort by version descending (newest first)
    summaries.sort((a, b) => compareSemVer(b.version, a.version));

    return summaries;
  }

  async getWorkflowVersion(
    workflowId: string,
    version: string,
  ): Promise<WorkflowVersion | null> {
    try {
      const metadata = await this.loadVersionMetadata(workflowId, version);
      const xml = await this.loadVersionXml(workflowId, version);
      return this.versionMetadataToWorkflowVersion(metadata, xml);
    } catch (error: unknown) {
      if (this.isNotFoundError(error)) {
        return null;
      }
      throw error;
    }
  }

  async deleteWorkflowVersion(
    workflowId: string,
    version: string,
  ): Promise<void> {
    // Get all versions to check if this is the only one
    const versions = await this.listWorkflowVersions(workflowId);

    if (versions.length <= 1) {
      throw new Error(
        `Cannot delete version ${version}: it is the only version of workflow ${workflowId}. Delete the workflow instead.`,
      );
    }

    const versionToDelete = versions.find((v) => v.version === version);
    if (!versionToDelete) {
      throw new Error(
        `Version ${version} not found for workflow ${workflowId}`,
      );
    }

    // If deleting the latest version, promote the next highest version
    if (versionToDelete.isLatest) {
      const remainingVersions = versions.filter((v) => v.version !== version);
      remainingVersions.sort((a, b) => compareSemVer(b.version, a.version));
      const newLatest = remainingVersions[0];

      // Update new latest version
      const newLatestMetadata = await this.loadVersionMetadata(
        workflowId,
        newLatest.version,
      );
      newLatestMetadata.isLatest = true;
      await this.saveVersionMetadata(
        workflowId,
        newLatest.version,
        newLatestMetadata,
      );

      // Update workflow metadata
      const workflowMetadata = await this.loadWorkflowMetadata(workflowId);
      workflowMetadata.latestVersion = newLatest.version;
      await this.saveWorkflowMetadata(workflowId, workflowMetadata);
    }

    // Delete version directory
    const versionPath = this.getVersionPath(workflowId, version);
    await fs.rm(versionPath, { recursive: true, force: true });
  }

  private getWorkflowPath(workflowId: string): string {
    return path.join(this.workflowDir, workflowId);
  }

  private getVersionPath(workflowId: string, version: string): string {
    return path.join(this.workflowDir, workflowId, version);
  }

  private async saveWorkflowMetadata(
    workflowId: string,
    metadata: WorkflowMetadata,
  ): Promise<void> {
    const workflowPath = this.getWorkflowPath(workflowId);
    const metadataPath = path.join(workflowPath, 'workflow.json');

    await fs.mkdir(workflowPath, { recursive: true });
    await atomicWriteFile(metadataPath, JSON.stringify(metadata, null, 2));
  }

  private async loadWorkflowMetadata(
    workflowId: string,
  ): Promise<WorkflowMetadata> {
    const metadataPath = path.join(
      this.getWorkflowPath(workflowId),
      'workflow.json',
    );
    const data = await fs.readFile(metadataPath, 'utf-8');
    return JSON.parse(data) as WorkflowMetadata;
  }

  private async saveVersionMetadata(
    workflowId: string,
    version: string,
    metadata: VersionMetadata,
  ): Promise<void> {
    const versionPath = this.getVersionPath(workflowId, version);
    const metadataPath = path.join(versionPath, 'metadata.json');

    await fs.mkdir(versionPath, { recursive: true });
    await atomicWriteFile(metadataPath, JSON.stringify(metadata, null, 2));
  }

  private async loadVersionMetadata(
    workflowId: string,
    version: string,
  ): Promise<VersionMetadata> {
    const metadataPath = path.join(
      this.getVersionPath(workflowId, version),
      'metadata.json',
    );
    const data = await fs.readFile(metadataPath, 'utf-8');
    return JSON.parse(data) as VersionMetadata;
  }

  private async saveVersionXml(
    workflowId: string,
    version: string,
    xml: string,
  ): Promise<void> {
    const versionPath = this.getVersionPath(workflowId, version);
    const xmlPath = path.join(versionPath, 'workflow.bpmn');

    await fs.mkdir(versionPath, { recursive: true });
    await atomicWriteFile(xmlPath, xml);
  }

  private async loadVersionXml(
    workflowId: string,
    version: string,
  ): Promise<string> {
    const xmlPath = path.join(
      this.getVersionPath(workflowId, version),
      'workflow.bpmn',
    );
    return fs.readFile(xmlPath, 'utf-8');
  }

  private metadataToWorkflow(metadata: WorkflowMetadata): Workflow {
    return {
      id: metadata.id,
      createdAt: new Date(metadata.createdAt),
      latestVersion: metadata.latestVersion,
      immutable: metadata.immutable,
      engineName: metadata.engineName,
      type: metadata.type,
    };
  }

  private versionMetadataToWorkflowVersion(
    metadata: VersionMetadata,
    xml: string,
  ): WorkflowVersion {
    return {
      workflowId: metadata.workflowId,
      version: metadata.version,
      name: metadata.name,
      description: metadata.description,
      tags: metadata.tags,
      xml,
      inputSchema: metadata.inputSchema,
      outputSchema: metadata.outputSchema,
      createdAt: new Date(metadata.createdAt),
      createdBy: metadata.createdBy,
      isLatest: metadata.isLatest,
      changeTitle: metadata.changeTitle,
      changeDescription: metadata.changeDescription,
    };
  }

  private versionMetadataToSummary(
    metadata: VersionMetadata,
  ): WorkflowVersionSummary {
    return {
      workflowId: metadata.workflowId,
      version: metadata.version,
      name: metadata.name,
      description: metadata.description,
      tags: metadata.tags,
      createdAt: new Date(metadata.createdAt),
      createdBy: metadata.createdBy,
      isLatest: metadata.isLatest,
      changeTitle: metadata.changeTitle,
      changeDescription: metadata.changeDescription,
    };
  }

  private isNotFoundError(error: unknown): boolean {
    return (
      error !== null &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === 'ENOENT'
    );
  }
}
