/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';
import { isPrivateIpv4Range, parseIpv4Cidr } from '../utils/ipv4-cidr.js';

/** An AWS Region code, such as us-east-1 or us-gov-west-1. */
export const AWS_REGION_RE = /^[a-z]{2}(-[a-z]+)+-\d$/;
export const AWS_REGION_RULE =
  'targetAWSRegion must be an AWS Region code, such as us-east-1';
/** What the pages show for a region MAT does not know. */
export const REGION_PLACEHOLDER = '<region>';

export function assertCommandRegion(region: string): void {
  if (region !== REGION_PLACEHOLDER && !AWS_REGION_RE.test(region)) {
    throw new Error(`MAT cannot use the region "${region}" in a command.`);
  }
}

/**
 * Execution settings for a migration's data migration and cutover. Worker
 * placement is decided once per migration; the execution mode, the Target
 * account and each strategy's settings are decided per database in the
 * configureExecutionSettings task.
 */
export const ExecutionModeSchema = z
  .enum(['dba', 'hybrid'])
  .describe(
    "Hybrid data migration. hybrid (Yes): MAT logs in to the source and runs the migration itself, taking the DataPump export of an Oracle database or the backups of a SQL Server server. dba (No): you run an Oracle migration step by step, or take a SQL Server server's backups with the commands MAT gives you.",
  );

export const WorkerPlacementSchema = z
  .enum(['option-a', 'option-b', 'option-c'])
  .describe(
    'Option A: VPC-resident worker. Option B: Ephemeral worker. Option C: Out-of-VPC worker (default).',
  );

export type WorkerPlacement = z.TypeOf<typeof WorkerPlacementSchema>;

export const AWS_ACCOUNT_ID_RE = /^\d{12}$/;
/** What the pages show until a server has a target account. */
export const ACCOUNT_PLACEHOLDER = '<account>';

export function assertCommandAccountId(accountId: string): void {
  if (accountId !== ACCOUNT_PLACEHOLDER && !AWS_ACCOUNT_ID_RE.test(accountId)) {
    throw new Error(
      `MAT cannot use the account ID "${accountId}" in a command.`,
    );
  }
}

const TargetAwsAccountIdSchema = z
  .string()
  .regex(AWS_ACCOUNT_ID_RE)
  .describe(
    'Customer AWS account id the IaC is deployed into. MAT assumes the mat-migration-executor-<project> role in this account to run the automated migration steps. Not used at IaC-generation time.',
  );

/** A folder on Linux starts with "/" and takes no "\"; one on Windows starts with a drive letter or a UNC share's two backslashes, and takes no "/". */
export const SOURCE_BACKUP_FOLDER_RE =
  /^(?=.{1,200}$)(?:\/[A-Za-z0-9 _.:/()-]*|(?:[A-Za-z]:|\\\\)[A-Za-z0-9 _.:\\()-]*)$/;
export const SOURCE_BACKUP_FOLDER_RULE =
  'The source backup folder must start with / on Linux, or with a drive letter or \\\\ on Windows, and can only contain ASCII letters, digits, spaces and _ . : ( ) -, with / between its folders on Linux and \\ on Windows';

const SourceBackupFolderSchema = z
  .string()
  .trim()
  .regex(SOURCE_BACKUP_FOLDER_RE, { message: SOURCE_BACKUP_FOLDER_RULE })
  .describe(
    'SQL Server: folder on the source server the backups are written to',
  );

export const DEFAULT_LOG_BACKUP_INTERVAL_MINUTES = 5;
export const MAX_LOG_BACKUP_INTERVAL_MINUTES = 1440;
export const LOG_BACKUP_INTERVAL_RULE = `The log backup interval must be a whole number of minutes from 1 to ${MAX_LOG_BACKUP_INTERVAL_MINUTES}`;

export const LogBackupIntervalMinutesSchema = z
  .number()
  .int({ message: LOG_BACKUP_INTERVAL_RULE })
  .min(1, { message: LOG_BACKUP_INTERVAL_RULE })
  .max(MAX_LOG_BACKUP_INTERVAL_MINUTES, { message: LOG_BACKUP_INTERVAL_RULE })
  .describe(
    'SQL Server: minutes between log backups on the source, and between uploads of them to S3',
  );

// The generated VPC has six /24 subnets: public, private and isolated in each
// of two Availability Zones.
const MIN_TARGET_VPC_PREFIX_LENGTH = 16;
const MAX_TARGET_VPC_PREFIX_LENGTH = 21;
export const TARGET_VPC_CIDR_RULE = `The target VPC range must be a private IPv4 range from /${MIN_TARGET_VPC_PREFIX_LENGTH} to /${MAX_TARGET_VPC_PREFIX_LENGTH}, written as its first address, such as 10.1.0.0/16`;

export function isTargetVpcCidr(cidr: string): boolean {
  const range = parseIpv4Cidr(cidr);
  return (
    range !== undefined &&
    isPrivateIpv4Range(range) &&
    range.prefixLength >= MIN_TARGET_VPC_PREFIX_LENGTH &&
    range.prefixLength <= MAX_TARGET_VPC_PREFIX_LENGTH
  );
}

const TargetVpcCidrSchema = z
  .string()
  .trim()
  .refine(isTargetVpcCidr, { message: TARGET_VPC_CIDR_RULE })
  .describe(
    "The address range of the VPC the IaC creates for the target database. It must not overlap MAT's VPC or another database's, so MAT can reach the database over VPC peering, nor your own network, so your applications can reach it",
  );

const BACKUP_DESTINATIONS = ['source-disk', 's3'] as const;
export type BackupDestination = (typeof BACKUP_DESTINATIONS)[number];

const BackupDestinationSchema = z
  .enum(BACKUP_DESTINATIONS)
  .describe(
    'SQL Server: where the source writes its backups: a folder on its disk, which you upload with a command MAT gives you, or straight to S3 (SQL Server 2022 or later)',
  );

export const CdcReadinessSettingsSchema = z
  .object({
    lagSecondsMax: z
      .number()
      .min(0)
      .default(5)
      .describe('Max sustained CDC lag in seconds that counts as caught up'),
    lagSustainedMinutes: z
      .number()
      .min(0)
      .default(10)
      .describe('Minutes the lag must stay within the max to count as stable'),
  })
  .describe('Oracle DataPump + DMS CDC: when CDC counts as ready for cutover');

type ICdcReadinessSettings = z.TypeOf<typeof CdcReadinessSettingsSchema>;

export const NativeBackupSettingsSchema = z
  .object({
    backupTo: BackupDestinationSchema.default('source-disk'),
    sourceBackupFolder: SourceBackupFolderSchema.optional(),
    logBackupIntervalMinutes: LogBackupIntervalMinutesSchema.default(
      DEFAULT_LOG_BACKUP_INTERVAL_MINUTES,
    ),
  })
  .describe(
    'SQL Server native backup and restore: where and how often the source backs up',
  );

type INativeBackupSettings = z.TypeOf<typeof NativeBackupSettingsSchema>;

/**
 * The settings chosen per database in the configureExecutionSettings task.
 * Each database in a wave runs its own migration against its own Target, so
 * they are decided per database rather than once per migration. A strategy's
 * block is present only for a database whose strategy uses it.
 */
export const DatabaseExecutionSettingsSchema = z.object({
  executionMode: ExecutionModeSchema.default('hybrid'),
  targetAwsAccountId: TargetAwsAccountIdSchema.optional(),
  targetVpcCidr: TargetVpcCidrSchema.optional(),
  /** The range its laptop VPN gives the computer MAT runs on, chosen once. */
  clientVpnCidr: z.string().optional(),
  cdcReadiness: CdcReadinessSettingsSchema.optional(),
  nativeBackup: NativeBackupSettingsSchema.optional(),
});

export type IDatabaseExecutionSettings = z.TypeOf<
  typeof DatabaseExecutionSettingsSchema
>;

/**
 * The top-level executionMode / targetAwsAccountId / strategy fields are the
 * migration-wide values saved before settings moved to per database. They
 * remain the fallback for a database with no entry in `databases`, so a
 * migration already in flight keeps the values it was configured with.
 */
export const MigrationExecutionSettingsSchema =
  DatabaseExecutionSettingsSchema.extend({
    migrationId: z.string().uuid(),
    activityId: z
      .string()
      .optional()
      .describe(
        'Fully-qualified BPMN activity path used to scope settings to the invoking sub-workflow',
      ),
    workerPlacement: WorkerPlacementSchema.default('option-c'),
    databases: z
      .record(z.string(), DatabaseExecutionSettingsSchema)
      .optional()
      .describe(
        'Per-database settings keyed by dbIdentifier (the inventory entity id)',
      ),
    updatedAt: z.string().optional(),
  });

export type IMigrationExecutionSettings = z.TypeOf<
  typeof MigrationExecutionSettingsSchema
>;

export function cdcReadinessSettings(
  settings: Pick<IDatabaseExecutionSettings, 'cdcReadiness'> | null,
): ICdcReadinessSettings {
  return CdcReadinessSettingsSchema.parse(settings?.cdcReadiness ?? {});
}

/** MAT logs in to a server with Hybrid data migration, so takes its backups itself. */
export function backedUpByMat(
  settings: Pick<IDatabaseExecutionSettings, 'executionMode'> | null,
): boolean {
  return (settings?.executionMode ?? 'hybrid') === 'hybrid';
}

export function nativeBackupSettings(
  settings: Pick<IDatabaseExecutionSettings, 'nativeBackup'> | null,
): INativeBackupSettings {
  return NativeBackupSettingsSchema.parse(settings?.nativeBackup ?? {});
}
