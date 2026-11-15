/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { promises as fs } from 'fs';
import { join } from 'path';
import { atomicWriteFile, matDataPath } from ':mat/common';
import type { Migration, MigrationStatus } from '../schema/migrations.js';

/**
 * MigrationStore
 *
 * Filesystem-based store for migration entities.
 * Each migration is stored as a single JSON file:
 *   `$MAT_DATA_DIR/migrations/{migrationId}.json`
 */
export class MigrationStore {
  private readonly basePath: string;

  constructor(basePath = matDataPath('migrations')) {
    this.basePath = basePath;
  }

  /**
   * Create a new migration.
   */
  async create(migration: Migration): Promise<void> {
    await fs.mkdir(this.basePath, { recursive: true });
    const filePath = this.getFilePath(migration.id);
    await atomicWriteFile(filePath, JSON.stringify(migration, null, 2));
  }

  /**
   * Get a migration by ID.
   * Returns null if the migration does not exist.
   */
  async get(migrationId: string): Promise<Migration | null> {
    const filePath = this.getFilePath(migrationId);
    try {
      const data = await fs.readFile(filePath, 'utf-8');
      return JSON.parse(data) as Migration;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return null;
      }
      throw error;
    }
  }

  /**
   * List all migrations, optionally filtered by status.
   * Returns migrations sorted by createdAt descending (newest first).
   */
  async list(filters?: {
    status?: MigrationStatus;
    limit?: number;
    offset?: number;
  }): Promise<{ migrations: Migration[]; total: number }> {
    const results: Migration[] = [];

    try {
      await fs.mkdir(this.basePath, { recursive: true });
      const files = await fs.readdir(this.basePath);

      for (const file of files) {
        if (!file.endsWith('.json')) continue;

        const filePath = join(this.basePath, file);
        try {
          const data = await fs.readFile(filePath, 'utf-8');
          const migration = JSON.parse(data) as Migration;

          // Apply status filter
          if (filters?.status && migration.status !== filters.status) continue;

          results.push(migration);
        } catch {
          // Skip malformed files
          continue;
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { migrations: [], total: 0 };
      }
      throw error;
    }

    // Sort newest first
    results.sort(
      (a, b) =>
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    );

    const total = results.length;

    // Apply pagination
    const offset = filters?.offset ?? 0;
    const limit = filters?.limit ?? results.length;
    const paginated = results.slice(offset, offset + limit);

    return { migrations: paginated, total };
  }

  /**
   * Update a migration. Merges the update into the existing migration.
   */
  async update(
    migrationId: string,
    update: Partial<Migration>,
  ): Promise<Migration> {
    const existing = await this.get(migrationId);
    if (!existing) {
      throw new Error(`Migration ${migrationId} not found`);
    }

    const updated: Migration = {
      ...existing,
      ...update,
      id: existing.id, // ID is immutable
      updatedAt: new Date().toISOString(),
    };

    const filePath = this.getFilePath(migrationId);
    await atomicWriteFile(filePath, JSON.stringify(updated, null, 2));
    return updated;
  }

  /**
   * Delete a migration.
   */
  async delete(migrationId: string): Promise<boolean> {
    const filePath = this.getFilePath(migrationId);
    try {
      await fs.unlink(filePath);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return false;
      }
      throw error;
    }
  }

  /**
   * Find a migration by its assessment execution instance ID.
   * Used for backward compatibility when looking up a migration from an execution.
   */
  async findByAssessmentExecution(
    executionId: string,
  ): Promise<Migration | null> {
    try {
      await fs.mkdir(this.basePath, { recursive: true });
      const files = await fs.readdir(this.basePath);

      for (const file of files) {
        if (!file.endsWith('.json')) continue;

        const filePath = join(this.basePath, file);
        try {
          const data = await fs.readFile(filePath, 'utf-8');
          const migration = JSON.parse(data) as Migration;

          // Match by assessment execution ID
          if (migration.assessmentExecutionId === executionId) {
            return migration;
          }

          // Also match by wave execution IDs
          if (migration.wavePlan?.waves) {
            for (const wave of migration.wavePlan.waves) {
              if (wave.executionId === executionId) {
                return migration;
              }
            }
          }
        } catch {
          continue;
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return null;
      }
      throw error;
    }

    return null;
  }

  /**
   * Get the file path for a migration.
   */
  private getFilePath(migrationId: string): string {
    // Sanitize to prevent path traversal
    const sanitized = migrationId.replace(/[^a-zA-Z0-9-]/g, '');
    return join(this.basePath, `${sanitized}.json`);
  }
}
