/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';

import type { SavingsPlanLoadError } from './saving-plan-client.js';

export type StorageType = 'gp3' | 'gp2' | 'io2' | 'io1';

export const DeploymentEnvironmentSchema = z.enum(['prod', 'non-prod']);
export type DeploymentEnvironment = z.infer<typeof DeploymentEnvironmentSchema>;

export interface Usage {
  average: number;
  max: number;
}

export interface OracleUtilisationMetrics {
  database?: {
    cpu: Usage;
    memory: { sgaAndPga: number }; // GiB
    iops: Usage;
    storage: { allocated: number; used: number }; // GiB
    throughput: Usage; // MiB/s
  };
  instance: {
    vCPUCount: number;
    cpu: Usage;
    memory: { total: number; free: number }; // GiB
    totalStorage: number; // GiB
    nodes: number;
    iops: Usage;
    throughput: Usage; // MiB/s
    racCluster: boolean;
  };
}

export interface SqlServerUtilisationMetrics {
  vCPUCount: number;
  totalMemory: number; // GB
  metrics?: {
    memory?: { utilisationPercentage: number }; // GiB
    cpu?: { p95: number };
    iops?: { max: number; min: number };
    maxThroughput?: number; // MiB/s
    totalStorage?: number; // GiB
  };
}

export interface MaxCapacity {
  vCPU: number;
  memory: number;
  storage: number;
  iops: number;
  throughput: number;
}

export interface VersionUpgradeAssessmentInput {
  currentVersion: number;
  isCompatibleWithMinimumSupportedVersion: boolean;
  isCOTSApplication: boolean;
  isCOTSApplicationCompatibleWithMinimumSupportedVersion?: boolean;
}

export interface SqlServerVersionUpgradeAssessmentInput extends VersionUpgradeAssessmentInput {
  isUpgradeTo2019OrNewerPlanned: boolean;
}

export interface VersionUpgradeAssessmentResult {
  isUpgradeRequired?: boolean;
  target: number;
  upgradeNotes?: string;
}

/**
 * Recommended target *platform*, with no license model baked in.
 *
 * The license model is an orthogonal dimension (`RdsLicenseModel`) because a
 * single platform can be deployed under several of them: regular Amazon RDS for
 * SQL Server runs License Included *or* BYOM ("Bring your own media", via
 * Microsoft License Mobility through Software Assurance), and RDS Custom runs
 * License Included *or* BYOM/BYOL. Collapsing the two into one value (the
 * previous `RdsTarget`) made "RDS + BYOM" inexpressible.
 */
export type RdsPlatform = 'ec2' | 'rds' | 'rds-custom';

/**
 * Recommended license model, orthogonal to the platform.
 *
 * - `li`   — License Included: AWS supplies the engine (and OS) license.
 * - `byom` — Bring Your Own Media: the customer supplies SQL Server media under
 *            License Mobility / Software Assurance. SQL Server only.
 * - `byol` — Bring Your Own License: Oracle (and EC2) bring-your-own-license.
 */
export type RdsLicenseModel = 'li' | 'byom' | 'byol';

/**
 * Combined platform+license values persisted by assessments made before the
 * platform/license split. Still accepted on input — from a stored record or a
 * manual `recTargetPlatform` override — and normalized by
 * `normalizeTargetPlatform`.
 */
export type LegacyRdsTarget =
  | 'ec2'
  | 'rds-custom'
  | 'rds-li'
  | 'rds-byol'
  | 'rds-byom';

export interface TargetAssessmentResult {
  target: RdsPlatform;
  licenseModel: RdsLicenseModel;
}

/** Whether a platform is one of the RDS Custom flavours. */
export function isRdsCustomPlatform(platform: RdsPlatform): boolean {
  return platform === 'rds-custom';
}

/** The license models a recommendation may carry. */
export const RDS_LICENSE_MODELS: readonly RdsLicenseModel[] = [
  'li',
  'byom',
  'byol',
];

/**
 * Whether a value is a valid `RdsLicenseModel`.
 *
 * Used to validate a hand-edited `recLicenseModel` before it becomes an
 * override: unlike `recTargetPlatform` (which goes through
 * `normalizeTargetPlatform`), the raw field is free text in the record, and a
 * near-miss like `'BYOM'` or `'li '` must not reach the pricing layer.
 */
export function isRdsLicenseModel(value: unknown): value is RdsLicenseModel {
  return (
    typeof value === 'string' &&
    (RDS_LICENSE_MODELS as readonly string[]).includes(value)
  );
}

/**
 * Map a recommended license model to the `licenseType` vocabulary the pricing
 * and orderable-options layers use (`FilterCriteria.licenseType`).
 *
 * Exhaustive on purpose: an unrecognised value used to fall through to
 * License Included, which priced the recommendation against the wrong SKU and
 * reported a confidently wrong cost with no error anywhere. Callers validate
 * with `isRdsLicenseModel` first, so reaching the throw is a bug.
 */
export function pricingLicenseTypeFor(
  licenseModel: RdsLicenseModel,
): FilterCriteria['licenseType'] {
  switch (licenseModel) {
    case 'li':
      return 'rds-li';
    case 'byom':
      return 'rds-byom';
    case 'byol':
      return 'rds-byol';
    default: {
      const unreachable: never = licenseModel;
      throw new Error(`Unsupported license model: ${String(unreachable)}`);
    }
  }
}

/** The platforms a recommendation may target. */
export const RDS_PLATFORMS: readonly RdsPlatform[] = [
  'rds',
  'rds-custom',
  'ec2',
];

/**
 * Narrow a license model to one the given engine actually offers on the given
 * platform.
 *
 * `normalizeTargetPlatform` is engine-agnostic (it has no engine to reason
 * about), so every consumer that turns a stored recommendation into a price, a
 * label or a CloudFormation property has to apply the engine's own rules. This
 * is that step, in one place, so the UI label, the calculator estimate and the
 * assessment cannot each narrow slightly differently:
 *
 * - **EC2** is self-managed, so the license is customer-provided whatever the
 *   record says.
 * - **SQL Server** has no BYOL — its bring-your-own model is BYOM — but it does
 *   offer License Included on RDS Custom (AWS-provided media), so that must be
 *   preserved rather than narrowed away.
 * - **Oracle** has no BYOM, and offers License Included on regular RDS only
 *   (RDS Custom for Oracle is BYOL-only).
 *
 * Anything that is not SQL Server is treated as Oracle, rather than left
 * un-narrowed. `sourceEngine` is `z.enum(['oracle', 'sqlserver'])` with
 * `.default('oracle')`, so a missing or unrecognised value only reaches here
 * from an unparsed object — and both of the other consumers of a stored
 * recommendation (`generate-iac`'s validation and the calculator estimate)
 * already read it that way. An earlier version returned the license model
 * untouched instead, which left the three layers disagreeing about a case none
 * of them can really see: the helper would accept `byom` on an engine
 * `generate-iac` then rejected it for.
 */
export function narrowLicenseModelForEngine(
  sourceEngine: string | undefined,
  platform: RdsPlatform,
  licenseModel: RdsLicenseModel,
): RdsLicenseModel {
  const isSqlServer = sourceEngine === 'sqlserver';

  if (platform === 'ec2') return isSqlServer ? 'byom' : 'byol';

  if (isSqlServer) {
    return licenseModel === 'byol' ? 'byom' : licenseModel;
  }

  if (licenseModel === 'byom') return 'byol';
  if (licenseModel === 'li' && platform !== 'rds') return 'byol';
  return licenseModel;
}

/**
 * Normalize a stored/overridden target-platform string into the
 * platform + license pair.
 *
 * Accepts both the current platform-only values and the legacy combined ones,
 * so records assessed before the split (and `recTargetPlatform` overrides typed
 * against the old vocabulary) keep working:
 *
 * - `rds-li`     → RDS, License Included
 * - `rds-byol`   → RDS, BYOL
 * - `rds-byom`   → RDS **Custom**, BYOM (its only meaning before the split)
 * - `rds-custom` → RDS Custom, License Included
 * - `ec2`        → EC2, BYOL
 *
 * Returns `undefined` for an unrecognised value so callers can surface it
 * rather than silently defaulting.
 *
 * The license model it reports is **engine-agnostic** and is a default, not a
 * guarantee: `rds-custom` maps to License Included because RDS Custom for SQL
 * Server offers it, but RDS Custom for Oracle is BYOL-only. Engine-specific
 * callers must narrow the result — Oracle through `resolveOracleLicenseModel`,
 * and the DBC request / calculator estimate through their own platform rule
 * (RDS Custom and EC2 report the engine's bring-your-own model regardless of
 * the license model recorded).
 */
export function normalizeTargetPlatform(
  value: string,
): TargetAssessmentResult | undefined {
  switch (value) {
    case 'rds':
      return { target: 'rds', licenseModel: 'li' };
    case 'rds-custom':
      return { target: 'rds-custom', licenseModel: 'li' };
    case 'ec2':
      return { target: 'ec2', licenseModel: 'byol' };
    case 'rds-li':
      return { target: 'rds', licenseModel: 'li' };
    case 'rds-byol':
      return { target: 'rds', licenseModel: 'byol' };
    case 'rds-byom':
      return { target: 'rds-custom', licenseModel: 'byom' };
    default:
      return undefined;
  }
}

export type Edition = 'enterprise-edition' | 'standard-edition';

export type SqlServerEdition = Edition | 'web-edition' | 'developer-edition';

export function sqlServerMajorEngineVersion(majorVersion: number): string {
  return `${majorVersion}.00`;
}

export const ORACLE_DATA_PUMP_AND_DMS = 'oracle-data-pump-and-aws-dms';
export const SQLSERVER_NATIVE_BACKUP_RESTORE = 'native-backup-restore';

export const ORACLE_MIGRATION_STRATEGIES = [
  'oracle-data-pump',
  'oracle-data-pump-and-golden-gate',
  'xtts',
  'oracle-data-pump-and-aws-dms',
] as const;

export const SQLSERVER_MIGRATION_STRATEGIES = [
  'native-backup-restore',
  'native-backup-restore-replication',
  'native-backup-restore-dms',
  'db-mirroring',
  'distributed-availability-group',
  'native-log-shipping',
] as const;

export type OracleMigrationDecisionOutput =
  (typeof ORACLE_MIGRATION_STRATEGIES)[number];

export type SqlServerMigrationDecisionOutput =
  (typeof SQLSERVER_MIGRATION_STRATEGIES)[number];

export type MigrationDecisionOutput =
  | OracleMigrationDecisionOutput
  | SqlServerMigrationDecisionOutput;

export interface SizeRdsInstanceInput {
  utilisationMetrics: OracleUtilisationMetrics | SqlServerUtilisationMetrics;
  target: RdsPlatform;
  /** License model to size and price against. */
  licenseModel: RdsLicenseModel;
  engine: string; // e.g., 'oracle-ee', 'oracle-se2', or just 'oracle' (will be normalized)
  version: number | string;
  region: string;
  deploymentOption?: 'Single-AZ' | 'Multi-AZ';
  environment?: DeploymentEnvironment;
  optimiseForLicense?: boolean;
  /** Source SQL Server edition; when 'developer-edition', constrains sizing and pricing. */
  sourceEdition?: SqlServerEdition;
  /**
   * Which SQL Server Developer Edition variant to size against. From 2025 AWS
   * offers Developer EE and Developer SE with different supported instance
   * classes; an Enterprise source maps to EE, anything else to SE. Only used
   * when `sourceEdition` is 'developer-edition'.
   */
  developerVariant?: 'ee' | 'se';
}

export interface RdsStoragePricing {
  /** Storage rate in USD per GB-month */
  storagePerGBMonth: number;
  /** IOPS rate in USD per IOPS-month (for provisioned IOPS) */
  iopsPerIOPSMonth?: number;
  /** Throughput rate in USD per MiBps-month (for GP3 provisioned throughput) */
  throughputPerMiBpsMonth?: number;
}

/**
 * License fee breakdown for an "unbundled" RDS instance, where the OS and
 * SQL Server licenses are billed separately from the compute instance price
 * (via the `AmazonRDSOCPULicenseFees` pricing offer). Only populated for
 * unbundled SQL Server, license-included instances.
 *
 * All hourly figures already account for the deployment-option multiplier
 * (Multi-AZ doubles the per-vCPU license charge, matching `windowslicensemultiplier`).
 */
export interface RdsLicensePricing {
  /** Windows OS license rate in USD per vCPU-hour. */
  windowsPerVCpuHourUSD: number;
  /** SQL Server license rate in USD per vCPU-hour (0 when not licensed, e.g. developer editions). */
  sqlServerPerVCpuHourUSD: number;
  /**
   * vCPU count used for the Windows license charge (the instance's actual vCPU,
   * scaled by the Multi-AZ multiplier).
   */
  windowsBillableVCpu: number;
  /**
   * vCPU count used for the SQL Server license charge. SQL Server enforces a
   * minimum billable core count, so this is `max(vCPU, SQL_SERVER_MIN_VCPU)`
   * scaled by the Multi-AZ multiplier.
   */
  sqlServerBillableVCpu: number;
  /** Windows OS license hourly charge in USD (rate × billable vCPU). */
  windowsHourlyUSD: number;
  /** SQL Server license hourly charge in USD (rate × billable vCPU). */
  sqlServerHourlyUSD: number;
  /** Combined license hourly charge in USD (windows + SQL Server). */
  totalHourlyUSD: number;
}

export interface RdsInstancePricing {
  /** On-demand hourly rate in USD */
  onDemandHourlyUSD: number;
  /**
   * RDS Database Savings Plan hourly rate in USD (compute/instance price only),
   * already scaled by the deployment-option multiplier. Sourced from the
   * `DescribeSavingsPlansOfferingRates` API (1-year, No Upfront term). Undefined
   * when no Savings Plan rate is published/available for the instance — in which
   * case the caller falls back to On-Demand / RI.
   *
   * NOTE (SQL Server): the plan covers the instance price only; the separately
   * billed Windows + SQL Server license fee (see `licensePricing`) is NOT
   * discounted and must still be added on top, exactly as for the RI scenarios.
   */
  savingsPlanHourlyUSD?: number;
  /**
   * Whether this instance was eligible for a Database Savings Plan lookup
   * (unbundled/BYO price, non-Custom engine). When true but
   * `savingsPlanHourlyUSD` is undefined, the plan was looked up but not applied
   * — either no rate is published (`savingsPlanUnavailableReason` undefined) or
   * the Savings Plans API could not be queried (`savingsPlanUnavailableReason`
   * set). Distinguishing these lets the assessment trail explain WHY the plan is
   * absent instead of silently omitting it. False for bundled license-included
   * and RDS Custom instances, which have no separable compute price to discount.
   */
  savingsPlanEligible?: boolean;
  /**
   * Set when the instance was Savings-Plan eligible but the Savings Plans API
   * load failed (so no rate could be resolved). The most common cause is a
   * missing `savingsplans:DescribeSavingsPlansOfferingRates` IAM permission,
   * which surfaces as an AccessDeniedException. Undefined when the API loaded
   * successfully (whether or not a rate existed for this instance).
   */
  savingsPlanUnavailableReason?: SavingsPlanLoadError;
  /** License model used for this pricing lookup */
  licenseModel: string;
  /**
   * Whether the instance price is unbundled (compute-only, license billed
   * separately). When true and `licensePricing` is present, the license fee
   * must be added on top of every instance-pricing scenario.
   */
  unbundledLicensing?: boolean;
  /**
   * Separately-billed Windows + SQL Server license fees for unbundled SQL
   * Server instances. Undefined for bundled instances and for engines that do
   * not unbundle (Oracle, MySQL, PostgreSQL, …).
   */
  licensePricing?: RdsLicensePricing;
  /** 1-year reserved instance, full upfront */
  ri1yrFullUpfront?: {
    upfrontUSD: number;
  };
  /** 3-year reserved instance, full upfront */
  ri3yrFullUpfront?: {
    upfrontUSD: number;
  };
  /** 3-year reserved instance, partial upfront */
  ri3yrPartialUpfront?: {
    upfrontUSD: number;
    hourlyUSD: number; // recurring hourly charge paid monthly
  };
  /** Storage pricing rates for the selected storage type */
  storagePricing?: RdsStoragePricing;
}

export interface RdsInstanceSpec {
  instanceType: string;
  vCPU: number;
  memoryGiB: number;
  networkGbps?: number;
  storageOptions: Array<{
    storageType: StorageType;
    maxStorageGiB: number;
    /** MinStorageSize from DescribeOrderableDBInstanceOptions, when reported. */
    minStorageGiB?: number;
    maxIops?: number;
    /** MaxIopsPerGib from DescribeOrderableDBInstanceOptions, when reported. */
    maxIopsPerGib?: number;
    maxThroughputMBps?: number;
    supportsAdditionalStorageVolumes?: boolean;
    supportedAdditionalVolumeMaxGiB?: number;
  }>;
  availabilityZones?: string[];
  pricing?: RdsInstancePricing;
  /** Recommended storage type selected during sizing */
  recStorageType?: StorageType;
  /** Recommended TOTAL storage size in GiB across all volumes */
  recStorageSizeGB?: number;
  /** Recommended TOTAL provisioned IOPS across all volumes */
  recProvisionedIOPS?: number;
  /** Recommended TOTAL provisioned throughput (MiB/s) across all volumes */
  recProvisionedThroughputMiBps?: number;
  recStorageVolumeCount?: number;
  recStoragePerVolumeGiB?: number;
}

/**
 * Sizing + pricing for the read-replica tier of a recommendation.
 *
 * A read replica is normally less powerful than the master: its instance class
 * is derived as the `xlarge` size of the master's family (see
 * `deriveReadReplicaInstanceType`). Every replica is priced Single-AZ
 * (regardless of the master's deployment option) as compute + its own storage
 * (same size as the master) + the unbundled SQL Server license, and the total
 * is multiplied by `count`.
 */
export interface ReadReplicaSizing {
  /** Number of read-replica instances (>= 1 when replicas are required). */
  count: number;
  /** The read-replica instance class (e.g. `db.r5.xlarge`). */
  instanceType: string;
  /** Per-replica pricing (Single-AZ). Undefined when no pricing was resolvable. */
  pricing?: RdsInstancePricing;
  /**
   * Storage cost inputs for a single replica — mirrors the master's storage so
   * the replica's replicated volume is costed the same way.
   */
  storage?: {
    storageType: StorageType;
    storageSizeGB: number;
    provisionedIOPS?: number;
    provisionedThroughputMiBps?: number;
  };
}

export interface FilterCriteria {
  region: string;
  minvCPU: number;
  minMemoryGiB: number;
  minStorageGiB?: number;
  minThroughput: number;
  minIOPS: number;
  storageType: StorageType;
  engine: string;
  engineVersion: number | string;
  licenseType: 'rds-li' | 'rds-byol' | 'rds-byom';
  deploymentOption?: 'Single-AZ' | 'Multi-AZ';
  environment?: DeploymentEnvironment;
  /** Source SQL Server edition; when 'developer-edition', pricing uses the compute-only Developer SKUs. */
  sourceEdition?: SqlServerEdition;
  /**
   * Which pricing `databaseEdition` to price a Developer recommendation from —
   * 'Developer' (RDS Custom, 2019/2022) or 'Enterprise Developer' / 'Standard
   * Developer' (regular RDS, 2025+). See DEVELOPER_PRICING_EDITIONS.
   */
  developerPricingEdition?: string;
}

export interface OracleAssessmentInput {
  databaseVersion: string;
  databaseEdition: string;
  /**
   * Oracle features the source database uses. Also the single source of truth
   * for whether the source runs RAC — `Real Application Clusters (RAC)` is one
   * of its entries (see `usesRacFeature`).
   */
  featureUsage: string[];
  sourcePlatform: string;
  utilisationMetrics: OracleUtilisationMetrics;
}

export interface OracleAssessmentQuestionnaires {
  isIsvCotsApplication: boolean;
  isCompatibleWithMinimumVersion: boolean;
  isCOTSApplicationCompatibleWithMinimumSupportedVersion: boolean;
  osLevelAccessRequired: boolean;
  systemAccessRequired: boolean;
  preferLicenseIncluded: boolean;
  optimiseForLicense: boolean;
  isReadReplicaRequired: boolean;
  /**
   * Number of read-replica instances required. Defaults to 0; set to 1 (or a
   * user-supplied value 1-100) when `isReadReplicaRequired` is true. Drives the
   * read-replica cost contribution.
   */
  readReplicaCount: number;
  preferEnterpriseEdition: boolean;
  allTableHavePK: boolean;
  tablesWithoutPK: number;
  minimalCutoverDowntimeRequired: boolean;
  preferGoldenGate: boolean;
  /**
   * Whether the TARGET database has to run a RAC cluster. Decided by the user,
   * so it takes precedence over whether the source runs RAC today: a RAC source
   * answering No is sized as a single instance, and a single-instance source
   * answering Yes still needs a RAC-capable target.
   */
  racRequired: boolean;
  requireMultiAZ: boolean;
  targetAWSRegion: string;
  environment?: DeploymentEnvironment;
  /**
   * Customer's allowed cutover downtime in minutes (the Q1 input).
   * Drives the DataPump-only vs. DataPump+DMS (Path A/B) time-estimation
   * decision inside the DMS-eligible branch of migrationDecision.
   */
  cutoverWindowMinutes?: number;
  /**
   * Customer's $ ceiling for Route B stranded-EBS debt over the retention
   * horizon (§6.1.6). Triggers the Route B cost warning when the projected
   * cost exceeds this value. Advisory only — never blocks the assessment.
   */
  routeBCostThresholdUsd?: number;
  /**
   * Months over which to project Route B stranded-EBS cost (§6.1.6).
   * Defaults to 12 if not supplied.
   */
  routeBRetentionMonths?: number;
}

export interface SqlServerAssessmentInput {
  databaseVersion: string;
  databaseEdition: string;
  featureUsage: string[];
  biFeatures: string[];
  utilisationMetrics: SqlServerUtilisationMetrics;
}

export interface SqlServerAssessmentQuestionnaires {
  isCOTSApplication: boolean;
  isCompatibleWithMinimumVersion: boolean;
  isCOTSApplicationCompatibleWithMinimumSupportedVersion: boolean;
  osLevelAccessRequired: boolean;
  systemAccessRequired: boolean;
  softwareAssuranceAvailable: boolean;
  /**
   * Whether the workload requires SQL Server Reporting Services. RDS does not
   * offer SSRS under BYOM, so this rules the record out of BYOM (it stays a
   * License Included recommendation). Optional — treated as `false` when the
   * inventory does not answer it.
   */
  requiresSSRS?: boolean;
  /** As `requiresSSRS`, for SQL Server Analysis Services. */
  requiresSSAS?: boolean;
  isReadReplicaRequired: boolean;
  /**
   * Number of read-replica instances required. Defaults to 0; set to 1 (or a
   * user-supplied value 1-100) when `isReadReplicaRequired` is true. Drives the
   * read-replica cost contribution.
   */
  readReplicaCount: number;
  isRebuildingIndexesOnlineRequired: boolean;
  isUpgradeTo2019OrNewerPlanned: boolean;
  allTableHavePK: boolean;
  usesSparseColumns: boolean;
  usesComputedColumns: boolean;
  usesTemporalTables: boolean;
  usesColumnLevelEncryption: boolean;
  usesClusteredColumnStoreIndex: boolean;
  usesMemoryOptimizedTables: boolean;
  usesDelayedDurability: boolean;
  minimalCutoverDowntimeRequired: boolean;
  requireMultiAZ: boolean;
  targetAWSRegion: string;
  environment?: DeploymentEnvironment;
  optimiseForLicense?: boolean;
}

/**
 * Manual recommendation overrides fed into a re-assessment pass.
 *
 * Each property mirrors a recommendation (`rec*`) lever field that a user may
 * have manually edited in a previous review. When present, the corresponding
 * assessment step uses the overridden value as a fixed input instead of
 * computing it, and downstream steps consume the resulting value so the
 * override cascades through the multi-step chain.
 *
 * Only the *lever* fields below are honored. Derived fields (instance vCPU /
 * memory, storage volume layout, pricing, upgrade flags) are always recomputed
 * from the levers and never overridden directly.
 */
export interface RecommendationOverrides {
  /** Overrides the version-upgrade target (maps to `recTargetVersion`). */
  targetVersion?: number;
  /**
   * Overrides the target platform (maps to `recTargetPlatform`). Legacy
   * combined values are normalized by `normalizeTargetPlatform` before they
   * reach here, so this is always platform-only.
   */
  targetPlatform?: RdsPlatform;
  /**
   * Overrides the license model (maps to `recLicenseModel`). Independent of
   * `targetPlatform`: a reviewer can force BYOM on an RDS recommendation, or
   * force License Included on a record the engine routed to BYOM.
   */
  licenseModel?: RdsLicenseModel;
  /** Overrides the selected RDS instance class (maps to `recInstanceType`). */
  instanceType?: string;
  /** Overrides the storage type (maps to `recStorageType`). */
  storageType?: StorageType;
  /** Overrides the total storage size in GB (maps to `recStorageSizeGB`). */
  storageSizeGB?: number;
  /** Overrides the provisioned IOPS (maps to `recStorageIOPS`). */
  storageIOPS?: number;
  /** Overrides the provisioned throughput in MiB/s (maps to `recStorageThroughputMiBps`). */
  storageThroughputMiBps?: number;
  /** Overrides the recommended edition (maps to `recEdition`). */
  edition?: Edition | SqlServerEdition;
  /** Overrides the migration strategy (maps to `recMigrationStrategy`). */
  migrationStrategy?: string;
  /** Overrides the read-replica instance class (maps to `recReadReplicaInstanceType`). */
  readReplicaInstanceType?: string;
  /** Overrides the number of read-replica instances (maps to `recReadReplicaCount`). */
  readReplicaCount?: number;
}

/**
 * The recommendation (`rec*`) field keys that may be manually overridden and
 * fed back into a re-assessment, paired with the `RecommendationOverrides`
 * property they map to. Used by the override-detection layer to translate a
 * record's stored value into a typed override object.
 */
export const RECOMMENDATION_OVERRIDE_KEYS: Record<
  string,
  keyof RecommendationOverrides
> = {
  recTargetVersion: 'targetVersion',
  recTargetPlatform: 'targetPlatform',
  recLicenseModel: 'licenseModel',
  recInstanceType: 'instanceType',
  recStorageType: 'storageType',
  recStorageSizeGB: 'storageSizeGB',
  recStorageIOPS: 'storageIOPS',
  recStorageThroughputMiBps: 'storageThroughputMiBps',
  recEdition: 'edition',
  recMigrationStrategy: 'migrationStrategy',
  recReadReplicaInstanceType: 'readReplicaInstanceType',
  recReadReplicaCount: 'readReplicaCount',
};

export interface AssessmentResult {
  versionUpgrade?: VersionUpgradeAssessmentResult;
  target?: TargetAssessmentResult;
  sizing?: RdsInstanceSpec;
  /** Read-replica sizing + pricing, present only when read replicas are required. */
  readReplica?: ReadReplicaSizing;
  edition?: SqlServerEdition;
  error?: {
    code: string;
    message: string;
    phase:
      | 'version-upgrade'
      | 'target-selection'
      | 'sizing'
      | 'edition-downgrade'
      | 'migration-decision';
  };
  eventTrail: string[];
}

export interface OracleAssessmentResult extends AssessmentResult {
  migration?: OracleMigrationDecisionOutput;
  /**
   * Stranded-EBS cost projection (§6.1.6) for the DataPump+DMS strategy: the
   * .dmp lands in the RDS instance's own storage (S3 -> EBS), which cannot be
   * shrunk afterwards. Present only when gp3 pricing was available for the
   * target region.
   */
  routeBCostProjection?: {
    strandedGbPerDb: number;
    retentionMonths: number;
    projectedCostUsd: number;
    exceedsThreshold: boolean;
  };
}

export interface SqlServerAssessmentResult extends AssessmentResult {
  migration?: SqlServerMigrationDecisionOutput;
}

export abstract class DatabaseAssessmentError extends Error {
  abstract name: string;
  constructor(
    public code: string,
    message: string,
    public phase:
      | 'version-upgrade'
      | 'target-selection'
      | 'sizing'
      | 'edition-downgrade'
      | 'migration-decision',
  ) {
    super(message);
  }
}

/**
 * The assessment error code extracted from a failed assessment result,
 * stored separately from the human-readable error message.
 */
export type AssessmentErrorCode = string;
