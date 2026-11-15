/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { promises as fs } from 'fs';
import { join } from 'path';
import { atomicWriteFile, matDataPath } from ':mat/common';
import {
  fetchAndDereferenceOpenApiSpec,
  extractTaskSchemas,
  CircularReferenceError,
  type DereferencedOpenApiSpec,
} from '../utils/openapi.js';

/**
 * Task definition as returned by the /.mat/tasks endpoint
 * Per MAT Migration Engine Specification section 4.2.2
 */
export interface EngineTaskDefinition {
  name: string;
  type: 'sync' | 'async' | 'user';
  path: string;
  description: string;
  protocol?: 'rest-json' | 'trpc';
  outputSchema?: Record<string, unknown>;
  piletExtensionSlot?: string;
}

/** Workflow definition as returned by the /.mat/workflows endpoint. */
/** Sub-workflow definition for migration-workflow assessment or execution phase. */
export interface EngineWorkflowPhaseDefinition {
  bpmnXml: string;
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
}

/**
 * Workflow definition from an engine's /.mat/workflows response.
 * Two types:
 * - "workflow" (default): Single BPMN workflow with bpmnXml at top level
 * - "migration-workflow": Assessment + Execution pair with sub-workflow definitions
 */
export interface EngineWorkflowDefinition {
  id: string;
  name: string;
  description?: string;
  version: string;
  /** Workflow type. Defaults to "workflow" if omitted. */
  type?: 'workflow' | 'migration-workflow';
  // Standard workflow fields (type: "workflow")
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  bpmnXml?: string;
  // Migration workflow fields (type: "migration-workflow")
  assessment?: EngineWorkflowPhaseDefinition;
  execution?: EngineWorkflowPhaseDefinition;
}

/**
 * Engine metadata as returned by the /.mat/metadata endpoint
 */
/**
 * Mirrors the registry's `DimensionSchema`, defined inline because the
 * orchestrator must not depend on the backend; the backend re-validates it.
 */
export interface EngineDimension {
  /** `$.`-dotted JSON path into an inventory item (e.g. `$.performance.cpu.p99`). */
  key: string;
  /** Whether the value is aggregatable; defaults to 'string' when omitted. */
  type?: 'number' | 'string';
  /** Display hint for axis formatting (e.g. `GB`, `%`); only meaningful for numbers. */
  unit?: string;
}

export interface EngineMetadata {
  name: string;
  version: string;
  description?: string;
  documentation?: string;
  /** Optional Piral extension slot for the migration-level view */
  migrationPiletExtensionSlot?: string;
  /** Reportable dimensions the engine declares for the resource registry. */
  dimensions?: EngineDimension[];
  /**
   * A default dashboard the engine ships for its resources. A JSON object here
   * (the orchestrator must not depend on the backend); the backend validates it
   * against its Dashboard schema when consumed.
   */
  defaultDashboard?: Record<string, unknown>;
  /**
   * A dashboard the engine ships for a single migration's resources, rendered
   * re-scoped to that migration. Same opaque-JSON treatment as
   * `defaultDashboard`.
   */
  migrationDashboard?: Record<string, unknown>;
}

/**
 * Stored task definition with engine information
 */
export interface StoredTaskDefinition {
  /** Fully qualified task name: <engine-name>:<task-name> */
  name: string;
  /** Engine name that provides this task */
  engineName: string;
  /** Original task name from the engine */
  taskName: string;
  /** Task type */
  type: 'sync' | 'async' | 'user';
  /** API endpoint path */
  path: string;
  /** Human-readable description */
  description: string;
  /** Protocol used (rest-json or trpc) */
  protocol: 'rest-json' | 'trpc';
  /** Input schema (JSON Schema) - extracted from OpenAPI request body */
  inputSchema?: Record<string, unknown>;
  /** Output schema (JSON Schema) - extracted from OpenAPI response body */
  outputSchema?: Record<string, unknown>;
  /** Piral extension slot name for this task's UI rendering */
  extensionSlot?: string;
  /** Engine-level Piral extension slot for the migration-level view (from /.mat/metadata) */
  migrationExtensionSlot?: string;
  /** Engine URL for API calls */
  engineUrl: string;
  /** Timestamp when task was discovered */
  discoveredAt: string;
}

/**
 * TaskManager
 *
 * Responsible for discovering, storing, and retrieving tasks from migration engines.
 * Tasks are stored in the filesystem under $MAT_DATA_DIR/tasks/<engine-name>/<task>.json
 */
export class TaskManager {
  private readonly basePath: string;

  constructor(basePath = matDataPath('tasks')) {
    this.basePath = basePath;
  }

  /**
   * Discover tasks from an engine by calling its .mat endpoints.
   * This will:
   * 1. Call /.mat/metadata to get the engine name
   * 2. Call /.mat/tasks to get the list of tasks
   * 3. Call /.mat/openapi.json to get input/output schemas (dereferenced)
   * 4. Delete any existing tasks for this engine
   * 5. Store the discovered tasks
   *
   * @param engineUrl - The base URL of the engine (e.g., http://localhost:3000)
   * @returns The engine name, description, and list of discovered tasks
   * @throws CircularReferenceError if the OpenAPI spec contains circular references
   */
  async discover(engineUrl: string): Promise<{
    engineName: string;
    engineVersion?: string;
    engineDescription?: string;
    migrationPiletExtensionSlot?: string;
    dimensions?: EngineDimension[];
    defaultDashboard?: Record<string, unknown>;
    migrationDashboard?: Record<string, unknown>;
    tasks: StoredTaskDefinition[];
  }> {
    // 1. Get engine metadata
    const metadata = await this.fetchEngineMetadata(engineUrl);
    const engineName = metadata.name;
    // The version the engine reports about itself. Authoritative over the image
    // tag it was registered under: a moving tag like `latest` says nothing about
    // which build is actually running.
    const engineVersion = metadata.version;
    const engineDescription = metadata.description;
    const migrationPiletExtensionSlot = metadata.migrationPiletExtensionSlot;
    const dimensions = metadata.dimensions;
    const defaultDashboard = metadata.defaultDashboard;
    const migrationDashboard = metadata.migrationDashboard;

    // 2. Get tasks from the engine
    const engineTasks = await this.fetchEngineTasks(engineUrl);

    // 3. Get OpenAPI spec (dereferenced) for input/output schemas
    const openApiSpec = await this.fetchAndDereferenceOpenApi(engineUrl);

    // 4. Delete existing tasks for this engine
    await this.deleteEngineTasksDir(engineName);

    // 5. Store discovered tasks
    const storedTasks: StoredTaskDefinition[] = [];
    for (const task of engineTasks) {
      const protocol = task.protocol || 'rest-json';
      const schemas = openApiSpec
        ? extractTaskSchemas(openApiSpec.spec, task.path, protocol)
        : { inputSchema: undefined, outputSchema: undefined };

      const storedTask: StoredTaskDefinition = {
        name: `${engineName}:${task.name}`,
        engineName,
        taskName: task.name,
        type: task.type,
        path: task.path,
        description: task.description,
        protocol: task.protocol || 'rest-json',
        // Use fully resolved schemas from OpenAPI (no $refs)
        inputSchema: schemas.inputSchema,
        // For sync tasks, output schema comes only from OpenAPI response body
        // For async/user tasks, output schema comes from the tasks API
        outputSchema:
          task.type === 'sync' ? schemas.outputSchema : task.outputSchema,
        extensionSlot: task.piletExtensionSlot,
        // Engine-level migration overview extension slot (same for all tasks of this engine)
        migrationExtensionSlot: migrationPiletExtensionSlot,
        engineUrl,
        discoveredAt: new Date().toISOString(),
      };

      await this.storeTask(storedTask);
      storedTasks.push(storedTask);
    }

    return {
      engineName,
      engineVersion,
      engineDescription,
      migrationPiletExtensionSlot,
      dimensions,
      defaultDashboard,
      migrationDashboard,
      tasks: storedTasks,
    };
  }

  /**
   * List all tasks from all engines.
   * Tasks are ordered by fully qualified name (engine-name:task-name).
   *
   * @param typeFilter - Optional filter by task type
   * @returns Array of stored task definitions
   */
  async listTasks(
    typeFilter?: 'sync' | 'async' | 'user',
  ): Promise<StoredTaskDefinition[]> {
    const tasks: StoredTaskDefinition[] = [];

    try {
      // List all engine directories
      const engineDirs = await fs.readdir(this.basePath);

      for (const engineName of engineDirs) {
        const enginePath = join(this.basePath, engineName);
        const stat = await fs.stat(enginePath);

        if (!stat.isDirectory()) continue;

        // List all task files in this engine directory
        const taskFiles = await fs.readdir(enginePath);

        for (const taskFile of taskFiles) {
          if (!taskFile.endsWith('.json')) continue;

          const taskPath = join(enginePath, taskFile);
          const taskData = await fs.readFile(taskPath, 'utf-8');
          const task = JSON.parse(taskData) as StoredTaskDefinition;

          if (!typeFilter || task.type === typeFilter) {
            tasks.push(task);
          }
        }
      }
    } catch (error) {
      // If the base directory doesn't exist, return empty array
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return [];
      }
      throw error;
    }

    // Sort by fully qualified name
    tasks.sort((a, b) => a.name.localeCompare(b.name));

    return tasks;
  }

  /**
   * Get a specific task by its fully qualified name.
   *
   * @param name - Fully qualified task name (engine-name:task-name)
   * @returns The task definition or null if not found
   */
  async getTask(name: string): Promise<StoredTaskDefinition | null> {
    const [engineName, taskName] = name.split(':');
    if (!engineName || !taskName) {
      return null;
    }

    const taskPath = this.getTaskFilePath(engineName, taskName);

    try {
      const taskData = await fs.readFile(taskPath, 'utf-8');
      return JSON.parse(taskData) as StoredTaskDefinition;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return null;
      }
      throw error;
    }
  }

  /**
   * Delete all tasks for a specific engine.
   *
   * @param engineName - The engine name
   */
  async deleteEngineTasks(engineName: string): Promise<void> {
    await this.deleteEngineTasksDir(engineName);
  }

  /**
   * Fetch engine metadata from /.mat/metadata
   */
  private async fetchEngineMetadata(
    engineUrl: string,
  ): Promise<EngineMetadata> {
    const response = await fetch(`${engineUrl}/.mat/metadata`);
    if (!response.ok) {
      throw new Error(
        `Failed to fetch engine metadata from ${engineUrl}: ${response.status} ${response.statusText}`,
      );
    }
    return response.json() as Promise<EngineMetadata>;
  }

  /**
   * Fetch tasks from /.mat/tasks
   */
  private async fetchEngineTasks(
    engineUrl: string,
  ): Promise<EngineTaskDefinition[]> {
    const response = await fetch(`${engineUrl}/.mat/tasks`);
    if (!response.ok) {
      throw new Error(
        `Failed to fetch engine tasks from ${engineUrl}: ${response.status} ${response.statusText}`,
      );
    }
    const data = (await response.json()) as { tasks: EngineTaskDefinition[] };
    return data.tasks || [];
  }

  /** Fetch workflows from the engine's /.mat/workflows endpoint. Returns empty array if not available. */
  async fetchEngineWorkflows(
    engineUrl: string,
  ): Promise<EngineWorkflowDefinition[]> {
    try {
      const response = await fetch(`${engineUrl}/.mat/workflows`);
      if (!response.ok) {
        console.log(
          `[TaskManager] No workflows endpoint at ${engineUrl} (${response.status})`,
        );
        return [];
      }
      const data = (await response.json()) as {
        workflows: EngineWorkflowDefinition[];
      };
      return data.workflows || [];
    } catch {
      // Workflows endpoint is optional
      return [];
    }
  }

  /**
   * Fetch and dereference OpenAPI spec from /.mat/openapi (.json or .yaml)
   * The fetchAndDereferenceOpenApiSpec function tries JSON first, then falls back to YAML.
   * Returns null if neither spec is available (non-fatal error)
   *
   * @throws CircularReferenceError if circular references are detected
   */
  private async fetchAndDereferenceOpenApi(
    engineUrl: string,
  ): Promise<DereferencedOpenApiSpec | null> {
    const openApiBaseUrl = `${engineUrl}/.mat/openapi`;

    try {
      return await fetchAndDereferenceOpenApiSpec(openApiBaseUrl);
    } catch (error) {
      // Re-throw circular reference errors - these are fatal
      if (error instanceof CircularReferenceError) {
        throw error;
      }

      // Log other errors but don't fail discovery
      console.warn(
        `Error fetching OpenAPI spec from ${openApiBaseUrl}:`,
        error,
      );
      return null;
    }
  }

  /**
   * Get the file path for a task
   */
  private getTaskFilePath(engineName: string, taskName: string): string {
    // Sanitize names to prevent path traversal
    const sanitizedEngineName = engineName.replace(/[^a-zA-Z0-9-_]/g, '');
    const sanitizedTaskName = taskName.replace(/[^a-zA-Z0-9-_]/g, '');
    return join(
      this.basePath,
      sanitizedEngineName,
      `${sanitizedTaskName}.json`,
    );
  }

  /**
   * Get the directory path for an engine's tasks
   */
  private getEngineTasksDir(engineName: string): string {
    const sanitizedEngineName = engineName.replace(/[^a-zA-Z0-9-_]/g, '');
    return join(this.basePath, sanitizedEngineName);
  }

  /**
   * Store a task to the filesystem
   */
  private async storeTask(task: StoredTaskDefinition): Promise<void> {
    const taskPath = this.getTaskFilePath(task.engineName, task.taskName);
    const taskDir = this.getEngineTasksDir(task.engineName);

    // Ensure directory exists
    await fs.mkdir(taskDir, { recursive: true });

    // Write task file
    await atomicWriteFile(taskPath, JSON.stringify(task, null, 2));
  }

  /**
   * Delete the engine tasks directory
   */
  private async deleteEngineTasksDir(engineName: string): Promise<void> {
    const engineDir = this.getEngineTasksDir(engineName);

    try {
      await fs.rm(engineDir, { recursive: true, force: true });
    } catch (error) {
      // Ignore if directory doesn't exist
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
    }
  }
}

// Re-export CircularReferenceError for consumers
export { CircularReferenceError } from '../utils/openapi.js';
