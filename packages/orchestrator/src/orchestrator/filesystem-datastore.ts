/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { promises as fs } from 'fs';
import path from 'path';
import { atomicWriteFile, matDataPath } from ':mat/common';
import type { IDataStore, IInstanceData, IItemData } from 'bpmn-server';

/**
 * Query object for finding instances or items.
 * Supports dot notation for nested properties (e.g., 'data.workflowId').
 */
interface Query {
  id?: string;
  name?: string;
  status?: string;
  [key: string]: unknown;
}

/**
 * Pagination options for find operations.
 */
interface PaginationOptions {
  limit?: number;
  skip?: number;
}

/**
 * Serialized item data as stored in JSON files.
 * Date fields are stored as ISO strings.
 */
interface SerializedItemData extends Omit<IItemData, 'startedAt' | 'endedAt'> {
  startedAt?: string;
  endedAt?: string;
}

/**
 * Instance data with items array for internal use.
 * We use a separate interface rather than extending IInstanceData
 * because the bpmn-server types are loosely defined.
 */
interface InstanceWithItems {
  id: string;
  name: string;
  status: string;
  startedAt?: Date | string;
  endedAt?: Date | string;
  saved?: Date | string;
  data?: Record<string, unknown>;
  items?: SerializedItemData[];
  source?: string;
  logs?: string[];
  tokens?: unknown[];
  loops?: unknown[];
  parentItemId?: string;
  version?: string;
}

/**
 * Filesystem-based DataStore for workflow execution state.
 *
 * Directory structure:
 *   {basePath}/instances/{instanceId}.json
 *
 * Note: this does not yet store snapshots of state for restoring execution
 * from an arbitrary point.
 */
export class FilesystemDataStore implements IDataStore {
  // Required by IDataStore interface (stubs for filesystem impl)
  dbConfiguration = {};
  db = null;
  logger = console;
  locker = {
    lock: async (_id: string): Promise<void> => {},
    release: async (_id: string): Promise<void> => {},
  };

  private basePath: string;

  constructor(basePath = matDataPath('data')) {
    this.basePath = basePath;
    this.ensureDirectories();
  }

  private async ensureDirectories(): Promise<void> {
    await fs.mkdir(path.join(this.basePath, 'instances'), { recursive: true });
  }

  /**
   * Save complete execution state.
   * Called by Execution.save() after each workflow step.
   *
   * Uses atomic write (write to temp file + rename) to prevent concurrent
   * readers from seeing a truncated/empty file. fs.writeFile truncates the
   * target file to 0 bytes before writing, so a concurrent fs.readFile can
   * read 0 bytes during that window. fs.rename is atomic on the same
   * filesystem, so readers always see either the old or new complete content.
   *
   * The state object contains:
   * - id, name, status, data (workflow variables)
   * - tokens (execution pointers)
   * - items (all tasks/events with their status, input, output)
   * - loops (loop state)
   * - source (BPMN XML)
   *
   * The engine's execution logs are not persisted. Nothing reads them, and the
   * engine appends a copy of the whole instance data to them on every save, so
   * a long-running wave grew to 15 MB of logs and under 1 MB of state.
   */
  async saveInstance(
    state: IInstanceData,
    _options?: PaginationOptions,
  ): Promise<void> {
    const dir = path.join(this.basePath, 'instances');
    // The constructor kicks off `ensureDirectories` without awaiting, so the
    // first saveInstance call can race it. Make the dir synchronously here.
    await fs.mkdir(dir, { recursive: true });
    const filePath = path.join(dir, `${state.id}.json`);
    const stateWithoutLogs = { ...state, logs: [] };
    await atomicWriteFile(filePath, JSON.stringify(stateWithoutLogs, null, 2));
  }

  // Alias for compatibility with IDataStore interface
  async save(
    instance: IInstanceData,
    options?: PaginationOptions,
  ): Promise<void> {
    return this.saveInstance(instance, options);
  }

  /**
   * Load execution state for resuming.
   * Called by Engine.restore() when signaling/invoking a waiting item.
   *
   * Returns { instance, items } where items is extracted from instance.items
   */
  async loadInstance(
    instanceId: string,
    _options?: PaginationOptions,
  ): Promise<{ instance: IInstanceData; items: IItemData[] }> {
    const filePath = path.join(
      this.basePath,
      'instances',
      `${instanceId}.json`,
    );
    const content = await fs.readFile(filePath, 'utf-8');
    const instance = JSON.parse(content) as InstanceWithItems;

    // Restore Date objects on instance
    if (instance.startedAt) {
      instance.startedAt = new Date(instance.startedAt as string);
    }
    if (instance.endedAt) {
      instance.endedAt = new Date(instance.endedAt as string);
    }
    if (instance.saved) {
      instance.saved = new Date(instance.saved as string);
    }

    // Extract and transform items
    const serializedItems = instance.items ?? [];
    const items: IItemData[] = serializedItems.map((item) => ({
      ...item,
      instanceId: instance.id,
      startedAt: item.startedAt ? new Date(item.startedAt) : undefined,
      endedAt: item.endedAt ? new Date(item.endedAt) : undefined,
    }));

    // Cast to IInstanceData - the types are compatible at runtime
    return { instance: instance as unknown as IInstanceData, items };
  }

  /**
   * Find a single instance.
   * Called by Engine.get() with query like { id: instanceId }
   */
  async findInstance(
    query: Query | string,
    options?: PaginationOptions,
  ): Promise<IInstanceData> {
    // Handle string query (just instanceId)
    if (typeof query === 'string') {
      const result = await this.loadInstance(query);
      return result.instance;
    }

    // Handle { id: instanceId } query
    if (query.id) {
      const result = await this.loadInstance(query.id);
      return result.instance;
    }

    // Handle other queries by searching
    const instances = await this.findInstances(query, options);
    if (instances.length === 0) {
      throw new Error(`No instance found for query: ${JSON.stringify(query)}`);
    }
    return instances[0];
  }

  /**
   * Find multiple instances matching query.
   * Supports dot notation for nested properties (e.g., 'data.workflowId')
   */
  async findInstances(
    query: Query,
    options?: PaginationOptions,
  ): Promise<IInstanceData[]> {
    const instancesDir = path.join(this.basePath, 'instances');

    let files: string[];
    try {
      files = await fs.readdir(instancesDir);
    } catch {
      return [];
    }

    const instances: IInstanceData[] = [];
    for (const file of files) {
      if (!file.endsWith('.json')) continue;

      const content = await fs.readFile(path.join(instancesDir, file), 'utf-8');
      const instance = JSON.parse(content) as IInstanceData;

      if (this.matchesQuery(instance, query)) {
        instances.push(instance);
      }
    }

    // Apply pagination if specified
    const { limit, skip = 0 } = options ?? {};
    let result = instances.slice(skip);
    if (limit) result = result.slice(0, limit);

    return result;
  }

  /**
   * Find a single item.
   */
  async findItem(query: Query): Promise<IItemData> {
    const items = await this.findItems(query);
    if (items.length === 0) {
      throw new Error(`No item found for query: ${JSON.stringify(query)}`);
    }
    return items[0];
  }

  /**
   * Find items matching query.
   *
   * bpmn-server queries items with patterns like:
   * - { id: instanceId, 'items.id': itemId } - Find item by ID in instance
   * - { id: instanceId, 'items.elementId': elementId } - Find by element
   * - { 'items.status': 'wait' } - Find waiting items
   */
  async findItems(query: Query): Promise<IItemData[]> {
    // If query has instance id, search within that instance
    if (query.id) {
      const { instance, items } = await this.loadInstance(query.id);

      return items
        .filter((item) => this.matchesItemQuery(item, query))
        .map((item) => ({
          ...item,
          instanceId: instance.id,
        }));
    }

    // Otherwise search all instances
    const instances = await this.findInstances({});
    const allItems: IItemData[] = [];

    for (const instance of instances) {
      const instanceWithItems = instance as InstanceWithItems;
      const serializedItems = instanceWithItems.items ?? [];

      for (const item of serializedItems) {
        if (this.matchesItemQuery(item, query)) {
          allItems.push({
            ...item,
            instanceId: instance.id,
            startedAt: item.startedAt ? new Date(item.startedAt) : undefined,
            endedAt: item.endedAt ? new Date(item.endedAt) : undefined,
          });
        }
      }
    }

    return allItems;
  }

  /**
   * Delete instances matching query.
   */
  async deleteInstances(query?: Query): Promise<void> {
    if (!query || Object.keys(query).length === 0) {
      // Delete all
      const instancesDir = path.join(this.basePath, 'instances');
      const files = await fs.readdir(instancesDir);
      for (const file of files) {
        await fs.unlink(path.join(instancesDir, file));
      }
    } else {
      // Delete matching
      const instances = await this.findInstances(query);
      for (const instance of instances) {
        const filePath = path.join(
          this.basePath,
          'instances',
          `${instance.id}.json`,
        );
        await fs.unlink(filePath).catch(() => {});
      }
    }
  }

  /**
   * Match instance against query with dot notation support.
   */
  private matchesQuery(data: IInstanceData, query: Query): boolean {
    if (Object.keys(query).length === 0) return true;

    // Use unknown first to avoid type overlap errors
    const dataRecord = data as unknown as Record<string, unknown>;

    for (const [key, value] of Object.entries(query)) {
      // Skip items.* queries - those are for findItems
      if (key.startsWith('items.')) continue;

      if (key.includes('.')) {
        // Handle nested queries like 'data.workflowId'
        const keys = key.split('.');
        let current: unknown = dataRecord;
        for (const k of keys) {
          if (current && typeof current === 'object') {
            current = (current as Record<string, unknown>)[k];
          } else {
            current = undefined;
            break;
          }
        }
        if (current !== value) return false;
      } else {
        if (dataRecord[key] !== value) return false;
      }
    }
    return true;
  }

  /**
   * Match item against query with items.* prefix handling.
   */
  private matchesItemQuery(
    item: IItemData | SerializedItemData,
    query: Query,
  ): boolean {
    // Use unknown first to avoid type overlap errors
    const itemRecord = item as unknown as Record<string, unknown>;

    for (const [key, value] of Object.entries(query)) {
      // Skip instance-level queries
      if (key === 'id') continue;

      // Handle items.* prefix
      const itemKey = key.startsWith('items.') ? key.slice(6) : key;
      if (itemRecord[itemKey] !== value) return false;
    }
    return true;
  }

  async install(): Promise<void> {}
  async archive(_query: Query): Promise<void> {}
  async find(_params: Query): Promise<{ data: IInstanceData[] }> {
    return { data: [] };
  }
}
