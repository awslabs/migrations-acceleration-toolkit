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
  // The file opened but failed its integrity check. Distinct from `open_failed`
  // because the file is present and readable — it is the *contents* that are
  // damaged, so the operator's next step is to restore or rebuild, not to fix
  // permissions or a path.
  'corrupt',
  // The write lease moved to another instance *during* an open transaction, so
  // the rest of it is refused rather than committed alongside the new holder.
  // Distinct from `open_failed`: the file is fine and the instance will be able
  // to write again as soon as it is the writer, so the caller should retry
  // rather than page anybody.
  'lease_lost',
]);
export type SchemaFailureReason = z.infer<typeof SchemaFailureReasonSchema>;

/**
 * Where a database file lives, which decides how it may be journalled.
 *
 * - `local`: a disk only this instance can see (EBS mode, and local dev).
 * - `shared`: a network file system two instances can mount at once (EFS mode).
 *
 * The distinction is not cosmetic. WAL requires a coherent `mmap` of its `-shm`
 * index across every connection, which NFS does not provide between clients, so
 * WAL on `shared` storage corrupts the database when two instances write. See
 * `services/sqlite/data-dir-mode.ts`.
 */
export const DataDirModeSchema = z.enum(['local', 'shared']);
export type DataDirMode = z.infer<typeof DataDirModeSchema>;

/**
 * State of the cross-instance write lease.
 *
 * On `shared` storage exactly one instance may write at a time. Reads are
 * unrestricted — "many readers, at most one writer" is the configuration SQLite
 * supports on a network file system, mediated by `fcntl` locks.
 */
export const WriteLeaseStatusSchema = z.object({
  /** Whether a lease is needed at all (false on `local` storage). */
  required: z.boolean(),
  /** Whether this process currently holds it. */
  held: z.boolean(),
  /** ISO timestamp this process acquired it, when held. */
  heldSince: z.string().nullable(),
  /** Who we believe holds it, when we do not. Best effort, for diagnostics. */
  heldBy: z.string().nullable(),
  /**
   * Set on the holder when a replacement has asked to take over. Surfaced so a
   * deploy that stalls mid-handoff is diagnosable from the health endpoint
   * rather than only from the instance's logs.
   */
  handoffRequestedBy: z.string().nullable(),
  /** Why the last acquisition attempt failed, when not held. */
  detail: z.string().optional(),
});
export type WriteLeaseStatus = z.infer<typeof WriteLeaseStatusSchema>;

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
