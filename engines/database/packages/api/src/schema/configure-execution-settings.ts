/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';
import {
  DatabaseExecutionSettingsSchema,
  ExecutionModeSchema,
} from './execution-settings.js';
import { RosterStepResultSchema } from './wave-roster.js';
import {
  TaskActivityIdSchema,
  TaskEnvelopeSchema,
  TaskTokenInputSchema,
  TaskWaveIdSchema,
  UserTaskStateSchema,
} from './task.js';

/**
 * Schema for the configureExecutionSettings user task input. The task is the
 * first step of a wave's execution workflow, before IaC generation, and
 * decides, per database of the wave, the execution mode, the Target AWS
 * account and the settings its migration strategy uses.
 */
export const ConfigureExecutionSettingsInputSchema = TaskEnvelopeSchema.extend({
  input: z.object({
    entityIds: z
      .array(z.string())
      .optional()
      .describe(
        "Entity ids (dbIdentifier) of the wave's databases, supplied by the execution workflow from its $input.entities. When omitted, falls back to the latest assessment revision in the invoking activity scope.",
      ),
  }),
  activityId: TaskActivityIdSchema,
  waveId: TaskWaveIdSchema,
});

export type IConfigureExecutionSettingsInput = z.TypeOf<
  typeof ConfigureExecutionSettingsInputSchema
>;

/**
 * Schema for the configureExecutionSettings user task output (sent to
 * callback on submit).
 */
export const ConfigureExecutionSettingsOutputSchema = z.object({
  databaseCount: z
    .number()
    .int()
    .describe('Number of databases the settings were decided for'),
  manual: z
    .boolean()
    .describe(
      'Every database is set to Hybrid data migration = No, so an Oracle wave takes the manual branch after Deploy infrastructure',
    ),
  nativeBackupEntityIds: z
    .array(z.string())
    .describe(
      'SQL Server: the servers migrated by native backup and restore, which MAT restores',
    ),
  automatedEntityIds: z
    .array(z.string())
    .describe(
      'SQL Server: the native backup and restore servers with Hybrid data migration = Yes, which MAT also backs up',
    ),
  manualBackupEntityIds: z
    .array(z.string())
    .describe(
      'SQL Server: the native backup and restore servers with Hybrid data migration = No, which you back up',
    ),
  otherStrategyEntityIds: z
    .array(z.string())
    .describe(
      'SQL Server: the servers you migrate yourself, by a strategy other than native backup and restore',
    ),
  excludedEntities: z
    .record(z.string(), z.string())
    .optional()
    .describe(
      "The wave's excluded databases and when each was excluded, after this submit",
    ),
  movedEntities: z
    .record(z.string(), z.string())
    .optional()
    .describe(
      'The databases moved to another wave on this submit, each with the wave it goes to (a wave id, or `new` for a wave the Platform creates). They are in `excludedEntities` too.',
    ),
});

export type IConfigureExecutionSettingsOutput = z.TypeOf<
  typeof ConfigureExecutionSettingsOutputSchema
>;

/**
 * Stored state for a configureExecutionSettings task.
 */
export const ConfigureExecutionSettingsTaskStateSchema =
  UserTaskStateSchema.extend({
    waveId: z.string().optional(),
    activityId: z.string().optional(),
    entityIds: z.array(z.string()).optional(),
    currentRevisionId: z.string().optional(),
    submittedAt: z.string().optional(),
  });

export type IConfigureExecutionSettingsTaskState = z.TypeOf<
  typeof ConfigureExecutionSettingsTaskStateSchema
>;

/** What a re-run does with one database the roster already has a record of
 * (06 D-3 (1)). */
export const RerunChoiceSchema = z.enum(['continue', 'restart', 'exclude']);
export type IRerunChoice = z.TypeOf<typeof RerunChoiceSchema>;

/** A database's record on the wave's roster from an earlier run. */
export const PreviousRunSchema = z.object({
  state: z.enum(['active', 'excluded']),
  /** The mode it can continue in: the one it ran in, unless that mode now
   * takes it down another migration path. Absent when no mode can, after a
   * change of its migration strategy; then only starting over runs it. */
  continueMode: ExecutionModeSchema.optional(),
  excludedBy: z.string().optional(),
  excludedReason: z.string().optional(),
  /** It was moved to another wave from this task. */
  movedOut: z.boolean().optional(),
  /** The step it reached last, by when it last ran. */
  lastStep: z
    .object({
      step: z.string(),
      status: RosterStepResultSchema.shape.status,
      message: z.string().optional(),
    })
    .optional(),
  /** Its migration finished on that run: continuing leaves its target as it
   * is, without what the source wrote since. */
  finished: z.boolean().optional(),
  /** The Target holds its data from the earlier run, so starting over needs
   * it dropped first. */
  targetLoaded: z.boolean().optional(),
  /** Its change sync from the earlier run still runs. */
  syncRunning: z.boolean().optional(),
  /** What the page starts the row on: continue, or exclude for a database
   * that was excluded — re-running alone never puts one back. */
  defaultChoice: RerunChoiceSchema,
});
export type IPreviousRun = z.TypeOf<typeof PreviousRunSchema>;

/** A database's settings as the page chooses them: those MAT sets left out. */
const ChosenDatabaseSettingsSchema = DatabaseExecutionSettingsSchema.omit({
  clientVpnCidr: true,
});

/**
 * One table row: the database as assessed, plus its current settings (the
 * saved per-database values, else the migration-wide values, else defaults),
 * with the blocks its strategy uses.
 */
export const ConfigureExecutionSettingsRowSchema =
  ChosenDatabaseSettingsSchema.extend({
    dbIdentifier: z.string(),
    sourceEngine: z.string().optional(),
    dbEngineVersion: z.string().optional(),
    recMigrationStrategy: z.string().optional(),
    recTargetPlatform: z.string().optional(),
    targetAWSRegion: z.string().optional(),
    tablesWithoutPk: z
      .number()
      .int()
      .optional()
      .describe('Tables without a primary key'),
    dmsUnsupportedTypeTableCount: z
      .number()
      .int()
      .nullable()
      .optional()
      .describe(
        'Tables with a column type DMS does not replicate; null when the Collector did not count them',
      ),
    canBackUpToS3: z
      .boolean()
      .describe(
        'A SQL Server server whose inventory does not rule out backing up straight to S3: it lists SQL Server 2022 or later, not Express, or no version at all',
      ),
    hybridLocked: z
      .boolean()
      .describe(
        'Hybrid data migration is forced to No: the database runs DataPump + DMS CDC, and some tables have no primary key or a column type DMS does not replicate (or that count was not collected), or it is a SQL Server server migrated by another strategy than native backup and restore',
      ),
    previous: PreviousRunSchema.optional().describe(
      "What the wave's roster holds for this database from an earlier run of the wave. Absent on a first run.",
    ),
  });

export type IConfigureExecutionSettingsRow = z.TypeOf<
  typeof ConfigureExecutionSettingsRowSchema
>;

export const ConfigureExecutionSettingsDatabasesOutputSchema = z.object({
  rows: z.array(ConfigureExecutionSettingsRowSchema),
});

export const UpdateConfigureExecutionSettingsInputSchema =
  TaskTokenInputSchema.extend({
    databases: z.array(
      ChosenDatabaseSettingsSchema.extend({
        dbIdentifier: z.string(),
        // Each entry replaces the saved one, so a default would switch a
        // database to Hybrid whenever a request leaves this out.
        executionMode: ExecutionModeSchema,
      }),
    ),
  });

export const SubmitConfigureExecutionSettingsInputSchema =
  TaskTokenInputSchema.extend({
    /** Per database with a previous run: what this run does with it. A
     * database left out takes its row's `previous.defaultChoice`. */
    rerun: z.record(z.string(), RerunChoiceSchema).optional(),
    /** Databases to move out of this wave: dbIdentifier → the wave id it goes
     * to, or `new` for a wave the Platform creates after every other one. A
     * moved database takes no part in this wave, so its settings are not
     * checked here; they go with it. */
    moves: z.record(z.string(), z.string().min(1)).optional(),
  });

/** The waves a database can be moved to, as the page knows them from the
 * Platform's wave plan. */
export const GetWaveModesInputSchema = TaskTokenInputSchema.extend({
  waves: z.array(z.object({ id: z.string(), entityIds: z.array(z.string()) })),
});

/** Per wave, how many of its Oracle databases are set to Hybrid data
 * migration Yes, No, or not set yet — so the page can warn that a move would
 * mix the two there. */
export const GetWaveModesOutputSchema = z.object({
  waves: z.array(
    z.object({
      id: z.string(),
      hybrid: z.number().int(),
      manual: z.number().int(),
      unset: z.number().int(),
    }),
  ),
});

export const SubmitConfigureExecutionSettingsOutputSchema = z.object({
  status: z.literal('completed'),
  databaseCount: z.number().int(),
  manual: z.boolean(),
});
