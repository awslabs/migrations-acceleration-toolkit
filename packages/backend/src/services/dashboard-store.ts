/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { promises as fs } from 'fs';
import { join } from 'path';
import { randomUUID } from 'crypto';
import { atomicWriteFile, matDataPath } from ':mat/common';
import { DashboardSchema, type Dashboard } from '../schema/metrics.js';

/**
 * DashboardStore
 *
 * Filesystem-based store for user-created dashboards, one JSON file per
 * dashboard at `$MAT_DATA_DIR/dashboards/{id}.json`. Mirrors NotesStore.
 */
export class DashboardStore {
  private readonly basePath: string;

  constructor(basePath = matDataPath('dashboards')) {
    this.basePath = basePath;
  }

  // Assigns an id on create; overwrites the existing file on update.
  async save(dashboard: Dashboard): Promise<Dashboard> {
    const id = dashboard.id ?? randomUUID();
    const saved: Dashboard = { ...dashboard, id };
    await fs.mkdir(this.basePath, { recursive: true });
    await atomicWriteFile(this.getFilePath(id), JSON.stringify(saved, null, 2));
    return saved;
  }

  async list(): Promise<Dashboard[]> {
    let files: string[];
    try {
      files = await fs.readdir(this.basePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }

    const dashboards = await Promise.all(
      files
        .filter((file) => file.endsWith('.json'))
        .map((file) => this.read(join(this.basePath, file))),
    );
    return dashboards.filter((entry): entry is Dashboard => entry !== null);
  }

  /** One dashboard by id, or null when there is no such file. */
  async get(id: string): Promise<Dashboard | null> {
    return this.read(this.getFilePath(id));
  }

  async delete(id: string): Promise<boolean> {
    try {
      await fs.unlink(this.getFilePath(id));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  }

  // A single malformed or stale-format file is skipped (logged), not thrown, so
  // it can't fail the whole listDashboards output validation and hide every
  // other dashboard.
  private async read(filePath: string): Promise<Dashboard | null> {
    let raw: unknown;
    try {
      raw = JSON.parse(await fs.readFile(filePath, 'utf-8'));
    } catch {
      return null;
    }
    const parsed = DashboardSchema.safeParse(raw);
    if (parsed.success) return parsed.data;
    console.warn(
      `[DashboardStore] Skipping invalid dashboard ${filePath}:`,
      parsed.error.message,
    );
    return null;
  }

  private getFilePath(id: string): string {
    // Sanitize to prevent path traversal.
    const sanitized = id.replace(/[^a-zA-Z0-9-]/g, '');
    return join(this.basePath, `${sanitized}.json`);
  }
}
