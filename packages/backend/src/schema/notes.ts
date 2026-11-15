/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';

/**
 * Author of a migration note — either a human user or AI agent.
 */
export const NoteAuthorSchema = z.enum(['user', 'ai']);
export type NoteAuthor = z.infer<typeof NoteAuthorSchema>;

/**
 * Schema for a migration note as stored and returned by the API.
 */
export const MigrationNoteSchema = z.object({
  /** Unique identifier for this note (UUID) */
  id: z.string(),
  /** The migration (execution instance) this note belongs to */
  migrationId: z.string(),
  /** Optional task token this note is associated with */
  taskToken: z.string().optional(),
  /** ISO timestamp when the note was created */
  timestamp: z.string(),
  /** Markdown content of the note */
  content: z.string(),
  /** Who authored the note */
  author: NoteAuthorSchema,
});

export type MigrationNote = z.infer<typeof MigrationNoteSchema>;

/**
 * Schema for a note returned to a caller, including the console path that
 * displays it. AI agents are asked "where is the note" and have no way to
 * derive a working URL from an id alone — notes live in a side panel, not on
 * a page of their own — so the path is returned with every note rather than
 * left to be guessed.
 */
export const MigrationNoteWithPathSchema = MigrationNoteSchema.extend({
  /** Path in the MAT console that displays (and highlights) this note */
  consolePath: z.string(),
});

export type MigrationNoteWithPath = z.infer<typeof MigrationNoteWithPathSchema>;

/**
 * Schema for a migration note enriched with the resolved task name.
 * Used in list responses where we look up task metadata.
 */
export const MigrationNoteWithTaskNameSchema =
  MigrationNoteWithPathSchema.extend({
    /** Resolved human-readable task name (if taskToken is set and task exists) */
    taskName: z.string().optional(),
  });

export type MigrationNoteWithTaskName = z.infer<
  typeof MigrationNoteWithTaskNameSchema
>;

/**
 * Build the console path that displays a given note. Notes live in the
 * migration details side panel, so the path is the migration page with the
 * note id as a search param — that opens the panel on the notes tab and
 * highlights the note.
 */
export const noteConsolePath = (note: {
  id: string;
  migrationId: string;
}): string =>
  `/migrations/${note.migrationId}?noteId=${encodeURIComponent(note.id)}`;

/**
 * Input schema for creating a new migration note.
 */
export const CreateNoteInputSchema = z.object({
  migrationId: z.string().describe('The migration ID'),
  taskToken: z
    .string()
    .optional()
    .describe('Optional task token this note is associated with'),
  content: z.string().describe('Markdown content of the note'),
});

export type CreateNoteInput = z.infer<typeof CreateNoteInputSchema>;

/**
 * Input schema for listing migration notes.
 */
export const ListNotesInputSchema = z.object({
  migrationId: z.string().describe('The migration ID'),
  taskToken: z
    .string()
    .optional()
    .describe('Optional task token to filter notes by'),
});

export type ListNotesInput = z.infer<typeof ListNotesInputSchema>;

/**
 * Input schema for updating a migration note.
 */
export const UpdateNoteInputSchema = z.object({
  id: z.string().describe('The note ID to update'),
  migrationId: z.string().describe('The migration ID'),
  content: z.string().describe('Updated markdown content'),
});

export type UpdateNoteInput = z.infer<typeof UpdateNoteInputSchema>;

/**
 * Input schema for deleting a migration note.
 */
export const DeleteNoteInputSchema = z.object({
  id: z.string().describe('The note ID to delete'),
  migrationId: z.string().describe('The migration ID'),
});

export type DeleteNoteInput = z.infer<typeof DeleteNoteInputSchema>;
