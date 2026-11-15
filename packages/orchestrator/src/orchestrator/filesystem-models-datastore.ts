/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type {
  IModelsDatastore,
  IDefinition,
  IBpmnModelData,
} from 'bpmn-server';
import { FilesystemWorkflowStore } from '../stores/filesystem-workflow-store.js';
import { parseWorkflowName, renderWorkflowName } from '../utils/workflow.js';

/**
 * FilesystemModelsDatastore
 *
 * Adapts FilesystemWorkflowStore to bpmn-server's IModelsDatastore interface.
 */
export class FilesystemModelsDatastore implements IModelsDatastore {
  private workflowStore: FilesystemWorkflowStore;

  constructor(workflowStore: FilesystemWorkflowStore) {
    this.workflowStore = workflowStore;
  }

  /**
   * Get BPMN source XML by name.
   *
   * Called by:
   * - Engine.start() to load workflow definition
   * - Execution.restore() to reload definition when resuming
   *
   * @param name - MUST be "{workflowId}:{version}" format
   * @throws Error if version is not provided or workflow not found
   */
  async getSource(name: string, _owner?: unknown): Promise<string> {
    if (!name) {
      throw new Error(
        'CallActivity has no calledElement configured. Select a workflow in the Workflow Reference tab.',
      );
    }
    const { workflowId, version } = parseWorkflowName(name);

    const workflowVersion = await this.workflowStore.getWorkflowVersion(
      workflowId,
      version,
    );
    if (!workflowVersion) {
      throw new Error(
        `Workflow version '${renderWorkflowName({ workflowId, version })}' not found`,
      );
    }
    return workflowVersion.xml;
  }

  /**
   * The below methods remain unimplemented for now as only bpmn Workflows
   * are stored and persisted by bpmn-server in our orchestrator
   */

  async get(_query: unknown): Promise<object[]> {
    return [];
  }

  async getList(_query: unknown): Promise<string[]> {
    const workflows = await this.workflowStore.listWorkflows({});
    return workflows.map((w) => w.workflowId);
  }

  async getSVG(_name: string, _owner?: unknown): Promise<string> {
    return '';
  }

  async save(
    _name: string,
    _bpmn: string,
    _svg?: string,
    _owner?: unknown,
  ): Promise<boolean> {
    return false;
  }

  async load(_name: string, _owner?: unknown): Promise<IDefinition> {
    throw new Error('Use getSource instead');
  }

  async loadModel(_name: string, _owner?: unknown): Promise<IBpmnModelData> {
    throw new Error('Not implemented');
  }

  async findEvents(_query: unknown, _owner?: unknown): Promise<unknown[]> {
    return [];
  }

  async rebuild(_model?: unknown): Promise<void> {}
  async install(): Promise<void> {}
  async import(_data: unknown): Promise<void> {}
  async saveModel(_model: IBpmnModelData): Promise<boolean> {
    return true;
  }
  async deleteModel(_name: string, _owner?: unknown): Promise<void> {}
  async renameModel(
    _name: string,
    _newName: string,
    _owner?: unknown,
  ): Promise<boolean> {
    return false;
  }
}
