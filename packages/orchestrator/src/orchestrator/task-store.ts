/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { promises as fs } from 'fs';
import { join } from 'path';
import { randomUUID } from 'crypto';
import { z } from 'zod';
import { atomicWriteFile, matDataPath } from ':mat/common';

/**
 * The task type, matching the engine task definition type.
 * Also determines callback routing:
 * - `sync`: routed via instanceId + itemId (no callback, completes immediately)
 * - `async`: routed via instanceId + messageId (callback delivers message)
 * - `user`: routed via instanceId + itemId (callback invokes item)
 */
export type TaskType = 'sync' | 'async' | 'user';

/**
 * Status of a runtime task instance.
 */
export const TaskStatusSchema = z.enum([
  'started',
  'completed',
  'failed',
  'cancelled',
]);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

/**
 * Metadata stored for each runtime task instance on the filesystem.
 * The `token` field is the UUID that serves as the task's unique identifier.
 */
export interface TaskMetadata {
  /** The UUID token — unique identifier for this task instance */
  token: string;
  /** Human-readable name from the BPMN element (e.g. "Review Migration Plan") */
  name: string;
  /**
   * i18n key for a localised label, from the BPMN element's `mat:labelKey`.
   * Namespace-qualified (`engine-database:executionTask.tasks.ua1DbaQuiesce.header`)
   * so the shell can resolve it without knowing the engine's vocabulary.
   * Absent when the workflow author supplied none — fall back to `name`.
   */
  labelKey?: string;
  /** Task type (sync/async/user). Also determines callback routing strategy. */
  type: TaskType;
  /** Execution instance ID */
  instanceId: string;
  /** Migration UUID (from workflow $input.migrationId). A task cannot exist without one. */
  migrationId: string;
  /** Wave UUID (from workflow $input.waveId). Present during execution phase of migration workflows. */
  waveId?: string;
  /** Human-readable name of the parent migration (from data.$name). */
  migrationName?: string;
  /** Item ID (for sync and user tasks — routed via item invocation) */
  itemId?: string;
  /** Message ID (for async tasks — routed via message delivery) */
  messageId?: string;
  /** Fully qualified task definition ID (engine:task) */
  taskDefinitionName: string;
  /** Engine name that provides this task */
  engineName: string;
  /** Pilet extension slot name (if any) */
  extensionSlot?: string;
  /** Current status */
  status: TaskStatus;
  /** ISO timestamp when the task was started */
  startedAt: string;
  /** ISO timestamp when the task finished (completed or failed) */
  finishedAt?: string;
  /** Error message if the task failed */
  error?: string;
}

/**
 * Maximum number of task files read concurrently by {@link TaskStore.list}.
 *
 * Bounded rather than an unbounded `Promise.all` so a large task directory
 * cannot exhaust the process file-descriptor limit (EMFILE).
 */
const LIST_READ_CONCURRENCY = 64;

/**
 * Which migration directory each token lives in, per store directory. Built
 * from directory listings alone on first use, then kept current by every
 * create. Shared by all stores on the same directory: the backend creates
 * several orchestrators, each with its own TaskStore over the same files.
 */
const migrationByTokenByDirectory = new Map<
  string,
  Promise<Map<string, string>>
>();

/**
 * Map over `items` with at most `limit` in-flight promises, preserving input
 * order in the returned array.
 *
 * A rejecting `fn` is recorded rather than allowed to escape a worker. If a
 * worker threw, `Promise.all` would reject on the first failure while its
 * siblings were still awaiting — those in-flight promises would carry on as
 * floating work whose later results, or rejections, no caller is watching. So
 * every worker drains to completion, then the first error is rethrown: the
 * caller still sees the failure, and nothing is left running unobserved.
 *
 * Exported for tests.
 */
export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failed = false;
  let firstError: unknown;

  const worker = async (): Promise<void> => {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      try {
        results[index] = await fn(items[index]);
      } catch (error) {
        if (!failed) {
          failed = true;
          firstError = error;
        }
      }
    }
  };

  const workerCount = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: workerCount }, worker));

  if (failed) {
    throw firstError;
  }

  return results;
}

/**
 * TaskStore
 *
 * Filesystem-based store for runtime task instance metadata. Each task is
 * identified by a UUID token and stored under its migration:
 * `$MAT_DATA_DIR/task-instances/{migrationId}/{token}.json`.
 *
 * Listing a migration's tasks reads only that migration's directory. Looking a
 * task up by token goes through an in-memory token-to-migration map, which
 * holds names only, never task contents, so memory grows with the number of
 * tasks but stays small.
 *
 * Task tokens are opaque UUIDs generated when a task starts during execution.
 * Callbacks for user/async tasks look up the relevant routing information
 * from this store to continue workflow orchestration.
 */
export class TaskStore {
  private readonly basePath: string;

  constructor(basePath = matDataPath('task-instances')) {
    this.basePath = basePath;
  }

  /**
   * Create a new task with metadata.
   * Generates a UUID token, persists metadata to disk, and returns the token string.
   */
  async create(
    params: Omit<TaskMetadata, 'token' | 'status' | 'startedAt'>,
  ): Promise<string> {
    if (!params.migrationId) {
      throw new Error('A task cannot be created without a migrationId');
    }

    const token = randomUUID();
    const metadata: TaskMetadata = {
      ...params,
      token,
      status: 'started',
      startedAt: new Date().toISOString(),
    };

    await this.save(metadata);
    (await this.migrationByToken()).set(token, metadata.migrationId);
    return token;
  }

  /**
   * Look up task metadata by token.
   * Returns null if the task does not exist.
   */
  async get(token: string): Promise<TaskMetadata | null> {
    const migrationByToken = await this.migrationByToken();
    const migrationId =
      migrationByToken.get(token) ?? (await this.findOnDisk(token));
    if (!migrationId) return null;

    try {
      const data = await fs.readFile(
        this.filePath(migrationId, token),
        'utf-8',
      );
      return JSON.parse(data) as TaskMetadata;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        // Removed from disk behind our back; stop pointing at it.
        migrationByToken.delete(token);
        return null;
      }
      throw error;
    }
  }

  /**
   * Which migration holds a token the map does not know, or null if none does.
   * The map is only updated by this process, so a task written by another one
   * (two instances overlap during a rolling deploy) is found here, once, and
   * remembered.
   */
  private async findOnDisk(token: string): Promise<string | null> {
    sanitize(token);
    for (const migrationId of await this.migrationDirectories()) {
      try {
        await fs.access(this.filePath(migrationId, token));
      } catch {
        continue;
      }
      (await this.migrationByToken()).set(token, migrationId);
      return migrationId;
    }
    return null;
  }

  /**
   * Mark a task as completed.
   */
  async markCompleted(token: string): Promise<void> {
    await this.updateStatus(token, 'completed');
  }

  /**
   * Mark a task as failed.
   */
  async markFailed(token: string, error?: string): Promise<void> {
    await this.updateStatus(token, 'failed', error);
  }

  /**
   * Mark a task as cancelled.
   */
  async markCancelled(token: string): Promise<void> {
    await this.updateStatus(token, 'cancelled');
  }

  /**
   * Update a task's status with an optional error message.
   */
  private async updateStatus(
    token: string,
    status: TaskStatus,
    error?: string,
  ): Promise<void> {
    const metadata = await this.get(token);
    if (!metadata) {
      throw new Error(`Task ${token} not found`);
    }
    metadata.status = status;
    metadata.finishedAt = new Date().toISOString();
    if (error !== undefined) {
      metadata.error = error;
    }
    await this.save(metadata);
  }

  /**
   * List tasks, optionally filtering by migration, status, execution instance
   * and wave.
   *
   * With a migrationId only that migration's directory is read. Without one
   * every directory is read, which is what the platform-wide My Tasks page
   * needs and what every other caller should avoid.
   */
  async list(filters?: {
    status?: TaskStatus;
    instanceId?: string;
    migrationId?: string;
    waveId?: string;
  }): Promise<TaskMetadata[]> {
    const migrationIds =
      filters?.migrationId !== undefined
        ? [filters.migrationId]
        : await this.migrationDirectories();

    const files: string[] = [];
    for (const migrationId of migrationIds) {
      for (const token of await this.tokensOf(migrationId)) {
        files.push(this.filePath(migrationId, token));
      }
    }

    const parsed = await mapWithConcurrency(
      files,
      LIST_READ_CONCURRENCY,
      async (file) => {
        try {
          const data = await fs.readFile(file, 'utf-8');
          return JSON.parse(data) as TaskMetadata;
        } catch {
          // Skip files that vanished mid-listing or contain malformed JSON
          return null;
        }
      },
    );

    const results = parsed.filter((metadata): metadata is TaskMetadata => {
      if (metadata === null) return false;
      if (filters?.status && metadata.status !== filters.status) return false;
      if (filters?.instanceId && metadata.instanceId !== filters.instanceId) {
        return false;
      }
      if (filters?.waveId && metadata.waveId !== filters.waveId) return false;
      return true;
    });

    // Sort by startedAt descending (newest first)
    results.sort(
      (a, b) =>
        new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime(),
    );

    return results;
  }

  /**
   * Remove every task of a migration, which is its whole directory.
   * Returns the number of tasks removed.
   */
  async deleteByMigration(migrationId: string): Promise<number> {
    const tokens = await this.tokensOf(migrationId);

    // Disk first: if this throws, the map still matches what is on disk.
    await fs.rm(join(this.basePath, sanitize(migrationId)), {
      recursive: true,
      force: true,
    });

    const migrationByToken = await this.migrationByToken();
    for (const token of tokens) {
      migrationByToken.delete(token);
    }
    return tokens.length;
  }

  /**
   * Persist metadata to disk.
   */
  private async save(metadata: TaskMetadata): Promise<void> {
    const dir = join(this.basePath, sanitize(metadata.migrationId));
    await fs.mkdir(dir, { recursive: true });
    await atomicWriteFile(
      this.filePath(metadata.migrationId, metadata.token),
      JSON.stringify(metadata, null, 2),
    );
  }

  private filePath(migrationId: string, token: string): string {
    return join(
      this.basePath,
      sanitize(migrationId),
      `${sanitize(token)}.json`,
    );
  }

  /**
   * The migration directories under the store, or none if the store is empty.
   * Only names that are valid ids count; anything else in the directory is
   * not ours and is left alone.
   */
  private async migrationDirectories(): Promise<string[]> {
    try {
      const entries = await fs.readdir(this.basePath, { withFileTypes: true });
      return entries
        .filter((e) => e.isDirectory() && ID_PATTERN.test(e.name))
        .map((e) => e.name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }

  /** The tokens of one migration's task files, or none if it has no directory. */
  private async tokensOf(migrationId: string): Promise<string[]> {
    try {
      const files = await fs.readdir(
        join(this.basePath, sanitize(migrationId)),
      );
      return files
        .filter((file) => file.endsWith('.json'))
        .map((file) => file.slice(0, -'.json'.length));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }

  private migrationByToken(): Promise<Map<string, string>> {
    const loaded = migrationByTokenByDirectory.get(this.basePath);
    if (loaded) return loaded;

    const loading = this.loadMigrationByToken().catch((error) => {
      // Leave nothing behind, so the next call reads the directories again.
      migrationByTokenByDirectory.delete(this.basePath);
      throw error;
    });
    migrationByTokenByDirectory.set(this.basePath, loading);
    return loading;
  }

  private async loadMigrationByToken(): Promise<Map<string, string>> {
    const migrationByToken = new Map<string, string>();
    for (const migrationId of await this.migrationDirectories()) {
      for (const token of await this.tokensOf(migrationId)) {
        migrationByToken.set(token, migrationId);
      }
    }
    return migrationByToken;
  }
}

const ID_PATTERN = /^[a-zA-Z0-9-]+$/;

/**
 * Ids are UUIDs. Anything else is refused rather than cleaned up: a cleaned-up
 * `..` or `` would be the store root, and deleteByMigration removes a whole
 * directory.
 */
function sanitize(id: string): string {
  if (!ID_PATTERN.test(id)) {
    throw new Error(`Invalid task store id ${JSON.stringify(id)}`);
  }
  return id;
}
