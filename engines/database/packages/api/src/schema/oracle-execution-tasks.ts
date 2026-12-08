/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';
import { SourceDbSecretSchema } from './source-db-secret.js';

/** What Oracle's execution tasks take from the DBA and report back, and its
 * Source DB secret. */

// ─── User Task (DBA-executed) ────────────────────────────────────────────────

/** One Source host's dumps for the wave's next A1, shown at UA1 / UB1 so the
 * operator can check DATA_PUMP_DIR has room first. Sizes are each database's
 * storageUsedGb: an upper bound, not the dump's real size. */
export const SourceHostSummarySchema = z.object({
  /** Absent when the inventory has no Source host for the database. */
  host: z.string().optional(),
  /** Hybrid databases the next A1 exports from this host. */
  exportDatabases: z.array(z.string()),
  exportGb: z.number(),
  /** Databases of this wave whose dump is still on this host: exported, not
   * yet imported (the Import removes it). */
  leftoverDatabases: z.array(z.string()),
  leftoverGb: z.number(),
  /** Databases above with no storageUsedGb in the inventory, left out of the
   * sums. */
  sizeUnknown: z.array(z.string()),
  /** Databases of other waves whose DMS CDC is running on this host: a
   * warning only, nothing waits for them. */
  otherWaveCdc: z.array(
    z.object({
      migrationId: z.string(),
      waveId: z.string(),
      dbIdentifier: z.string(),
    }),
  ),
});
export type ISourceHostSummary = z.TypeOf<typeof SourceHostSummarySchema>;

// ─── Async Task (MAT-executed) ───────────────────────────────────────────────

/** Output of aq7ReadinessEval. Advisory only — no pass/fail threshold, just
 * a report the DBA reads before approving the cutover (uq7CutoverApproval).
 * `sourceCurrentScn` is shown for comparison only — it is NOT the frozen SCN
 * the final CDC wait waits for, which uq7qQuiesceSource captures. */
export const ReadinessOutputSchema = z.object({
  cdcLagSeconds: z.number().nullable(),
  lagStable: z.boolean().nullable(),
  /** Highest CDC lag over the sustained window (cdcReadiness.lagSustainedMinutes)
   * that lagStable was judged on. Null when the window is 0 or holds no data
   * point. */
  cdcLagMaxInWindowSeconds: z.number().nullable(),
  lagWindowMinutes: z.number().nullable(),
  pendingChangesCount: z.number().nullable(),
  dmsTaskStatus: z.string().nullable(),
  sourceCurrentScn: z.string().nullable(),
  completedAt: z.string(),
});
export type IReadinessOutput = z.TypeOf<typeof ReadinessOutputSchema>;

/** Output of af1FinalCdcWait. */
export const FinalCdcWaitOutputSchema = z.object({
  frozenScn: z.string().nullable(),
  /** What cleared the gate: the applied SCN from the Target's recovery table,
   * or (a task without that table) the CloudWatch lag/pending heuristic.
   * Absent for DataPump only and on outputs written before this field existed. */
  gateBasis: z.enum(['applied-scn', 'metrics']).optional(),
  /** Commit SCN of the last transaction DMS had applied when the gate was
   * last checked (dms-applied-position.ts). */
  appliedScn: z.string().nullable().optional(),
  /** The replication task was stopped when AF1 started (an earlier AF1 had
   * stopped it), so AF1 resumed it before waiting. */
  resumedCdc: z.boolean().optional(),
  warnings: z.array(z.string()).optional(),
  cdcLagSeconds: z.number().nullable(),
  pendingChangesCount: z.number().nullable(),
  gateClearedAt: z.string().nullable(),
  stoppedAt: z.string().nullable(),
  completedAt: z.string(),
});
export type IFinalCdcWaitOutput = z.TypeOf<typeof FinalCdcWaitOutputSchema>;

// ─── Shared initial load: DataPump Export/Import ─────────────────────────────

/**
 * Output of a1DataPumpExport, for both methods.
 *
 * `scn` is the FLASHBACK_SCN the Export was pinned to, which ab3StartDmsCdc
 * uses as the DMS CdcStartPosition. Null for DataPump only, which has no CDC
 * to start and quiesces the Source instead of taking a flashback snapshot —
 * nullable rather than optional so its output states "no SCN here" explicitly.
 */
export const DataPumpExportOutputSchema = z.object({
  dmpFileName: z.string(),
  sha256Manifest: z.string(),
  jobName: z.string(),
  scn: z.string().nullable(),
  completedAt: z.string(),
});
export type IDataPumpExportOutput = z.TypeOf<typeof DataPumpExportOutputSchema>;

/** Output of a2ImportToRds. */
export const ImportToRdsOutputSchema = z.object({
  jobName: z.string(),
  /** The id `rdsadmin_s3_tasks.download_from_s3` returned for the S3 → RDS
   * copy; its log on the Target is `BDUMP/dbtask-<id>.log`. Absent on outputs
   * written before this was recorded. */
  s3DownloadTaskId: z.string().optional(),
  importedAt: z.string(),
  /** Per-object Import errors that did not stop the job — DataPump's
   * "completed with N error(s)". Typically a source-only role or grant that
   * does not exist on the Target; the rows still arrived, so the data
   * validation remains the arbiter. Absent when the Import was clean. */
  warnings: z.array(z.string()).optional(),
});
export type IImportToRdsOutput = z.TypeOf<typeof ImportToRdsOutputSchema>;

/** connectType/connectValue feed sqlplus-executor.ts's buildConnectString. */
export const OracleSourceDbSecretSchema = SourceDbSecretSchema.extend({
  connectType: z.enum(['SID', 'SERVICE_NAME']),
  connectValue: z.string(),
});
export type IOracleSourceDbSecret = z.TypeOf<typeof OracleSourceDbSecretSchema>;

// ─── DataPump + DMS: DMS CDC ─────────────────────────────────────────────────

/**
 * Output of ab3StartDmsCdc.
 *
 * DMS ignores `CdcStartPosition` on a `resume-processing` start and continues
 * from its own checkpoint, so the SCN MAT asked for and the position CDC runs
 * from are separate fields, and `scnApplied` says which of the two applies.
 */
export const DmsCdcOutputSchema = z.object({
  taskArn: z.string(),
  status: z.literal('running'),
  /** The SCN from the Export (scn-store.ts) that MAT asked DMS to start at. */
  requestedScn: z.string(),
  /** The task's `CdcStartPosition` read back from DMS after starting. Null
   * when DMS reports none — a resumed task started before this field was
   * recorded, for instance. Not always an SCN: DMS also accepts timestamps
   * and opaque `checkpoint:V1#…` strings in this field. */
  effectiveStartPosition: z.string().nullable(),
  /** Which StartReplicationTask action was taken, or `already-running` when
   * the task was found running and left alone (idempotent success). */
  startType: z.enum([
    'start-replication',
    'resume-processing',
    'already-running',
  ]),
  /** False when CDC is replaying from DMS's own checkpoint rather than
   * `requestedScn` — the dump/CDC boundary is then whatever the checkpoint
   * says, not what Export captured, and only actual data propagation can
   * confirm the two join up. */
  scnApplied: z.boolean(),
  /** How many identity columns were set to `GENERATED BY DEFAULT ON NULL`
   * before the start, so that CDC can insert the Source's ids into them
   * (identity-columns.ts). Absent on outputs written before this was done. */
  identityColumnsOpened: z.number().optional(),
  /** The values of the two dimensions AWS/DMS publishes the task's metrics
   * under, keyed by dimension name. `ReplicationTaskIdentifier` here is the
   * last segment of the task ARN, not the task name `describe-replication-tasks`
   * shows. Absent when they could not be read, and on outputs written before
   * this was recorded. */
  cloudWatchDimensions: z
    .object({
      ReplicationInstanceIdentifier: z.string(),
      ReplicationTaskIdentifier: z.string(),
    })
    .optional(),
  startedAt: z.string(),
});
export type IDmsCdcOutput = z.TypeOf<typeof DmsCdcOutputSchema>;

// ─── Validation and release ──────────────────────────────────────────────────

/** Per-table row-count comparison result. `sourceCount` is null
 * when Hybrid mode's Source read fails for an individual table without
 * aborting the whole task — surfaced so the DBA can investigate that one
 * table rather than losing the rest of the report. */
export const RowCountResultSchema = z.object({
  tableName: z.string(),
  sourceCount: z.number().nullable(),
  targetCount: z.number().nullable(),
  match: z.boolean(),
});

/** Per-table checksum comparison result (ORA_HASH per column, DBMS_CRYPTO
 * for LOBs).
 *
 * A null checksum on one side is not "no rows" — it means that side could not
 * produce one, which `match: false` reports as a finding rather than passing
 * silently. The table appears in this list even when *both* sides fail, so a
 * table whose checksum could not be computed is never mistaken for a table
 * whose checksum agreed. `error` carries the reason where the Target-side
 * PL/SQL identified one (`EXPR_TOO_LONG` for a concatenation wider than the
 * expression buffer, `UNSUPPORTED_TYPE:<type>` for a column no hash can take,
 * `NO_DBMS_CRYPTO` for a LOB column without the grant, otherwise the raw
 * SQLCODE). */
export const ChecksumResultSchema = z.object({
  tableName: z.string(),
  sourceChecksum: z.string().nullable(),
  targetChecksum: z.string().nullable(),
  sourceError: z.string().nullable().default(null),
  targetError: z.string().nullable().default(null),
  match: z.boolean(),
});

/** Per-sequence last_number comparison + the Target-side restart applied
 * (the Target's sequence must be ahead of the Source's so post-cutover app
 * INSERTs don't collide with rows that arrived using the Source's values).
 * Covers sequences created with CREATE SEQUENCE only: an identity column's
 * system-generated sequence is renamed by DataPump and cannot be altered, so
 * it is reported in `identityAdjustments` instead.
 *
 * `targetLastNumberBefore` is null exactly when the sequence does not exist on
 * the Target at all (`missingOnTarget`), which is distinct from it existing at
 * 0: the former cannot be restarted (ALTER SEQUENCE would raise ORA-02289) and
 * is a validation failure, because a Source sequence absent from the Target
 * means the schema did not import completely.
 *
 * `skippedReason` is set when the restart was deliberately not run:
 * `row-count-mismatch` — some table's row count differs between the two sides,
 * so the Target may hold rows that did not come from the Source, and moving its
 * sequence back to the Source's value could collide with them.
 *
 * The three numbers are decimal strings: a sequence reaches 28 digits, and a
 * JSON number rounds past 2^53, which would show the DBA a wrong value to
 * restart from by hand. A number is still accepted, as an output from before
 * this change holds one and the roster's copy is parsed again for UA3. */
const SequenceNumberSchema = z.union([z.string(), z.number()]).nullable();

export const SequenceAdjustmentSchema = z.object({
  sequenceName: z.string(),
  sourceLastNumber: SequenceNumberSchema,
  targetLastNumberBefore: SequenceNumberSchema,
  targetLastNumberAfter: SequenceNumberSchema,
  missingOnTarget: z.boolean().default(false),
  adjusted: z.boolean(),
  skippedReason: z.enum(['row-count-mismatch']).optional(),
});

/** Per-identity-column result, keyed by owner, table and column
 * rather than by sequence name: DataPump recreates an identity column's
 * `ISEQ$$_*` sequence under a new name on the Target, so the names never pair
 * up across the two sides.
 *
 * For a database migrated with DataPump + DMS the column was set to
 * `BY DEFAULT ON NULL` before CDC, so that CDC could insert the Source's ids
 * (`GENERATED ALWAYS` refuses them with ORA-32795). The comparison sets it
 * back to the kind recorded right after the Import (`recorded*`) and restarts
 * it at `START WITH LIMIT VALUE` — one past the column's current maximum.
 *
 * - `definitionMatches` — whether the column's kind is the recorded one. Null
 *   when there is no record to compare with (a DataPump-only database imported
 *   before the record was kept).
 * - `nextValueClear` — whether the column's `START WITH` is above its current
 *   maximum, i.e. the next id it issues does not already exist. Read before
 *   the application writes to the Target, `START WITH` is the next id.
 * - `missingOnTarget` — the recorded column is not an identity column on the
 *   Target any more. */
export const IdentityAdjustmentSchema = z.object({
  tableName: z.string(),
  columnName: z.string(),
  recordedGenerationType: z.enum(['ALWAYS', 'BY DEFAULT']).nullable(),
  recordedDefaultOnNull: z.boolean().nullable(),
  generationType: z.enum(['ALWAYS', 'BY DEFAULT']).nullable(),
  defaultOnNull: z.boolean().nullable(),
  startWithBefore: z.number().nullable(),
  startWithAfter: z.number().nullable(),
  maxValue: z.number().nullable(),
  restored: z.boolean(),
  definitionMatches: z.boolean().nullable(),
  nextValueClear: z.boolean(),
  missingOnTarget: z.boolean(),
});

/** Target-side PK integrity finding — a table with duplicate PK values
 * and/or a PK constraint/index that isn't ENABLED/VALID. Target-only by
 * design: catches DMS CDC apply anomalies
 * and post-Import constraint state regardless of execution mode, without
 * needing a Source connection (unlike row count/checksum, which do). */
export const PkIntegrityResultSchema = z.object({
  tableName: z.string(),
  duplicatePkCount: z.number(),
  constraintEnabled: z.boolean(),
  indexValid: z.boolean(),
});

/** Output of af3DataValidation. The row-count/checksum/sequence Source-side
 * values come from a live Source read; PK integrity is Target-only. */
export const DataValidationOutputSchema = z.object({
  rowCountResults: z.array(RowCountResultSchema),
  checksumResults: z.array(ChecksumResultSchema),
  sequenceAdjustments: z.array(SequenceAdjustmentSchema),
  identityAdjustments: z.array(IdentityAdjustmentSchema).default([]),
  /** False when a database migrated with DataPump + DMS has identity columns
   * but no record of their kinds: they were set to `BY DEFAULT ON NULL` for
   * CDC and the Target no longer says what they were, so they are left as they
   * are and the comparison does not pass. */
  identityRecordFound: z.boolean().optional(),
  pkIntegrityResults: z.array(PkIntegrityResultSchema),
  overallPassed: z.boolean(),
  completedAt: z.string(),
});
export type IDataValidationOutput = z.TypeOf<typeof DataValidationOutputSchema>;
