/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { publicProcedure } from '../../init.js';
import { NotesStore } from '../../services/notes-store.js';
import { assertMigrationAccessIfKnown } from '../../services/migration-guard.js';
import {
  CreateNoteInputSchema,
  ListNotesInputSchema,
  UpdateNoteInputSchema,
  DeleteNoteInputSchema,
  MigrationNoteWithPathSchema,
  MigrationNoteWithTaskNameSchema,
  noteConsolePath,
} from '../../schema/notes.js';
import { WorkflowOrchestrator } from ':mat/orchestrator';

const notesStore = new NotesStore();
const orchestrator = new WorkflowOrchestrator();

/**
 * Create a new migration note.
 * Exposed via MCP for AI agents to add notes during migration workflows.
 */
export const createNote = publicProcedure
  .meta({
    mcp: {
      enabled: true,
      name: 'notes_create',
      description:
        'Create a new migration note. Notes support markdown content and can be associated with a specific task. Author should be "ai" when created by an agent or "user" when created by a human. The returned `consolePath` opens the migration details side panel on the notes tab with this note highlighted — always use it verbatim when telling the user where to find the note. Notes have no page of their own, so never construct a note URL yourself.',
    },
  })
  .input(CreateNoteInputSchema)
  .output(z.object({ note: MigrationNoteWithPathSchema }))
  .mutation(async ({ input, ctx }) => {
    // Determine author from the authenticated caller identity rather than
    // trusting the client-provided value. The MCP server authenticates as
    // 'mcp-server', so any request from it is an AI agent note.
    const author =
      ctx.authenticatedUser?.username === 'mcp-server' ? 'ai' : 'user';

    // A note is reachable exactly when its migration is. The migration id is
    // the caller's own input here, so naming it in the error leaks nothing.
    await assertMigrationAccessIfKnown(
      input.migrationId,
      ctx.authenticatedUser,
      ctx,
    );

    const note = await notesStore.create({
      migrationId: input.migrationId,
      taskToken: input.taskToken,
      content: input.content,
      author,
    });

    return { note: { ...note, consolePath: noteConsolePath(note) } };
  });

/**
 * List migration notes for a given migration, optionally filtered by task.
 * Exposed via MCP so AI agents can read existing notes for context.
 */
export const listNotes = publicProcedure
  .meta({
    mcp: {
      enabled: true,
      name: 'notes_list',
      description:
        'List all notes for a migration. Optionally filter by taskToken. Returns notes sorted by timestamp descending (newest first), with resolved task names. Each note includes a `consolePath` that opens the migration details side panel on the notes tab with that note highlighted. Always use it verbatim when linking a user to a note. Notes have no page of their own, so never construct a note URL yourself.',
    },
  })
  .input(ListNotesInputSchema)
  .output(
    z.object({
      notes: z.array(MigrationNoteWithTaskNameSchema),
      total: z.number().int().nonnegative(),
    }),
  )
  .query(async ({ input, ctx }) => {
    // A note is reachable exactly when its migration is. The migration id is
    // the caller's own input here, so naming it in the error leaks nothing.
    await assertMigrationAccessIfKnown(
      input.migrationId,
      ctx.authenticatedUser,
      ctx,
    );

    const notes = await notesStore.list({
      migrationId: input.migrationId,
      taskToken: input.taskToken,
    });

    // Resolve task names for notes that have a taskToken
    const taskStore = orchestrator.getTaskStore();
    const taskTokens = [
      ...new Set(notes.filter((n) => n.taskToken).map((n) => n.taskToken!)),
    ];
    const taskNames = new Map<string, string>();

    await Promise.all(
      taskTokens.map(async (token) => {
        try {
          const metadata = await taskStore.get(token);
          if (metadata?.name) {
            taskNames.set(token, metadata.name);
          }
        } catch {
          // Task may have been deleted, skip
        }
      }),
    );

    const enrichedNotes = notes.map((note) => ({
      ...note,
      consolePath: noteConsolePath(note),
      taskName: note.taskToken ? taskNames.get(note.taskToken) : undefined,
    }));

    return {
      notes: enrichedNotes,
      total: enrichedNotes.length,
    };
  });

/**
 * Update an existing migration note's content.
 */
export const updateNote = publicProcedure
  .input(UpdateNoteInputSchema)
  .output(z.object({ note: MigrationNoteWithPathSchema }))
  .mutation(async ({ input, ctx }) => {
    // A note is reachable exactly when its migration is. The migration id is
    // the caller's own input here, so naming it in the error leaks nothing.
    await assertMigrationAccessIfKnown(
      input.migrationId,
      ctx.authenticatedUser,
      ctx,
    );

    const note = await notesStore.update({
      id: input.id,
      migrationId: input.migrationId,
      content: input.content,
    });

    if (!note) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Note ${input.id} not found in migration ${input.migrationId}`,
      });
    }

    return { note: { ...note, consolePath: noteConsolePath(note) } };
  });

/**
 * Delete a migration note.
 */
export const deleteNote = publicProcedure
  .input(DeleteNoteInputSchema)
  .output(z.object({ success: z.boolean() }))
  .mutation(async ({ input, ctx }) => {
    // A note is reachable exactly when its migration is. The migration id is
    // the caller's own input here, so naming it in the error leaks nothing.
    await assertMigrationAccessIfKnown(
      input.migrationId,
      ctx.authenticatedUser,
      ctx,
    );

    const deleted = await notesStore.delete({
      id: input.id,
      migrationId: input.migrationId,
    });

    if (!deleted) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Note ${input.id} not found in migration ${input.migrationId}`,
      });
    }

    return { success: true };
  });
