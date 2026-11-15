/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { promises as fs } from 'fs';
import { join } from 'path';
import { randomUUID } from 'crypto';
import { atomicWriteFile, matDataPath } from ':mat/common';
import type { MigrationNote } from '../schema/notes.js';

/**
 * NotesStore
 *
 * Filesystem-based store for migration notes.
 * Notes are stored per-migration in a single JSON file:
 *   `$MAT_DATA_DIR/notes/{migrationId}.json`
 *
 * Each file contains an array of MigrationNote objects.
 */
export class NotesStore {
  private readonly basePath: string;

  constructor(basePath = matDataPath('notes')) {
    this.basePath = basePath;
  }

  /**
   * Create a new note for a migration.
   * Returns the created note with generated id and timestamp.
   */
  async create(params: {
    migrationId: string;
    taskToken?: string;
    content: string;
    author: 'user' | 'ai';
  }): Promise<MigrationNote> {
    const note: MigrationNote = {
      id: randomUUID(),
      migrationId: params.migrationId,
      taskToken: params.taskToken,
      timestamp: new Date().toISOString(),
      content: params.content,
      author: params.author,
    };

    const notes = await this.loadNotes(params.migrationId);
    notes.push(note);
    await this.saveNotes(params.migrationId, notes);

    return note;
  }

  /**
   * List all notes for a migration, optionally filtered by taskToken.
   * Returns notes sorted by timestamp descending (newest first).
   */
  async list(params: {
    migrationId: string;
    taskToken?: string;
  }): Promise<MigrationNote[]> {
    const notes = await this.loadNotes(params.migrationId);

    let filtered = notes;
    if (params.taskToken) {
      filtered = notes.filter((n) => n.taskToken === params.taskToken);
    }

    // Sort newest first
    filtered.sort(
      (a, b) =>
        new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime(),
    );

    return filtered;
  }

  /**
   * Update an existing note's content.
   * Returns the updated note, or null if not found.
   */
  async update(params: {
    id: string;
    migrationId: string;
    content: string;
  }): Promise<MigrationNote | null> {
    const notes = await this.loadNotes(params.migrationId);
    const index = notes.findIndex((n) => n.id === params.id);

    if (index === -1) return null;

    notes[index] = {
      ...notes[index],
      content: params.content,
    };

    await this.saveNotes(params.migrationId, notes);
    return notes[index];
  }

  /**
   * Delete a note by id.
   * Returns true if the note was found and deleted, false otherwise.
   */
  async delete(params: { id: string; migrationId: string }): Promise<boolean> {
    const notes = await this.loadNotes(params.migrationId);
    const index = notes.findIndex((n) => n.id === params.id);

    if (index === -1) return false;

    notes.splice(index, 1);
    await this.saveNotes(params.migrationId, notes);
    return true;
  }

  /**
   * Load all notes for a migration from disk.
   */
  private async loadNotes(migrationId: string): Promise<MigrationNote[]> {
    const filePath = this.getFilePath(migrationId);
    try {
      const data = await fs.readFile(filePath, 'utf-8');
      return JSON.parse(data) as MigrationNote[];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return [];
      }
      throw error;
    }
  }

  /**
   * Save all notes for a migration to disk.
   */
  private async saveNotes(
    migrationId: string,
    notes: MigrationNote[],
  ): Promise<void> {
    await fs.mkdir(this.basePath, { recursive: true });
    const filePath = this.getFilePath(migrationId);
    await atomicWriteFile(filePath, JSON.stringify(notes, null, 2));
  }

  /**
   * Get the file path for a migration's notes.
   */
  private getFilePath(migrationId: string): string {
    // Sanitize to prevent path traversal
    const sanitized = migrationId.replace(/[^a-zA-Z0-9-]/g, '');
    return join(this.basePath, `${sanitized}.json`);
  }
}
