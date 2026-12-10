/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { resolveMatAwsAccountId } from '../execution-runtime/mat-account.js';
import { publicProcedure } from '../init.js';
import {
  GenerateIacInputSchema,
  GenerateIacTaskStateSchema,
  GetGenerateIacFilesOutputSchema,
  GetGenerateIacFileContentInputSchema,
  GetGenerateIacFileContentOutputSchema,
  UpdateGenerateIacFileInputSchema,
  UpdateGenerateIacFileOutputSchema,
  GetGenerateIacDownloadOutputSchema,
  type IGenerateIacTaskState,
  type IGenerateIacProgressUpdate,
} from '../schema/generate-iac.js';
import { type IInventoryRecord } from '../schema/inventory.js';
import type {
  IMigrationExecutionSettings,
  WorkerPlacement,
} from '../schema/execution-settings.js';
import {
  MigrationExecutionSettingsSchema,
  nativeBackupSettings,
} from '../schema/execution-settings.js';
import type {
  MigrationDecisionOutput,
  RdsLicenseModel,
} from '../assessment-workflows/types.js';
import {
  isRdsLicenseModel,
  normalizeTargetPlatform,
} from '../assessment-workflows/types.js';
import { usesNativeBackup } from './sqlserver-execution-settings-rules.js';
import { checkTargetEngineVersionOffered } from '../assessment-workflows/oracle/target-engine-version.js';
import {
  getEngineVersion,
  toRegularEngine,
} from '../assessment-workflows/rds-client.js';
import {
  deriveInventoryScope,
  findAllLatestRecordsAcrossScopes,
  findLatestRevisionInScope,
  findRecordsAcrossScopes,
  getMigrationSettingsDir,
  loadExecutionSettings,
  loadOrCreateExternalId,
} from './inventory-io.js';
import type { SourceEngine } from '../schema/source-engine.js';
import {
  customerRunsDms,
  needsSyncStack,
  resolveEngineProfile,
  type DmsProfile,
  type DmsRunner,
  type Gp3Performance,
  type RdsIntegration,
  type SourceDbSecretProfile,
  type SyncStackCapabilities,
} from './engine-profiles.js';
import { TRPCError } from '@trpc/server';
import { promises as fs } from 'fs';
import { createWriteStream } from 'fs';
import { join, extname, resolve, normalize } from 'path';
import ejs from 'ejs';
import prettier from 'prettier';
import archiver from 'archiver';
import { createTaskStateStore } from './task-state-store.js';
import { sleep } from '../utils/sleep.js';
import {
  admittedMatVpcCidr,
  DATABASE_SUBNET_GROUP,
  freeClientVpnCidr,
  subnetGroupName,
} from './target-vpc.js';
import {
  targetConnectionOf,
  type TargetConnection,
} from './execution-settings-rules.js';
import { ORACLE_DATA_PUMP_AND_DMS } from '../assessment-workflows/types.js';
import {
  landingBucketKeyAlias,
  landingBucketName,
  s3BackupKeySecretName,
} from '../execution-runtime/landing-bucket.js';
import {
  assertProjectName,
  BACKUP_UPLOAD_ROLE_PREFIX,
  BACKUP_WRITER_USER_PREFIX,
  EXECUTOR_ROLE_PREFIX,
  fitProjectName,
  migrationStackName,
  migrationSyncStackName,
  RDS_S3_ROLE_PREFIX,
  scopedRoleName,
} from '../execution-runtime/project-scoped-names.js';
import {
  dmsSourceSecretName,
  sourceDbSecretName,
} from '../execution-runtime/source-db-secret.js';
import { targetDbSecretName } from '../execution-runtime/target-db-secret.js';
import { migrationStacksDeletionCommands } from './migration-stacks.js';
import {
  listedMigrationDatabases,
  NO_MIGRATION_DATABASES_LISTED_FOR,
} from '../execution-runtime/resolve-record.js';
import {
  CDC_TASK_CREATION_NOTE,
  cdcTaskDeletionNote,
  SYNC_STACK_CONTENTS,
} from './customer-dms.js';
import { createHash } from 'crypto';

const { ensureTasksDir, readTaskState, writeTaskState } =
  createTaskStateStore<IGenerateIacTaskState>('generate-iac');

/** How often to update progress during generation (ms) */
const PROGRESS_INTERVAL_MS = 1_000;

import {
  AdditionalStorageVolume,
  buildAdditionalVolumes,
} from '../assessment-workflows/storage-volume-planner.js';
import { DEFAULT_TARGET_SERVICE_NAME } from '../execution-runtime/target-connection.js';
import { withoutMovedOut } from '../execution-runtime/wave-roster-store.js';
import {
  projectNameClashes,
  projectNameProblem,
  recordDbIdentifierProblem,
  sanitizeProjectName,
} from '../schema/db-identifier.js';
import { TaskTokenInputSchema } from '../schema/task.js';

// ─── IaC Generation Context ─────────────────────────────────────────────────

/**
 * The CDK expression for an RDS instance's `licenseModel`.
 *
 * `rds.LicenseModel` has no BYOM member (CDK's enum predates RDS BYOM for SQL
 * Server), so BYOM is emitted as the raw CloudFormation value cast through the
 * enum type — the L2 passes it straight to the resource property.
 */
/**
 * SQL Server editions Amazon RDS offers BYOM on.
 *
 * Enterprise and Standard are what `byomPricingEdition` covers — the
 * assessment's own source for this, driven by the BYOM SKUs AWS publishes.
 * Developer belongs here too: `assessByomEligibility` recommends BYOM for a
 * non-prod Developer target without a Software Assurance check, because AWS
 * publishes the Developer engines as own-media and the licence is free. It is
 * rejected further down on a different ground (there is no deployable CDK
 * engine for it), so leaving it out of this list refused those records with the
 * wrong reason attached.
 */
const BYOM_CAPABLE_SQLSERVER_EDITIONS: readonly string[] = [
  'enterprise-edition',
  'standard-edition',
  'developer-edition',
];

/**
 * Why the recommended edition cannot be deployed on the recommended managed
 * platform, or `undefined` when it can.
 *
 * The engine a stack is built from comes from the edition, and both mappings
 * used to collapse everything outside one pair onto **Enterprise**:
 * `edition === 'standard-edition' ? sqlServerSe : sqlServerEe` for regular RDS,
 * and `? 'custom-sqlserver-se' : 'custom-sqlserver-ee'` for RDS Custom. For a
 * non-prod Developer recommendation — which the assessment makes routinely,
 * precisely because the Developer licence is free — that meant generating a
 * stack for a **paid Enterprise** database on either platform.
 *
 * Web now maps to its own regular-RDS engine. Developer maps to nothing on
 * either managed platform:
 *
 * - regular RDS: `sqlserver-dev-ee`/`-se` have no CDK L2 engine factory, and
 *   every published version is `requires-custom-engine-version` with zero
 *   orderable options (verified against live AWS);
 * - RDS Custom: `engine-profiles.customEngine` only ever returns `-se` or
 *   `-ee`. `getDeveloperEditionInstanceClasses` borrows `custom-sqlserver-*`
 *   as a *sizing* proxy for Developer, which is sound for picking an instance
 *   class — but naming it in a generated stack deploys that edition's engine,
 *   which is the Enterprise substitution all over again.
 *
 * Which engine a deployable RDS Custom Developer stack should name is an open
 * question for the SQL Server specialist (`custom-sqlserver-dev` has been
 * suggested; it does not appear in this account's `DescribeDBEngineVersions`).
 * Until that is settled, refusing is visible and has a way forward; quietly
 * generating an Enterprise engine is neither.
 *
 * EC2 is deliberately exempt: the database is installed by the customer, so the
 * stack names no engine and Developer is a perfectly ordinary target there.
 */
function unsupportedRdsEdition(
  sourceEngine: SourceEngine,
  target: IacGenerationContext['target'],
  edition: string,
): string | undefined {
  if (sourceEngine !== 'sqlserver' || target === 'ec2') return undefined;
  if (edition === 'developer-edition') {
    const platform = target === 'rds' ? 'Amazon RDS' : 'RDS Custom';
    return `SQL Server Developer Edition has no deployable ${platform} engine to generate against (regular RDS: \`sqlserver-dev-*\` is CEV-gated with no CDK L2 factory; RDS Custom: the custom engine name for Developer is unconfirmed, and \`custom-sqlserver-ee\` would deploy Enterprise) — deploy Developer on EC2, or override the recommended edition to Standard or Enterprise`;
  }
  return undefined;
}

/**
 * Why a (engine, platform, license model) triple cannot be deployed, or
 * `undefined` when it can.
 *
 * `RdsLicenseModel` is engine-agnostic by design — `types.ts` says
 * engine-specific callers must narrow it — and IaC generation is the last place
 * to do so before the value becomes a CloudFormation property. RDS Custom is
 * excluded: its stack template does not take a license model (the media type is
 * a property of the engine it is created from).
 */
function unsupportedEngineLicenseModel(
  sourceEngine: SourceEngine,
  target: IacGenerationContext['target'],
  licenseModel: RdsLicenseModel,
  edition: IacGenerationContext['edition'],
): string | undefined {
  if (target !== 'rds') return undefined;
  if (sourceEngine === 'sqlserver' && licenseModel === 'byol') {
    return 'Amazon RDS for SQL Server does not offer BYOL — use License Included (li) or Bring Your Own Media (byom)';
  }
  if (sourceEngine !== 'sqlserver' && licenseModel === 'byom') {
    return `Amazon RDS for ${sourceEngine === 'oracle' ? 'Oracle' : sourceEngine} does not offer BYOM — use License Included (li) or BYOL (byol)`;
  }
  // Oracle License Included is a Standard Edition 2 offering. The engine the
  // stack is built from comes from `edition`, so Enterprise + License Included
  // emits an `oracleEe` engine with LICENSE_INCLUDED — rejected at deploy.
  if (
    sourceEngine === 'oracle' &&
    licenseModel === 'li' &&
    edition !== 'standard-edition'
  ) {
    return 'Amazon RDS for Oracle offers License Included on Standard Edition 2 only — use BYOL (byol) for an Enterprise Edition target, or recommend Standard Edition';
  }
  // The SQL Server mirror of the same rule: RDS offers BYOM on Enterprise and
  // Standard only (the assessment knows this too — `byomPricingEdition`
  // reports no BYOM edition for anything else, and AWS publishes BYOM SKUs for
  // those two editions alone). An overridden Web-edition recommendation would
  // otherwise emit a BYOM stack AWS does not sell.
  if (
    sourceEngine === 'sqlserver' &&
    licenseModel === 'byom' &&
    !BYOM_CAPABLE_SQLSERVER_EDITIONS.includes(edition)
  ) {
    return `Amazon RDS for SQL Server offers Bring Your Own Media on Enterprise, Standard and Developer editions only (target edition is ${edition}) — use License Included (li), or recommend Enterprise or Standard`;
  }
  return undefined;
}

/**
 * License model to assume when the record names a platform but no license model
 * — a platform-only `recTargetPlatform` with `recLicenseModel` absent or
 * cleared, or no recommendation at all.
 *
 * Engine-aware on purpose. The engine-agnostic default from
 * `normalizeTargetPlatform` is License Included, which RDS for Oracle offers
 * only on Standard Edition 2; BYOL is the one Oracle model that is always
 * available. SQL Server is the mirror image: it has no BYOL at all, so License
 * Included is the only safe assumption there. EC2 is BYOL for both, being
 * self-managed.
 */
function engineDefaultLicenseModel(
  sourceEngine: SourceEngine,
  target: IacGenerationContext['target'],
): RdsLicenseModel {
  if (target === 'ec2') return 'byol';
  return sourceEngine === 'sqlserver' ? 'li' : 'byol';
}

/**
 * Human-readable license-model name for prose (the generated README).
 *
 * Separate from `cdkLicenseModelExpression`, which emits TypeScript: rendering
 * that expression into the README printed raw code with HTML-escaped quotes
 * where a licence name belonged.
 */
function licenseModelLabel(licenseModel: RdsLicenseModel): string {
  switch (licenseModel) {
    case 'li':
      return 'License Included';
    case 'byom':
      return 'Bring Your Own Media';
    case 'byol':
      return 'Bring Your Own License';
    default: {
      const unreachable: never = licenseModel;
      throw new Error(`Unsupported license model: ${String(unreachable)}`);
    }
  }
}

/**
 * Exported so `generate-iac-license-cast.test.ts` can type-check what this
 * actually emits. That test used to type-check string literals copied from
 * here, which proved the *shape* was legal TypeScript without proving this
 * function still produced it.
 */
export function cdkLicenseModelExpression(
  licenseModel: RdsLicenseModel,
): string {
  switch (licenseModel) {
    case 'li':
      return 'rds.LicenseModel.LICENSE_INCLUDED';
    case 'byom':
      return "'bring-your-own-media' as rds.LicenseModel";
    case 'byol':
      return 'rds.LicenseModel.BRING_YOUR_OWN_LICENSE';
    default: {
      // Exhaustive rather than defaulting to BYOL: silently emitting a license
      // model the caller did not ask for produces a stack that deploys the
      // wrong licence (or, for SQL Server, fails in CloudFormation).
      const unreachable: never = licenseModel;
      throw new Error(`Unsupported license model: ${String(unreachable)}`);
    }
  }
}

/** The database stack's name. `target` is platform-only since the
 * platform/license split, so it is the suffix as-is: the licence no longer
 * forms part of the stack name (`rds-li` / `rds-byol` both used to collapse
 * to `rds` here). */
function databaseStackName(
  projectName: string,
  target: IacGenerationContext['target'],
): string {
  assertProjectName(projectName, 'the database stack name');
  return `${projectName}-${target}`;
}

/** The project's stacks, and what deletes its migration stacks at Clean up. */
export function stackLayout(
  projectName: string,
  region: string,
  target: IacGenerationContext['target'],
  capabilities: SyncStackCapabilities,
): Pick<
  IacGenerationContext,
  | 'migrationStackName'
  | 'migrationSyncStackName'
  | 'databaseStackName'
  | 'needsEgressSubnets'
  | 'needsSyncStack'
  | 'cleanUpCommands'
> {
  const withSyncStack = needsSyncStack(capabilities);
  return {
    migrationStackName: migrationStackName(projectName),
    migrationSyncStackName: migrationSyncStackName(projectName),
    databaseStackName: databaseStackName(projectName, target),
    needsEgressSubnets: withSyncStack || target === 'ec2',
    needsSyncStack: withSyncStack,
    cleanUpCommands: migrationStacksDeletionCommands(projectName, region, {
      withSyncStack,
    }),
  };
}

interface IacGenerationContext {
  projectName: string;
  dbIdentifier: string;
  /** The DMS Source endpoint's `databaseName`: the record's
   * `sourceServiceName`, falling back to `dbIdentifier`. */
  sourceServiceName: string;
  /** The Source is a CDB (`pdbCount > 0`), so the DMS Source endpoint reads
   * redo with Binary Reader: LogMiner is not supported for a PDB. */
  sourceIsCdb: boolean;
  region: string;
  sourceEngine: SourceEngine;
  engineLabel: string;
  target: 'ec2' | 'rds-custom' | 'rds';
  migrationStackName: string;
  migrationSyncStackName: string;
  databaseStackName: string;
  targetVersion: number;
  customEngine: string;
  dbPort: number;
  vpcCidr: string;
  /** Admitted to the database's port: MAT reaches it over VPC peering. */
  matVpcCidr?: string;
  targetConnection: TargetConnection;
  /** The subnet group the database sits in, which the peering commands route from. */
  databaseSubnetGroup: string;
  /** The range the laptop VPN gives its clients unless the deploy names one. */
  clientVpnCidr: string;
  dms?: DmsProfile;
  dmsSourceSecretName: string;
  /** Set where the customer runs DMS: the databases given endpoints, and what the README says. */
  customerDms?: {
    /** Each gets a source and a target endpoint, whose logical IDs end in `logicalIdSuffix`. */
    endpointDatabases: { databaseName: string; logicalIdSuffix: string }[];
    stackContents: string;
    cdcTaskCreationNote: string;
    cdcTaskDeletionNote: string;
  };
  isUpgradeRequired: boolean;
  instanceType: string;
  /** {@link instanceType} without its `db.` prefix, as `ec2.InstanceType` takes it. */
  ec2InstanceType: string;
  storageType: 'gp3' | 'io2';
  totalStorageGiB: number;
  primaryStorageGiB: number;
  /** Storage autoscaling's threshold for the primary volume; unset leaves it off. */
  maxAllocatedStorageGiB?: number;
  primaryIops?: number;
  primaryThroughputMBps?: number;
  additionalVolumes: AdditionalStorageVolume[];
  vCPU: number;
  memoryGiB: number;
  edition: 'enterprise-edition' | 'standard-edition';
  cdkEngine: string;
  /**
   * The CDK expression rendered for the RDS instance's `licenseModel`.
   *
   * A full expression rather than an enum member name because SQL Server BYOM
   * has no `rds.LicenseModel` member: CDK's enum predates it, so the raw
   * CloudFormation value is cast through the enum type instead. Only for
   * generated *code* — prose uses `licenseModelLabel`.
   */
  licenseModel: string;
  /** Human-readable license-model name, for the generated README. */
  licenseModelLabel: string;
  /**
   * The Target RDS service name MAT's connect strings use, emitted as the RDS
   * stack's `DatabaseName` Output. rds-stack leaves CDK's `databaseName` unset
   * (DBName is replace-on-change), so this is RDS for Oracle's own default
   * rather than anything MAT chooses — and emphatically not the Source
   * database/PDB name in `dbIdentifier`, which names no service on the Target.
   */
  targetServiceName: string;
  multiAz: boolean;
  readReplica: boolean;
  migrationStrategy: MigrationDecisionOutput;
  dmsRunBy?: DmsRunner;
  needsGoldenGate: boolean;
  needsStagingEc2: boolean;
  /** Derived: something sits in subnets with internet egress, which then need
   * a public subnet and a NAT gateway. */
  needsEgressSubnets: boolean;
  /** Derived: the migration needs resources that are created after the
   * database, in `<projectName>-migration-sync`. */
  needsSyncStack: boolean;
  /** Derived: what deletes the migration's stacks at Clean up. */
  cleanUpCommands: string;

  // ─── Data migration ─────────────────────────────────────────────────────────
  migrationId: string;
  /** This database's Hybrid data migration: with Yes, MAT logs in to the
   * source to export or back it up. */
  executionMode: 'dba' | 'hybrid';
  /** Migration-wide placement of the MAT worker: in the VPC or outside it. */
  workerPlacement: WorkerPlacement;
  /** Per-project nonce for the migration executor role's trust policy.
   * Keyed on projectName, not migrationId: the role name is keyed on
   * projectName too, so a second migration of the same database must reuse the
   * value the already-deployed role trusts. */
  externalId: string;
  /** MAT's own AWS account id, used as the AssumeRole principal. */
  matAwsAccountId: string;
  /** Physical name of the role MAT assumes cross-account, computed by
   * `scopedRoleName` so generation and runtime cannot drift. Templates must use
   * this value verbatim rather than rebuilding it from `projectName`. */
  executorRoleName: string;
  /** The CDC task's `ResourceIdentifier`, from `dmsTaskResourceIdentifier`:
   * at most 31 characters, which `<projectName>-cdc-only` can exceed. */
  dmsTaskResourceIdentifier: string;
  /** Physical name of the role the customer assumes to upload SQL Server backups. */
  backupUploadRoleName: string;
  /** Derived: RDS restores the server's own native backups from the landing bucket. */
  usesNativeBackup: boolean;
  /** Derived: the backups are uploaded from the source's disk, with the upload role. */
  needsBackupUploadRole: boolean;
  /** Derived: SQL Server 2022+ backs up straight to the bucket, with an access key. */
  backupToS3: boolean;
  /** Physical name of the role RDS reads the landing bucket with. */
  rdsS3RoleName: string;
  /** Physical name of the IAM user whose access key SQL Server backs up with. */
  backupWriterUserName: string;
  /** Rendered inside a template literal, where `this.account` is the deploying stack's. */
  landingBucketName: string;
  landingBucketKeyAlias: string;
  sourceDbSecretName: string;
  targetDbSecretName: string;
  s3BackupKeySecretName: string;
  /** Set when the target region offers no RDS engine version for the
   * recommended major version. */
  ruMismatchWarning?: string;

  /** What RDS restores the data from: DataPump files or SQL Server backups. */
  rdsIntegration: RdsIntegration;
  /** Derived: MAT connects to the source with `sourceDbSecretName`. */
  needsSourceDbSecret: boolean;
  sourceDbSecret: SourceDbSecretProfile;
  /** Derived: Worker Option A/B run inside the customer VPC; Option C does not. */
  needsVpcWorker: boolean;
  /** Derived: Worker Option B is an ephemeral task, not a long-running service. */
  workerEphemeral: boolean;
  /**
   * Whether the migration stack also ensures DMS's two fixed-name,
   * account-level prerequisite roles, `dms-vpc-role` and
   * `dms-cloudwatch-logs-role`.
   *
   * Both are hard requirements — without `dms-vpc-role` the
   * ReplicationSubnetGroup fails to create and the stack rolls back, and
   * without `dms-cloudwatch-logs-role` `EnableLogging: true` produces no logs
   * at all, so a FATAL task failure has no diagnostic trace anywhere. Neither
   * is created by CloudFormation/CDK on its own; the DMS *console* creates them
   * on first interactive use, which is why an account that has only ever driven
   * DMS through IaC does not have them.
   *
   * AWS fixes the names, making them account-global, so the stack ensures them
   * rather than owning them (a custom resource that creates each role when it
   * is absent, attaches its managed policy either way, and never deletes it):
   * owning them made a second DataPump + DMS project in the same account, or an
   * account that had used DMS from the console, fail with `already exists`.
   * The `MAT_SKIP_DMS_ACCOUNT_ROLES` env var turns this off for accounts where
   * the stack must not touch IAM roles at all (an SCP forbids it, or the roles
   * are managed elsewhere); the roles then have to be in place beforehand.
   */
  createDmsAccountRoles: boolean;
  /**
   * Application schemas in scope for the migration, used to build the DMS
   * replication task's selection rules — one rule per schema instead of
   * `schema-name: '%'`.
   *
   * The wildcard sweeps in SYS / SYSTEM / RDSADMIN and every other dictionary
   * schema, which costs replication-instance work, produces continuous errors
   * on objects that should never replicate, and fails the task outright the
   * moment a table without a primary key is included (CDC needs one to
   * identify rows). Only populated where MAT runs DMS: no other path has MAT's DMS task.
   */
  migrationSchemas: string[];
}

async function updateProgress(token: string, progress: number): Promise<void> {
  const state = await readTaskState(token);
  state.progress = progress;
  await writeTaskState(token, state);
}

// ─── Inventory Helpers ───────────────────────────────────────────────────────

interface InventoryData {
  revisionId: string;
  records: IInventoryRecord[];
  uploadedAt?: string;
}

async function findLatestRevision(
  migrationId: string,
  scope: string | undefined,
): Promise<InventoryData> {
  const latest = await findLatestRevisionInScope(migrationId, scope);
  if (!latest) {
    throw new Error(
      `No inventory revisions found for migration ${migrationId} in scope ${scope ?? '(root)'}`,
    );
  }
  return latest;
}

// ─── Generation Helpers ──────────────────────────────────────────────────────

// Defined beside the identifier rules, which check uniqueness on it; kept
// importable from here for its callers across the runtime.
export { sanitizeProjectName };

/** The target's major version: the assessment's, else the source's. */
export function resolveTargetVersion(record: IInventoryRecord): number {
  return (
    record.recTargetVersion ||
    parseInt(record.dbEngineVersion) ||
    resolveEngineProfile(record.sourceEngine).profile.defaults.targetVersion
  );
}

/** DMS caps a ResourceIdentifier at 31 characters: letters, digits and
 * hyphens, starting with a letter, with no trailing or doubled hyphen. */
const DMS_RESOURCE_IDENTIFIER_MAX_LENGTH = 31;
const DMS_TASK_SUFFIX = '-cdc-only';

/**
 * The CDC task's `ResourceIdentifier`: `<projectName>-cdc-only`, or, when that
 * is over 31 characters, the head of the projectName with a hash of the whole
 * of it, the way {@link scopedRoleName} cuts a role name. Names that fit are
 * left as they were, since changing the identifier replaces the task and
 * discards its CDC checkpoint. Nothing at run time rebuilds this name: AB3 and
 * AF1 read the task's ARN from the stack output and its ID from that ARN.
 * The projectName starts with a letter and has no doubled hyphen, which
 * IaC generation checks ({@link projectNameProblem}) and sanitizeProjectName
 * guarantees.
 */
export function dmsTaskResourceIdentifier(projectName: string): string {
  return (
    fitProjectName(
      projectName,
      DMS_RESOURCE_IDENTIFIER_MAX_LENGTH - DMS_TASK_SUFFIX.length,
      "the CDC task's ResourceIdentifier",
    ) + DMS_TASK_SUFFIX
  );
}

/**
 * RDS rejects a value outside these at deploy time rather than adjusting it.
 * docs.aws.amazon.com/AmazonRDS/latest/UserGuide/CHAP_Storage.html
 */
const IO2_MIN_IOPS = 1000;
const GP3_MAX_THROUGHPUT_MIBPS_PER_IOPS = 0.25;
const GP3_MAX_IOPS_PER_GIB = 500;

/**
 * gp3 performance beyond what RDS provisions on its own, which is nothing to
 * set. RDS takes IOPS and throughput only together.
 */
function gp3Performance(
  { baseline, max, minIopsPerGiB }: Gp3Performance,
  storageGiB: number,
  iops: number | undefined,
  throughputMiBps: number | undefined,
): { iops?: number; throughputMiBps?: number } {
  const iopsForSize = Math.ceil(storageGiB * minIopsPerGiB);
  if (
    !max ||
    ((iops ?? 0) <= baseline.iops &&
      (throughputMiBps ?? 0) <= baseline.throughputMiBps &&
      iopsForSize <= baseline.iops)
  ) {
    return {};
  }
  const throughput = Math.min(
    Math.max(throughputMiBps ?? 0, baseline.throughputMiBps),
    max.throughputMiBps,
  );
  return {
    iops: Math.min(
      Math.max(
        iops ?? 0,
        baseline.iops,
        iopsForSize,
        Math.ceil(throughput / GP3_MAX_THROUGHPUT_MIBPS_PER_IOPS),
      ),
      max.iops,
      storageGiB * GP3_MAX_IOPS_PER_GIB,
    ),
    throughputMiBps: throughput,
  };
}

/** Raises `value` to `minimum`; leaves `undefined` alone (absent means "let RDS
 * apply its own default", which is not the same as "provision the floor"). */
function clampToStorageMinimum(
  value: number | undefined,
  minimum: number,
): number | undefined {
  if (value === undefined) return undefined;
  return Math.max(value, minimum);
}

/**
 * An RDS instance class such as `db.r5.large` or `db.r5.xlarge.tpc2.mem2x`.
 * The generated stacks pass it whole to `new ec2.InstanceType(...)`: building
 * it from CDK's InstanceClass and InstanceSize enums dropped the
 * `.tpc2.mem2x` of an optimized-CPU class, creating an instance with half the
 * memory the recommendation sized, and turned any size missing from the
 * lookup into LARGE. It is rendered into the stack's source, so it must be a
 * plain class name.
 */
const RDS_INSTANCE_CLASS_RE = /^db\.[a-z0-9]+(?:\.[a-z0-9-]+)+$/;

function rdsInstanceClassOf(
  dbIdentifier: string,
  instanceType: string,
): string {
  if (!RDS_INSTANCE_CLASS_RE.test(instanceType)) {
    throw new Error(
      `The recommended instance type of ${dbIdentifier}, '${instanceType}', is not an RDS instance class such as db.r5.large. ` +
        'Correct it in Review recommended migration and generate the IaC again.',
    );
  }
  return instanceType;
}

/**
 * How far storage autoscaling may grow the primary volume, as a multiple of
 * what is allocated. The recommendation sizes the Target from the inventory's
 * Storage Used, which can be stale, and the DataPump Import holds the whole
 * dump in DATA_PUMP_DIR on top of the data it loads: a dump larger than the
 * free space fills the instance (storage-full) mid-Import.
 */
export const STORAGE_AUTOSCALING_FACTOR = 2;

/**
 * The autoscaling threshold for the primary volume, or undefined to leave
 * autoscaling off. Only for gp3: on io2 RDS also requires the IOPS to stay
 * within a ratio of the threshold, which a doubled threshold can break, and a
 * stack that fails to deploy is worse than one that does not autoscale. RDS
 * refuses a threshold under 10% above the allocated storage.
 */
export function storageAutoscalingThreshold(
  storageType: 'gp3' | 'io2',
  allocatedGiB: number,
  engineMaxGiB: number,
): number | undefined {
  if (storageType !== 'gp3') return undefined;
  const threshold = Math.min(
    allocatedGiB * STORAGE_AUTOSCALING_FACTOR,
    engineMaxGiB,
  );
  return threshold >= Math.ceil(allocatedGiB * 1.1) ? threshold : undefined;
}

export interface RuInfo {
  /** Resolved RU-precision engine version string, if the target major
   * version is offered in the region (undefined otherwise). */
  resolvedEngineVersion?: string;
  /** Set when the target region offers no engine version for the
   * recommended major version. */
  mismatchWarning?: string;
}

export function buildIacGenerationContext(
  record: IInventoryRecord,
  migrationId: string,
  settings: IMigrationExecutionSettings,
  externalId: string,
  matAwsAccountId: string,
  ruInfo?: RuInfo,
): IacGenerationContext {
  const { engine: sourceEngine, profile } = resolveEngineProfile(
    record.sourceEngine,
  );

  // Use the rec* (recommendation) fields populated by the assessment pipeline
  const instanceType = rdsInstanceClassOf(
    record.dbIdentifier,
    record.recInstanceType || 'db.r5.large',
  );
  // `recTargetPlatform` is platform-only, but records assessed before the
  // platform/license split still carry combined values (`rds-li`, `rds-byom`,
  // …), so normalize and take the license model from `recLicenseModel` when the
  // assessment supplied one.
  // An unrecognised value must fail here rather than be coerced: silently
  // treating it as RDS + BYOL generates a stack for a combination the engine
  // never recommended (and, for SQL Server, one RDS does not support), which
  // then fails at CloudFormation deploy time instead of at generation.
  if (
    record.recTargetPlatform &&
    normalizeTargetPlatform(record.recTargetPlatform) === undefined
  ) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message:
        `Unrecognised recommended target platform "${record.recTargetPlatform}" for ` +
        `${record.dbIdentifier}. Expected one of: rds, rds-custom, ec2.`,
    });
  }
  // With no recommendation at all, default per engine rather than to RDS+BYOL
  // for everything: RDS for SQL Server has no BYOL, so that default produced a
  // stack that synthesised and then failed in CloudFormation.
  const normalizedTarget = normalizeTargetPlatform(
    record.recTargetPlatform || '',
  ) ?? {
    target: 'rds' as const,
    licenseModel: engineDefaultLicenseModel(sourceEngine, 'rds'),
  };
  const target = normalizedTarget.target;
  // `recLicenseModel` is free text in the record. A present-but-invalid value
  // must fail here rather than fall through `cdkLicenseModelExpression` to
  // BYOL — for SQL Server that is a license model RDS does not support, so the
  // stack would synthesise cleanly and then fail at CloudFormation deploy time.
  // An empty string counts as absent (a cleared edit), which is why this is not
  // a plain `??`.
  if (record.recLicenseModel && !isRdsLicenseModel(record.recLicenseModel)) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message:
        `Unrecognised recommended license model "${record.recLicenseModel}" for ` +
        `${record.dbIdentifier}. Expected one of: li, byom, byol.`,
    });
  }
  // `normalizeTargetPlatform` is engine-agnostic: for a platform-only value it
  // reports License Included as a *default*, which is wrong for Oracle (RDS for
  // Oracle offers it on Standard Edition 2 only, and `edition` below defaults to
  // Enterprise). A legacy combined value, by contrast, states its license model
  // and is taken as read — `rds-byol` means BYOL. The two are distinguished by
  // whether the stored value is the platform alone.
  const platformOnlyTarget =
    !record.recTargetPlatform ||
    record.recTargetPlatform === normalizedTarget.target;
  const licenseModel: RdsLicenseModel = isRdsLicenseModel(
    record.recLicenseModel,
  )
    ? record.recLicenseModel
    : platformOnlyTarget
      ? engineDefaultLicenseModel(sourceEngine, target)
      : normalizedTarget.licenseModel;

  const edition = (record.recEdition ||
    'enterprise-edition') as IacGenerationContext['edition'];

  // A license model that is individually valid can still be invalid *for this
  // engine, platform and edition*, and `isRdsLicenseModel` cannot see any of
  // that. Emitting the wrong one synthesises a stack that CloudFormation then
  // rejects, so reject it here — the last point before the value becomes a
  // resource property.
  const unsupportedLicenseModel = unsupportedEngineLicenseModel(
    sourceEngine,
    target,
    licenseModel,
    edition,
  );
  if (unsupportedLicenseModel) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: `${unsupportedLicenseModel} (database ${record.dbIdentifier}).`,
    });
  }

  // Same reasoning one step earlier: the edition itself decides which engine
  // the stack is built from, and not every recommended edition has one.
  const unsupportedEdition = unsupportedRdsEdition(
    sourceEngine,
    target,
    edition,
  );
  if (unsupportedEdition) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: `${unsupportedEdition} (database ${record.dbIdentifier}).`,
    });
  }
  // Via the helper, not inline: `sqlserver-guidance-wave.ts` resolves the
  // target version the same way, and two copies of the fallback chain can
  // drift — the generated stack naming one major version while the wave
  // guidance names another.
  const targetVersion = resolveTargetVersion(record);
  const migrationStrategy = (record.recMigrationStrategy ||
    profile.defaults
      .migrationStrategy) as IacGenerationContext['migrationStrategy'];
  const capabilities = profile.capabilities(migrationStrategy);
  const { dmsRunBy } = capabilities;
  if (dmsRunBy && !profile.dms?.runners.includes(dmsRunBy)) {
    throw new Error(
      `${record.dbIdentifier}'s migration strategy, ${migrationStrategy}, needs DMS that ${dmsRunBy === 'mat' ? 'MAT runs' : 'you run'}, which Generate IaC doesn't build for ${profile.label}.`,
    );
  }
  const matRunsDms = dmsRunBy === 'mat';

  const { rdsIntegration } = profile;
  const { executionMode, workerPlacement } = settings;

  const storageType: 'gp3' | 'io2' =
    record.recStorageType === 'io2' ? 'io2' : 'gp3';
  const totalVolumes = record.recStorageVolumeCount ?? 1;
  // RDS allocates whole GiB. The assessment's per-volume size already is one,
  // but the inventory's Storage Allocated it falls back on is a decimal, which
  // rendered as a fractional allocatedStorage that CloudFormation rejects.
  const primaryStorageGiB = Math.ceil(
    (record.recStoragePerVolumeGiB ?? record.storageAllocatedGb) || 100,
  );
  const maxAllocatedStorageGiB = storageAutoscalingThreshold(
    storageType,
    primaryStorageGiB,
    profile.maxAutoscaledStorageGiB,
  );
  const totalIops = record.recStorageIOPS ?? 0;
  const totalThroughputMBps = record.recStorageThroughputMiBps ?? 0;
  // The recommendation describes the Source's measured load; the IaC sets
  // what RDS provisions. A throughput of 2.4333 MiB/s once rendered as
  // `storageThroughput: 3`, which CloudFormation rejects.
  const perVolumeIops =
    totalIops > 0 ? Math.ceil(totalIops / totalVolumes) : undefined;
  const perVolumeThroughputMiBps =
    totalThroughputMBps > 0
      ? Math.ceil(totalThroughputMBps / totalVolumes)
      : undefined;
  const { iops: primaryIops, throughputMiBps: primaryThroughputMBps } =
    storageType === 'gp3'
      ? gp3Performance(
          profile.gp3(primaryStorageGiB),
          primaryStorageGiB,
          perVolumeIops,
          perVolumeThroughputMiBps,
        )
      : {
          iops: clampToStorageMinimum(perVolumeIops, IO2_MIN_IOPS),
          throughputMiBps: undefined,
        };
  const additionalVolumes = buildAdditionalVolumes({
    totalVolumes,
    perVolumeGiB: primaryStorageGiB,
    storageType,
    perVolumeIops: primaryIops,
    perVolumeThroughputMiBps: primaryThroughputMBps,
  });

  const projectName = sanitizeProjectName(record.dbIdentifier);
  const targetConnection = targetConnectionOf(record);
  const vpcCidr = requiredTargetVpcCidr(settings, record.dbIdentifier);
  const restoresNativeBackups = rdsIntegration === 'sqlserver-backup-restore';
  const backupToS3 =
    restoresNativeBackups && nativeBackupSettings(settings).backupTo === 's3';

  return {
    projectName,
    executorRoleName: scopedRoleName(EXECUTOR_ROLE_PREFIX, projectName),
    dmsTaskResourceIdentifier: dmsTaskResourceIdentifier(projectName),
    backupUploadRoleName: scopedRoleName(
      BACKUP_UPLOAD_ROLE_PREFIX,
      projectName,
    ),
    usesNativeBackup: usesNativeBackup(record),
    needsBackupUploadRole: restoresNativeBackups && !backupToS3,
    backupToS3,
    backupWriterUserName: scopedRoleName(
      BACKUP_WRITER_USER_PREFIX,
      projectName,
    ),
    rdsS3RoleName: scopedRoleName(RDS_S3_ROLE_PREFIX, projectName),
    landingBucketName: landingBucketName(projectName, '${this.account}'),
    landingBucketKeyAlias: landingBucketKeyAlias(projectName),
    sourceDbSecretName: sourceDbSecretName(projectName),
    targetDbSecretName: targetDbSecretName(projectName),
    s3BackupKeySecretName: s3BackupKeySecretName(projectName),
    dbIdentifier: record.dbIdentifier,
    sourceServiceName: record.sourceServiceName?.trim() || record.dbIdentifier,
    sourceIsCdb: (record.pdbCount ?? 0) > 0,
    // The same field every execution task reads the Target's region from
    // (import-to-rds, dms-cdc, oracle-deploy-check, …), so the stacks land where MAT
    // later looks for them.
    region: record.targetAWSRegion,
    sourceEngine,
    engineLabel: profile.label,
    target,
    ...stackLayout(projectName, record.targetAWSRegion, target, capabilities),
    targetVersion,
    customEngine: profile.cdk.customEngine(edition),
    dbPort: profile.dbPort,
    vpcCidr,
    matVpcCidr: admittedMatVpcCidr(targetConnection),
    targetConnection,
    databaseSubnetGroup: subnetGroupName(DATABASE_SUBNET_GROUP),
    clientVpnCidr: settings.clientVpnCidr ?? freeClientVpnCidr([vpcCidr]),
    dms: profile.dms,
    dmsSourceSecretName: dmsSourceSecretName(projectName),
    customerDms: customerRunsDms(capabilities)
      ? {
          endpointDatabases: dmsEndpointDatabasesOf(record),
          stackContents: SYNC_STACK_CONTENTS,
          cdcTaskCreationNote: CDC_TASK_CREATION_NOTE,
          cdcTaskDeletionNote: cdcTaskDeletionNote(projectName),
        }
      : undefined,
    isUpgradeRequired: record.recIsUpgradeRequired || false,
    instanceType,
    ec2InstanceType: instanceType.slice('db.'.length),
    storageType,
    totalStorageGiB: primaryStorageGiB * totalVolumes,
    primaryStorageGiB,
    maxAllocatedStorageGiB,
    primaryIops,
    primaryThroughputMBps,
    additionalVolumes,
    vCPU: record.recInstanceVcpu || record.clusterVcpuCount || 4,
    memoryGiB: record.recInstanceMemoryGib || record.clusterTotalMemoryGb || 32,
    edition,
    cdkEngine: profile.cdk.engine(edition, targetVersion),
    licenseModel: cdkLicenseModelExpression(licenseModel),
    licenseModelLabel: licenseModelLabel(licenseModel),
    targetServiceName: DEFAULT_TARGET_SERVICE_NAME,
    // The Assessment's decision, which the pricing estimate is also built on —
    // not the Source's `haSetup`, which the Collector writes as 'None' (never
    // the lowercase 'none' this used to compare against), so every Target came
    // out Multi-AZ regardless of what was assessed and priced.
    multiAz: record.recRequireMultiAZ ?? record.requireMultiAZ ?? false,
    readReplica: record.isReadReplicaRequired || false,
    migrationStrategy,
    dmsRunBy,
    needsGoldenGate: capabilities.needsGoldenGate,
    needsStagingEc2: capabilities.needsStagingEc2,
    migrationId,
    executionMode,
    workerPlacement,
    externalId,
    matAwsAccountId,
    ruMismatchWarning: ruInfo?.mismatchWarning,
    rdsIntegration,
    needsSourceDbSecret:
      executionMode === 'hybrid' && capabilities.usesSourceDbSecret,
    sourceDbSecret: profile.sourceDbSecret,
    needsVpcWorker: matRunsDms && workerPlacement !== 'option-c',
    workerEphemeral: matRunsDms && workerPlacement === 'option-b',
    createDmsAccountRoles:
      dmsRunBy !== undefined &&
      process.env.MAT_SKIP_DMS_ACCOUNT_ROLES !== 'true',
    migrationSchemas: matRunsDms
      ? validateMigrationSchemas(record.migrationSchemas, record.dbIdentifier)
      : [],
  };
}

const MAX_DMS_ENDPOINTS_PER_REPLICATION_INSTANCE = 100;
/** A source and a target endpoint for each database. */
const MAX_DMS_ENDPOINT_DATABASES =
  MAX_DMS_ENDPOINTS_PER_REPLICATION_INSTANCE / 2;

function dmsEndpointDatabasesOf(
  record: IInventoryRecord,
): NonNullable<IacGenerationContext['customerDms']>['endpointDatabases'] {
  const databaseNames = [...new Set(listedMigrationDatabases(record))];
  if (databaseNames.length === 0) {
    throw new Error(
      `${NO_MIGRATION_DATABASES_LISTED_FOR} ${record.dbIdentifier}.`,
    );
  }
  if (databaseNames.length > MAX_DMS_ENDPOINT_DATABASES) {
    throw new Error(
      `${record.dbIdentifier} lists ${databaseNames.length} Migration Databases, but its DMS endpoints fit at most ${MAX_DMS_ENDPOINT_DATABASES}: a DMS replication instance has at most ${MAX_DMS_ENDPOINTS_PER_REPLICATION_INSTANCE} endpoints, a source and a target for each database. To migrate it with DMS, list at most ${MAX_DMS_ENDPOINT_DATABASES} of its databases in a new migration's inventory.`,
    );
  }
  return databaseNames.map((databaseName) => ({
    databaseName,
    logicalIdSuffix:
      databaseName.replace(/[^A-Za-z0-9]/g, '') +
      createHash('sha256').update(databaseName).digest('hex').slice(0, 8),
  }));
}

function requiredTargetVpcCidr(
  settings: IMigrationExecutionSettings,
  dbIdentifier: string,
): string {
  if (!settings.targetVpcCidr) {
    throw new Error(
      `${dbIdentifier} has no target VPC range. Set it in Data Migration Settings.`,
    );
  }
  return settings.targetVpcCidr;
}

/** Plain Oracle identifier — same rule the DataPump SCHEMA_EXPR filter and the
 * data validation queries apply (datapump-plsql-templates.ts,
 * data-validation-plsql-templates.ts). */
const ORACLE_IDENTIFIER_RE = /^[A-Za-z][A-Za-z0-9_$#]*$/;

/**
 * migrationSchemas is operator-editable (Review Inventory / CSV) and is
 * interpolated straight into the generated DMS `tableMappings` JSON, so it is
 * validated rather than trusted.
 *
 * Empty is an error, not a silent wildcard: with `schema-name: '%'` a task
 * quietly replicates the whole dictionary, and looks like it is working right
 * up until it fails on an object without a primary key.
 */
function validateMigrationSchemas(
  schemas: string[] | undefined,
  dbIdentifier: string,
): string[] {
  const list = schemas ?? [];
  if (list.length === 0) {
    throw new Error(
      `No migrationSchemas recorded for database ${dbIdentifier}, but this migration uses DMS. ` +
        `The DMS replication task's selection rules are built from this list; without it the task would have to ` +
        `replicate every schema on the source, including SYS/SYSTEM/RDSADMIN. ` +
        `Set the migration schemas in Review Inventory (or the inventory CSV's "Migration Schemas" column) and re-generate.`,
    );
  }
  const invalid = list.filter((s) => !ORACLE_IDENTIFIER_RE.test(s));
  if (invalid.length > 0) {
    throw new Error(
      `Invalid Oracle schema name(s) in migrationSchemas for database ${dbIdentifier}: ${invalid.join(', ')}. ` +
        `These are interpolated into the generated DMS table mappings, so only plain Oracle identifiers are accepted.`,
    );
  }
  return list;
}

export async function generateCdkProject(
  outputDir: string,
  context: IacGenerationContext,
): Promise<void> {
  await fs.mkdir(outputDir, { recursive: true });

  const templateDir =
    process.env.TEMPLATES_DIR ||
    join(__dirname, '..', 'templates', 'generate-iac', 'cdk-ts');

  // Walk the template directory and render each .template file with EJS
  await renderTemplateDir(
    templateDir,
    outputDir,
    context as unknown as Record<string, unknown>,
  );

  // Remove inapplicable stack templates based on target
  const stacksToRemove: Record<string, string[]> = {
    rds: ['src/stacks/rds-custom-stack.ts', 'src/stacks/ec2-stack.ts'],
    'rds-custom': ['src/stacks/rds-stack.ts', 'src/stacks/ec2-stack.ts'],
    ec2: ['src/stacks/rds-stack.ts', 'src/stacks/rds-custom-stack.ts'],
  };
  for (const file of stacksToRemove[context.target] || []) {
    const filePath = join(outputDir, file);
    await fs.rm(filePath, { force: true });
  }

  if (!context.needsSyncStack) {
    await fs.rm(join(outputDir, 'src/stacks/migration-sync-stack.ts'), {
      force: true,
    });
  }
}

/**
 * Map file extensions to Prettier parser names.
 */
const PRETTIER_PARSERS: Record<string, string> = {
  '.ts': 'typescript',
  '.json': 'json',
  '.md': 'markdown',
  '.yml': 'yaml',
  '.yaml': 'yaml',
};

/**
 * Format rendered content with Prettier if a parser is available for the file extension.
 * Falls back to returning the content as-is if formatting fails.
 */
async function formatWithPrettier(
  content: string,
  fileName: string,
): Promise<string> {
  const ext = extname(fileName);
  const parser = PRETTIER_PARSERS[ext];
  if (!parser) return content;

  try {
    return await prettier.format(content, {
      parser,
      singleQuote: true,
      trailingComma: 'all',
      printWidth: 100,
    });
  } catch (err) {
    console.warn(
      `[GenerateIaC] Prettier formatting failed for ${fileName}, using raw output:`,
      err,
    );
    return content;
  }
}

/**
 * Recursively walk a template directory, rendering .template files with EJS,
 * formatting with Prettier, and writing the output to the destination directory.
 */
async function renderTemplateDir(
  templateDir: string,
  outputDir: string,
  context: Record<string, unknown>,
): Promise<void> {
  const entries = await fs.readdir(templateDir, { withFileTypes: true });

  for (const entry of entries) {
    const srcPath = join(templateDir, entry.name);

    if (entry.isDirectory()) {
      const destSubDir = join(outputDir, entry.name);
      await fs.mkdir(destSubDir, { recursive: true });
      await renderTemplateDir(srcPath, destSubDir, context);
    } else if (entry.name.endsWith('.template')) {
      // Strip .template suffix for the output filename
      const outputName = entry.name.replace(/\.template$/, '');
      const destPath = join(outputDir, outputName);

      const templateContent = await fs.readFile(srcPath, 'utf-8');
      const rendered = ejs.render(templateContent, context);

      // Format with Prettier to clean up blank lines and ensure consistent style
      const formatted = await formatWithPrettier(rendered, outputName);

      await fs.mkdir(join(destPath, '..'), { recursive: true });
      await fs.writeFile(destPath, formatted, 'utf-8');
    } else {
      // Copy non-template files as-is
      const destPath = join(outputDir, entry.name);
      await fs.copyFile(srcPath, destPath);
    }
  }
}

async function createZipArchive(
  sourceDir: string,
  outputPath: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const output = createWriteStream(outputPath);
    const archive = archiver('zip', { zlib: { level: 9 } });
    output.on('close', resolve);
    archive.on('error', reject);
    archive.pipe(output);
    archive.glob('**/*', { cwd: sourceDir, ignore: ['*.zip'] });
    archive.finalize();
  });
}

async function listFilesRecursive(
  dir: string,
): Promise<Array<{ path: string; size: number; isDirectory: boolean }>> {
  const entries: Array<{ path: string; size: number; isDirectory: boolean }> =
    [];

  async function walk(currentDir: string, prefix: string) {
    let items;
    try {
      items = await fs.readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of items) {
      if (item.name.endsWith('.zip')) continue;
      const relativePath = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.isDirectory()) {
        entries.push({ path: relativePath, size: 0, isDirectory: true });
        await walk(join(currentDir, item.name), relativePath);
      } else {
        const stat = await fs.stat(join(currentDir, item.name));
        entries.push({
          path: relativePath,
          size: stat.size,
          isDirectory: false,
        });
      }
    }
  }

  await walk(dir, '');
  return entries;
}

function getLanguageFromExtension(ext: string): string {
  const map: Record<string, string> = {
    '.ts': 'typescript',
    '.json': 'json',
    '.md': 'markdown',
    '.yml': 'yaml',
    '.yaml': 'yaml',
  };
  return map[ext] || 'plaintext';
}

async function countFiles(dir: string): Promise<number> {
  const files = await listFilesRecursive(dir);
  return files.filter((f) => !f.isDirectory).length;
}

/**
 * Validate that a file path is safe (no path traversal).
 */
function validateFilePath(filePath: string, baseDir: string): string {
  const resolved = resolve(baseDir, filePath);
  const normalizedBase = normalize(baseDir);
  if (!resolved.startsWith(normalizedBase)) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'Invalid file path: path traversal detected',
    });
  }
  return resolved;
}

// ─── Core Generation Logic ──────────────────────────────────────────────────

/**
 * Path for the per-invocation IaC output. During wave-based execution, each
 * wave invokes generate-iac independently, so we scope the output directory
 * and archive by waveId to keep wave outputs isolated. Without a waveId we
 * fall back to the migration-level directory (back-compat for standalone runs).
 */
function getIacOutputPaths(
  migrationId: string,
  waveId: string | undefined,
): { outputDir: string; archivePath: string } {
  const migrationDir = getMigrationSettingsDir(migrationId);
  if (waveId) {
    return {
      outputDir: join(migrationDir, 'waves', waveId, 'iac'),
      archivePath: join(
        migrationDir,
        'waves',
        waveId,
        `iac-${migrationId}.zip`,
      ),
    };
  }
  return {
    outputDir: join(migrationDir, 'iac'),
    archivePath: join(migrationDir, `iac-${migrationId}.zip`),
  };
}

async function runGenerateIac(
  token: string,
  migrationId: string,
  callback: string,
  activityId: string | undefined,
  entityIds: string[] | undefined,
  waveId: string | undefined,
): Promise<void> {
  const scope = deriveInventoryScope(activityId);
  try {
    const taskState = await readTaskState(token);
    taskState.status = 'running';
    taskState.progress = 0;
    await writeTaskState(token, taskState);

    console.log(
      `[GenerateIaC] Starting IaC generation for migration ${migrationId}, activity ${activityId}, scope ${scope ?? '(root)'}, entityIds=${entityIds ? `[${entityIds.length}]` : '(none)'}`,
    );

    // 1. Resolve inventory records.
    //    When the execution workflow supplies entityIds (which it does via the
    //    BPMN input mapping from $input.entities), look each one up across
    //    every scope so wave execution works for mixed workflows whose
    //    assessments ran in sibling sub-workflow scopes.
    //    Without entityIds, fall back to the latest revision in the invoking
    //    activity's scope (pre-wave-execution callers, standalone tasks).
    let sourceRecords: IInventoryRecord[];
    if (entityIds && entityIds.length > 0) {
      // A database moved to another wave gets its IaC there.
      const { records: foundRecords, missingIds } =
        await findRecordsAcrossScopes(
          migrationId,
          await withoutMovedOut(migrationId, waveId, entityIds),
        );
      if (missingIds.length > 0) {
        console.warn(
          `[GenerateIaC] No inventory record found for entity ids: ${missingIds.join(', ')}`,
        );
      }
      sourceRecords = foundRecords;
    } else {
      const inventory = await findLatestRevision(migrationId, scope);
      sourceRecords = inventory.records;
    }
    await updateProgress(token, 10);

    // 2. Build generation context from assessed records (exclude records marked as not included)
    const records = sourceRecords.filter(
      (r) => r.assessmentStatus === 'success' && r.included !== false,
    );
    if (records.length === 0) {
      throw new Error('No successfully assessed records found');
    }
    // Two databases with one projectName would write one IaC project and
    // deploy onto one set of stacks. The inventory refuses that on entry; an
    // inventory saved before it did is caught here, before anything is
    // written. Across the whole migration, since another wave deploying the
    // same names into the same account overwrites just the same.
    const clashes = projectNameClashes(
      records,
      (await findAllLatestRecordsAcrossScopes(migrationId)).filter(
        (r) => r.assessmentStatus === 'success' && r.included !== false,
      ),
    );
    if (clashes.length > 0) {
      throw new Error(
        `${clashes.join(' ')} Give one of them a different Database Identifier, then generate the IaC again.`,
      );
    }
    // Likewise an identifier saved before the inventory checked it on entry,
    // and kept since — an edit only checks the identifier it changes. A1
    // would refuse it as a dump file name, after Deploy had created this
    // wave's stacks; refusing it here creates nothing. Hybrid databases only:
    // a wave set to Hybrid data migration = No takes the manual branch after
    // Deploy, where MAT names no dump file, so its IaC is generated as before.
    const unusable: string[] = [];
    for (const record of records) {
      if (recordDbIdentifierProblem(record) === undefined) continue;
      const { executionMode } =
        (await loadExecutionSettings(migrationId, record.dbIdentifier)) ??
        MigrationExecutionSettingsSchema.parse({ migrationId });
      if (executionMode === 'hybrid') unusable.push(record.dbIdentifier);
    }
    if (unusable.length > 0) {
      throw new Error(
        `Database Identifier ${unusable.map((id) => `'${id}'`).join(', ')} cannot name the DataPump dump file this database is exported to: ` +
          'it must be letters, digits, dots, underscores or hyphens, starting with a letter or digit, at most 128 characters.',
      );
    }
    // The stacks of every database, Oracle or SQL Server, are named after its
    // projectName, and CloudFormation would refuse them only at Deploy.
    const unnamable = records.flatMap((record) => {
      const problem = projectNameProblem(record.dbIdentifier);
      return problem ? [problem] : [];
    });
    if (unnamable.length > 0) {
      throw new Error(
        `${unnamable.join(' ')} Give it a different Database Identifier, then generate the IaC again.`,
      );
    }
    await updateProgress(token, 20);

    // 2b. Resolve the engine version once per unique (region, engine, major
    //     version) to warn when the target region does not offer the
    //     recommended major version, without a duplicate AWS call per
    //     database.
    const ruCache = new Map<string, string | undefined>();
    const warnings: string[] = [];
    async function resolveRuInfo(
      record: IInventoryRecord,
    ): Promise<RuInfo | undefined> {
      // Only DataPump+DMS records are looked up: the lookup costs an AWS
      // call per engine and region.
      if (record.recMigrationStrategy !== ORACLE_DATA_PUMP_AND_DMS) {
        return undefined;
      }
      const majorVersion = record.recTargetVersion || 19;
      const edition =
        record.recEdition === 'standard-edition' ? 'oracle-se2' : 'oracle-ee';
      const engine = toRegularEngine(edition, majorVersion);
      const cacheKey = `${record.targetAWSRegion}:${engine}:${majorVersion}`;
      let resolvedEngineVersion: string | undefined;
      if (ruCache.has(cacheKey)) {
        resolvedEngineVersion = ruCache.get(cacheKey);
      } else {
        try {
          resolvedEngineVersion = await getEngineVersion(
            record.targetAWSRegion,
            engine,
            majorVersion,
          );
        } catch (err) {
          console.warn(
            `[GenerateIaC] Could not resolve RU for ${cacheKey}:`,
            err,
          );
          resolvedEngineVersion = undefined;
        }
        ruCache.set(cacheKey, resolvedEngineVersion);
      }
      const mismatchWarning = checkTargetEngineVersionOffered(
        majorVersion,
        resolvedEngineVersion,
      );
      if (mismatchWarning) {
        warnings.push(`${record.dbIdentifier}: ${mismatchWarning}`);
      }
      return { resolvedEngineVersion, mismatchWarning };
    }

    // 3. For each record, generate CDK project. Paths are wave-scoped so
    //    each wave's Review & Refine step only sees its own entities' IaC.
    const { outputDir: outputBaseDir, archivePath } = getIacOutputPaths(
      migrationId,
      waveId,
    );
    // Reset the wave's output dir before regenerating so stale projects from a
    // prior attempt don't leak into the Review & Refine step's file tree.
    await fs.rm(outputBaseDir, { recursive: true, force: true });
    await fs.mkdir(outputBaseDir, { recursive: true });

    const matAwsAccountId = await resolveMatAwsAccountId();
    for (let i = 0; i < records.length; i++) {
      const record = records[i];
      const ruInfo = await resolveRuInfo(record);
      // One role — and therefore one ExternalId — per project, not per
      // migration: a wave with two records deploys two executor roles into the
      // same account, and each role's trust policy carries its own nonce.
      const externalId = await loadOrCreateExternalId(
        migrationId,
        sanitizeProjectName(record.dbIdentifier),
      );
      // Execution mode is decided per database (configureExecutionSettings),
      // so the settings are resolved per record too. Worker placement is
      // still migration-wide and comes from the same file.
      const settings =
        (await loadExecutionSettings(migrationId, record.dbIdentifier)) ??
        MigrationExecutionSettingsSchema.parse({ migrationId });
      const context = buildIacGenerationContext(
        record,
        migrationId,
        settings,
        externalId,
        matAwsAccountId,
        ruInfo,
      );
      const projectDir = join(outputBaseDir, context.projectName);

      await generateCdkProject(projectDir, context);

      const progress = 20 + Math.round(((i + 1) / records.length) * 60);
      await updateProgress(token, progress);
    }

    // 4. Create zip archive
    await updateProgress(token, 85);
    await createZipArchive(outputBaseDir, archivePath);
    await updateProgress(token, 95);

    // 5. Count generated files
    const filesGenerated = await countFiles(outputBaseDir);

    // 6. Complete. Preserve the activityId/waveId recorded at task creation so
    //    downstream lookups (e.g. review-refine-iac's generate-iac-token match)
    //    can still scope to this wave after completion overwrites the state.
    const completedAt = new Date().toISOString();
    const completedState: IGenerateIacTaskState = {
      migrationId,
      ...(taskState.activityId ? { activityId: taskState.activityId } : {}),
      ...(taskState.waveId ? { waveId: taskState.waveId } : {}),
      callback,
      createdAt: taskState.createdAt,
      status: 'completed',
      progress: 100,
      completedAt,
      message: `Generated ${filesGenerated} files for ${records.length} database(s)`,
      outputPath: outputBaseDir,
      archivePath,
      filesGenerated,
      ...(warnings.length > 0 ? { warnings } : {}),
    };
    await writeTaskState(token, completedState);

    console.log(
      `[GenerateIaC] Completed for migration ${migrationId}: ${filesGenerated} files`,
    );

    // 7. Callback to MAT
    try {
      const response = await fetch(callback, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token,
          status: 'success',
          output: {
            message: completedState.message,
            generatedAt: completedAt,
            outputPath: outputBaseDir,
            archivePath,
            filesGenerated,
          },
        }),
      });

      if (!response.ok) {
        console.error(
          `[GenerateIaC] Callback failed for token ${token}: ${response.status} ${response.statusText}`,
        );
      } else {
        console.log(`[GenerateIaC] Callback successful for token ${token}`);
      }
    } catch (error) {
      console.error(`[GenerateIaC] Callback error for token ${token}:`, error);
    }
  } catch (error) {
    console.error(
      `[GenerateIaC] Error during IaC generation for token ${token}:`,
      error,
    );

    try {
      const taskState = await readTaskState(token);
      taskState.status = 'failed';
      taskState.progress = 0;
      taskState.message =
        error instanceof Error ? error.message : 'IaC generation failed';
      await writeTaskState(token, taskState);
    } catch {
      // Best effort state update
    }

    try {
      await fetch(callback, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token,
          status: 'failure',
          error: {
            code: 'GENERATE_IAC_FAILED',
            message:
              error instanceof Error ? error.message : 'IaC generation failed',
            timestamp: new Date().toISOString(),
          },
        }),
      });
    } catch (callbackError) {
      console.error(
        `[GenerateIaC] Failed to send failure callback for token ${token}:`,
        callbackError,
      );
    }
  }
}

/**
 * generateIac - Async task initiator.
 * Stores task state, starts the IaC generation in the background, and returns immediately.
 */
export const generateIac = publicProcedure
  .input(GenerateIacInputSchema)
  .mutation(async (opts) => {
    const { input, token, callback, migrationId, activityId, waveId } =
      opts.input;

    await ensureTasksDir();

    const taskState: IGenerateIacTaskState = {
      migrationId,
      activityId,
      ...(waveId ? { waveId } : {}),
      callback,
      createdAt: new Date().toISOString(),
      status: 'pending',
      progress: 0,
    };

    await writeTaskState(token, taskState);

    console.log(
      `[GenerateIaC] Created async task ${token} for migration ${migrationId}, activity ${activityId}`,
    );

    // Start the IaC generation in the background (don't await)
    runGenerateIac(
      token,
      migrationId,
      callback,
      activityId,
      input.entityIds,
      waveId,
    );

    return {};
  });

/**
 * Get the current state of a generate-iac task.
 */
export const getGenerateIacState = publicProcedure
  .input(TaskTokenInputSchema)
  .output(GenerateIacTaskStateSchema)
  .query(async (opts) => {
    const { token } = opts.input;

    try {
      return await readTaskState(token);
    } catch {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Generate IaC task not found for token: ${token}`,
      });
    }
  });

/**
 * generateIacProgress - tRPC subscription that yields progress updates.
 */
export const generateIacProgress = publicProcedure
  .input(TaskTokenInputSchema)
  .subscription(async function* (opts) {
    const { token } = opts.input;

    while (true) {
      let state: IGenerateIacTaskState;
      try {
        state = await readTaskState(token);
      } catch {
        yield {
          status: 'pending' as const,
          progress: 0,
        };
        await sleep(PROGRESS_INTERVAL_MS);
        continue;
      }

      const update: IGenerateIacProgressUpdate = {
        status: state.status,
        progress: state.progress ?? 0,
        message: state.message,
      };

      yield update;

      if (state.status === 'completed' || state.status === 'failed') {
        return;
      }

      await sleep(PROGRESS_INTERVAL_MS);
    }
  });

/**
 * List all generated files for a completed IaC generation task.
 */
export const getGenerateIacFiles = publicProcedure
  .input(TaskTokenInputSchema)
  .output(GetGenerateIacFilesOutputSchema)
  .query(async (opts) => {
    const { token } = opts.input;

    const state = await readTaskState(token);
    if (!state.outputPath) {
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: 'IaC generation has not completed yet',
      });
    }

    const files = await listFilesRecursive(state.outputPath);

    // Derive project name from the first directory in the output
    let projectName = 'iac-project';
    const firstDir = files.find((f) => f.isDirectory && !f.path.includes('/'));
    if (firstDir) {
      projectName = firstDir.path;
    }

    return { files, projectName };
  });

/**
 * Read the content of a specific generated file.
 */
export const getGenerateIacFileContent = publicProcedure
  .input(GetGenerateIacFileContentInputSchema)
  .output(GetGenerateIacFileContentOutputSchema)
  .query(async (opts) => {
    const { token, filePath } = opts.input;

    const state = await readTaskState(token);
    if (!state.outputPath) {
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: 'IaC generation has not completed yet',
      });
    }

    const absolutePath = validateFilePath(filePath, state.outputPath);
    const content = await fs.readFile(absolutePath, 'utf-8');
    const ext = extname(filePath);
    const language = getLanguageFromExtension(ext);

    return { content, language };
  });

/**
 * Update the content of a specific generated file and regenerate the zip.
 */
export const updateGenerateIacFile = publicProcedure
  .input(UpdateGenerateIacFileInputSchema)
  .output(UpdateGenerateIacFileOutputSchema)
  .mutation(async (opts) => {
    const { token, filePath, content } = opts.input;

    const state = await readTaskState(token);
    if (!state.outputPath) {
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: 'IaC generation has not completed yet',
      });
    }

    const absolutePath = validateFilePath(filePath, state.outputPath);
    await fs.writeFile(absolutePath, content, 'utf-8');

    // Regenerate zip archive after edit
    if (state.archivePath) {
      await createZipArchive(state.outputPath, state.archivePath);
    }

    return { success: true };
  });

/**
 * Get the download URL for the generated IaC archive.
 */
export const getGenerateIacDownload = publicProcedure
  .input(TaskTokenInputSchema)
  .output(GetGenerateIacDownloadOutputSchema)
  .query(async (opts) => {
    const { token } = opts.input;

    const state = await readTaskState(token);
    if (!state.archivePath) {
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: 'No archive available — IaC generation has not completed yet',
      });
    }

    const sanitizedToken = token.replace(/[^a-zA-Z0-9-_]/g, '');
    return {
      archiveUrl: `/api/downloads/iac/${sanitizedToken}/archive.zip`,
      fileName: `iac-${state.migrationId}.zip`,
    };
  });
