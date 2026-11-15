/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';

/**
 * Shapes shared by every file-versioned SQLite database the platform keeps in
 * `$MAT_DATA_DIR` (the resource registry, the permission store). Declared once
 * here so a new store reuses the vocabulary instead of restating it.
 */

/** Why a versioned database could not be brought to the schema this build wants. */
export const SchemaFailureReasonSchema = z.enum([
  'migration_failed',
  'schema_mismatch',
  'schema_too_new',
  'open_failed',
]);
export type SchemaFailureReason = z.infer<typeof SchemaFailureReasonSchema>;

/**
 * Reported rather than thrown, so the UI can explain why a feature's data is
 * missing and name the file to remove. `version` is the schema version on disk,
 * null when it could not be read.
 */
export const VersionedDatabaseStatusSchema = z.object({
  available: z.boolean(),
  version: z.number().nullable(),
  expectedVersion: z.number(),
  reason: SchemaFailureReasonSchema.optional(),
  detail: z.string().optional(),
  databasePath: z.string().optional(),
});
export type VersionedDatabaseStatus = z.infer<
  typeof VersionedDatabaseStatusSchema
>;
