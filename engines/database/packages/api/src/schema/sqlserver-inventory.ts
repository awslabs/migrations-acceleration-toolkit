/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { DeploymentEnvironmentSchema } from '../assessment-workflows/types';
import { z } from 'zod';
import { AWS_REGION_RE, AWS_REGION_RULE } from './execution-settings';
import { type IInventoryRecord } from './inventory.js';

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Coerce a value to a string array (comma-separated).
 */
const csvListSchema = z
  .preprocess((val) => {
    if (Array.isArray(val))
      return val
        .map((s) => (typeof s === 'string' ? s.trim() : s))
        .filter((s) => s !== '');
    if (typeof val === 'string')
      return val
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    return [];
  }, z.array(z.string()))
  .describe('Comma-separated list of values');

/**
 * Coerce a value to boolean. Accepts: boolean, "Y"/"N", "true"/"false", 0/1.
 */
const coercedBoolean = z.preprocess((val) => {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') {
    const v = val.trim().toUpperCase();
    return v === 'Y' || v === 'TRUE' || v === '1';
  }
  if (typeof val === 'number') return val !== 0;
  return false;
}, z.boolean());

/** Non-negative float */
const nonNegFloat = z.number().min(0);

/** Non-negative integer */
const nonNegInt = z.number().int().min(0);

/** Percentage value 0-100 */
const percentageSchema = z.number().min(0);

/** The first SQL Server version MAT's native backup and restore SQL runs on. */
export const SQL_SERVER_2012 = 11;
/** The first SQL Server version that can back up straight to S3. */
export const SQL_SERVER_2022 = 16;

// ─── SQL Server Inventory Record Schema ──────────────────────────────────────

/**
 * Schema for a single SQL Server inventory record matching the
 * SQL Server migration input CSV specification.
 */
export const SqlServerInventoryRecordSchema = z
  .object({
    // ── Identity ─────────────────────────────────────────────────────────────
    serverName: z.string().min(1).describe('Server Name'),
    sourceEngine: z.literal('sqlserver').default('sqlserver'),
    migrationDatabases: csvListSchema
      .default([])
      .describe('User databases to migrate'),

    // ── Engine info ──────────────────────────────────────────────────────────
    sqlServerCurrentEdition: z
      .string()
      .min(1)
      .describe('SQL Server Current Edition'),
    sqlServerCurrentVersion: z
      .string()
      .min(1)
      .describe('SQL Server current Version (full version string)'),
    sqlServerEditionShort: z
      .string()
      .optional()
      .describe(
        'SQL Server edition: Enterprise, Standard, Web, Express or Developer',
      ),
    sqlServerSource: z.string().optional().describe('SQL Server Source'),

    // ── Feature flags ────────────────────────────────────────────────────────
    replication: coercedBoolean.describe('SQL Server Replication'),
    heterogeneousLinkedServer: coercedBoolean.describe(
      'Heterogeneous linked server',
    ),
    databaseLogShipping: coercedBoolean.describe('Database Log Shipping'),
    filestream: coercedBoolean.describe('FILESTREAM'),
    resourceGovernor: coercedBoolean.describe('Resource Governor'),
    serviceBrokerEndpoints: coercedBoolean.describe('Service Broker Endpoints'),
    nonStandardExtendedProc: coercedBoolean.describe(
      'Non Standard Extended Proc',
    ),
    tsqlEndpoints: coercedBoolean.describe('TSQL Endpoints'),
    polyBase: coercedBoolean.describe('PolyBase'),
    fileTable: coercedBoolean.describe('File Table'),
    bufferPoolExtension: coercedBoolean.describe('Buffer Pool Extension'),
    stretchDb: coercedBoolean.describe('Stretch DB'),
    trustWorthyOn: coercedBoolean.describe('Trust Worthy On'),
    serverSideTrigger: coercedBoolean.describe('Server Side Trigger'),
    rAndMachineLearning: coercedBoolean.describe('R & Machine Learning'),
    dataQualityServices: coercedBoolean.describe('Data Quality Services'),
    policyBasedManagement: coercedBoolean.describe('Policy Based Management'),
    clrEnabled: coercedBoolean.describe(
      'CLR Enabled (only supported in Ver 2016)',
    ),

    // ── Database scope ───────────────────────────────────────────────────────
    freeCheck: z.string().optional().describe('Free Check'),
    dbCountOver100: coercedBoolean.describe('DB count Over 100'),
    totalDbSizeGb: nonNegFloat.describe('Total DB Size in GB'),
    totalStorageGb: nonNegFloat.describe('Total Storage (GB)'),

    // ── HA / Availability ────────────────────────────────────────────────────
    alwaysOnAgEnabled: coercedBoolean.describe('Always ON AG enabled'),
    alwaysOnFciEnabled: coercedBoolean.describe('Always ON FCI enabled'),
    serverRoleDesc: z.string().min(1).describe('Server Role Desc'),
    readOnlyReplica: coercedBoolean.describe('Read Only Replica'),
    onlineIndexes: coercedBoolean.describe('Online Indexes'),

    // ── Pre-computed compatibility ───────────────────────────────────────────
    rdsCompatible: coercedBoolean.describe('RDS Compatible'),
    rdsCustomCompatible: coercedBoolean.describe('RDS Custom Compatible'),
    ec2Compatible: coercedBoolean.describe('EC2 Compatible'),
    elasticache: z.string().optional().describe('Elasticache recommendation'),

    // ── Enterprise features ──────────────────────────────────────────────────
    enterpriseLevelFeatureUsed: csvListSchema.describe(
      'Enterprise Level Feature Used',
    ),

    // ── Resource metrics ─────────────────────────────────────────────────────
    logicalCpuCount: nonNegInt.describe('Logical CPU Count'),
    maxMemorySettingsGb: nonNegFloat.describe('MaxMemorySettings GB'),
    collectionTime: nonNegInt.describe('Collection Time'),

    // ── Performance metrics ──────────────────────────────────────────────────
    cpuPressureUtilization: percentageSchema.describe(
      'CPU Pressure Utilization (%)',
    ),
    cpu95Percentile: percentageSchema.describe('CPU 95th Percentile'),
    totalCpuUtilization: percentageSchema.describe('Total CPU Utilization (%)'),
    serverMemoryUtilization: percentageSchema.describe(
      'Server Memory Utilization %',
    ),
    maxTotalIops: nonNegFloat.describe('MAX Total IOPS'),
    maxThroughputMb: nonNegFloat.describe('MAX Throughput (MB)'),
    minTotalIops: nonNegFloat.describe('MIN Total IOPS'),
    minThroughputMb: nonNegFloat.describe('MIN Throughput (MB)'),
    avgTotalIops: nonNegFloat.describe('AVG Total IOPS'),
    avgThroughputMb: nonNegFloat.describe('AVG Throughput (MB)'),

    // ── Normalized engine info ───────────────────────────────────────────────
    dbCount: nonNegInt.describe('Database count'),
    dbTotalSizeGb: nonNegFloat.describe('DB Total Size (GB)'),

    // ── Questionnaires ─────────────────────────────────────────────────────────
    isCOTSApplication: coercedBoolean.optional().describe('isCOTSApplication'),
    isCompatibleWithMinimumVersion: coercedBoolean
      .optional()
      .describe('isCompatibleWithMinimumVersion'),
    isCOTSApplicationCompatibleWithMinimumSupportedVersion: coercedBoolean
      .optional()
      .describe('isCOTSApplicationCompatibleWithMinimumSupportedVersion'),
    osLevelAccessRequired: coercedBoolean
      .optional()
      .describe('osLevelAccessRequired'),
    systemAccessRequired: coercedBoolean
      .optional()
      .describe('systemAccessRequired'),
    softwareAssuranceAvailable: coercedBoolean
      .optional()
      .describe('softwareAssuranceAvailable'),
    requiresSSRS: coercedBoolean.optional().describe('requiresSSRS'),
    requiresSSAS: coercedBoolean.optional().describe('requiresSSAS'),
    isReadReplicaRequired: coercedBoolean
      .optional()
      .describe('isReadReplicaRequired'),
    readReplicaCount: z.coerce
      .number()
      .int()
      .min(0)
      .max(100)
      .optional()
      .describe(
        'Number of read-replica instances required (0-100). Defaults to 0; ' +
          'set to 1 when "Require Read Replica" is Yes.',
      ),
    isRebuildingIndexesOnlineRequired: coercedBoolean
      .optional()
      .describe('isRebuildingIndexesOnlineRequired'),
    isUpgradeTo2019OrNewerPlanned: coercedBoolean
      .optional()
      .describe('isUpgradeTo2019OrNewerPlanned'),
    allTableHavePK: coercedBoolean.optional().describe('allTableHavePK'),
    minimalCutoverDowntimeRequired: coercedBoolean
      .optional()
      .describe('minimalCutoverDowntimeRequired'),
    usesSparseColumns: coercedBoolean.optional().describe('usesSparseColumns'),
    usesComputedColumns: coercedBoolean
      .optional()
      .describe('usesComputedColumns'),
    usesTemporalTables: coercedBoolean
      .optional()
      .describe('usesTemporalTables'),
    usesColumnLevelEncryption: coercedBoolean
      .optional()
      .describe('usesColumnLevelEncryption'),
    usesMemoryOptimizedTables: coercedBoolean
      .optional()
      .describe('usesMemoryOptimizedTables'),
    usesDelayedDurability: coercedBoolean
      .optional()
      .describe('usesDelayedDurability'),
    requireMultiAZ: coercedBoolean.optional().describe('requireMultiAZ'),
    targetAWSRegion: z
      .string()
      .regex(AWS_REGION_RE, { message: AWS_REGION_RULE })
      .optional()
      .describe('targetAWSRegion'),
    environment: DeploymentEnvironmentSchema.optional().describe(
      'Deployment environment',
    ),

    // ── Inclusion flag ───────────────────────────────────────────────────────
    included: coercedBoolean
      .default(true)
      .describe('Whether this server is included in assessment.'),

    // ── Assessment (populated later) ─────────────────────────────────────────
    assessmentStatus: z.string().optional().describe('Assessment status'),
    assessmentStatusReason: z
      .string()
      .optional()
      .describe('Assessment status reason'),
    assessmentErrorCode: z
      .string()
      .optional()
      .describe('Assessment error code'),
    assessmentEventTrail: z
      .preprocess((val) => {
        if (Array.isArray(val)) return val;
        if (typeof val === 'string')
          return val
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
        return [];
      }, z.array(z.string()))
      .optional()
      .describe('Assessment event trail'),

    // ── Recommendation (populated by assessment) ─────────────────────────────
    recTargetPlatform: z
      .string()
      .optional()
      .describe('Recommended target platform'),
    recLicenseModel: z
      .string()
      .optional()
      .describe('Recommended license model'),
    recTargetVersion: z
      .number()
      .optional()
      .describe('Recommended target version'),
    recIsUpgradeRequired: z
      .boolean()
      .optional()
      .describe('Is version upgrade required'),
    recUpgradeNotes: z.string().optional().describe('Version upgrade notes'),
    recEdition: z.string().optional().describe('Recommended edition'),
    recMigrationStrategy: z
      .string()
      .optional()
      .describe('Recommended migration strategy'),
    recInstanceType: z
      .string()
      .optional()
      .describe('Recommended RDS instance type'),
    recReadReplicaInstanceType: z
      .string()
      .optional()
      .describe('Recommended read-replica RDS instance type'),
    recReadReplicaCount: z
      .number()
      .optional()
      .describe('Recommended number of read-replica instances'),
    recInstanceVcpu: z
      .number()
      .optional()
      .describe('Recommended instance vCPU count'),
    recInstanceMemoryGib: z
      .number()
      .optional()
      .describe('Recommended instance memory (GiB)'),
    recPricingYearlyUSD: z
      .number()
      .optional()
      .describe('Recommended instance on-demand yearly cost (USD)'),
    recPricingRi1yrFullUpfrontYearlyUSD: z
      .number()
      .optional()
      .describe(
        'Recommended instance yearly cost (USD) with 1-year reserved instance, full upfront',
      ),
    recPricingRi3yrFullUpfrontYearlyUSD: z
      .number()
      .optional()
      .describe(
        'Recommended instance yearly cost (USD) with 3-year reserved instance, full upfront',
      ),
    recPricingRi3yrPartialUpfrontYearlyUSD: z
      .number()
      .optional()
      .describe(
        'Recommended instance yearly cost (USD) with 3-year reserved instance, partial upfront',
      ),
    recPricingRi3yrPartialUpfrontRecurringYearlyUSD: z
      .number()
      .optional()
      .describe(
        'Recurring yearly cost (USD) paid monthly for 3-year reserved instance, partial upfront (excludes the upfront payment)',
      ),
    recPricingSavingsPlan1yrYearlyUSD: z
      .number()
      .optional()
      .describe(
        'Recommended instance yearly cost (USD) with a 1-year, No Upfront RDS Database Savings Plan (instance price only; SQL Server license billed separately at on-demand)',
      ),
    recStorageYearlyUSD: z
      .number()
      .optional()
      .describe(
        'Estimated yearly storage cost (USD) including provisioned IOPS and throughput',
      ),
    recLicenseYearlyUSD: z
      .number()
      .optional()
      .describe(
        'Estimated yearly license cost (USD) for unbundled SQL Server instances (separately-billed Windows OS + SQL Server licenses). Already included in each recPricing*YearlyUSD total.',
      ),
    recUnbundledLicensing: z
      .boolean()
      .optional()
      .describe(
        'Whether the recommended SQL Server instance uses unbundled licensing (License Included, but the SQL Server + Windows OS licenses are billed separately per vCPU-hour rather than fused into the instance hourly rate). Maps to the AWS Pricing Calculator "Unbundled Licensing" field.',
      ),
    recSourceLaborYearlyUSD: z
      .number()
      .optional()
      .describe(
        'Estimated yearly labor cost (USD) to operate the source database, from the DBC calculator (AWS deployments only)',
      ),
    recTargetLaborYearlyUSD: z
      .number()
      .optional()
      .describe(
        'Estimated yearly labor cost (USD) to operate the recommended AWS target at its recommended vCPU count, from the DBC calculator (AWS deployments only)',
      ),
    recStorageType: z
      .string()
      .optional()
      .describe('Recommended storage type (gp3, gp2, io1, io2)'),
    recStorageSizeGB: z
      .number()
      .optional()
      .describe('Recommended storage size in GB'),
    recStorageIOPS: z
      .number()
      .optional()
      .describe('Recommended provisioned IOPS'),
    recStorageThroughputMiBps: z
      .number()
      .optional()
      .describe('Recommended provisioned throughput in MiB/s'),
    recRequireMultiAZ: z
      .boolean()
      .optional()
      .describe('Whether Multi-AZ deployment is required'),
  })
  .passthrough();

export type ISqlServerInventoryRecord = z.TypeOf<
  typeof SqlServerInventoryRecordSchema
>;

/**
 * SQL Server records are stored as inventory records, with their own fields
 * passed through.
 */
export function asSqlServerRecord(
  record: IInventoryRecord,
): ISqlServerInventoryRecord {
  return record as unknown as ISqlServerInventoryRecord;
}

/**
 * Default values assumed for the SQL Server user-questionnaire fields when the
 * uploaded inventory file does not supply them (column absent).
 *
 * Applied at parse time (see `discovery.ts`) so the assumed defaults are
 * persisted on the record and therefore visible in the Edit Inventory form and
 * the inventory table — and used for assessment. The values MUST match the
 * `?? default` fallbacks in `assessment.ts` `assessSqlServerRecord`. Note the
 * divergence from Oracle: `isCompatibleWithMinimumVersion` defaults to `true`.
 * `targetAWSRegion` is defaulted to `us-east-1` separately at parse time and
 * `environment` intentionally has no default. `isReadReplicaRequired` and
 * `isRebuildingIndexesOnlineRequired` additionally fall back to the legacy
 * `readOnlyReplica` / `onlineIndexes` fields before this default (handled in
 * `discovery.ts`), matching the assessment fallback chain.
 */
export const SQLSERVER_QUESTIONNAIRE_DEFAULTS: Partial<ISqlServerInventoryRecord> =
  {
    isCOTSApplication: false,
    isCompatibleWithMinimumVersion: true,
    isCOTSApplicationCompatibleWithMinimumSupportedVersion: false,
    osLevelAccessRequired: false,
    systemAccessRequired: false,
    softwareAssuranceAvailable: false,
    requiresSSRS: false,
    requiresSSAS: false,
    isReadReplicaRequired: false,
    readReplicaCount: 0,
    isRebuildingIndexesOnlineRequired: false,
    isUpgradeTo2019OrNewerPlanned: false,
    minimalCutoverDowntimeRequired: false,
    requireMultiAZ: false,
  };

// ─── CSV field metadata ──────────────────────────────────────────────────────

export type SqlServerCsvFieldType =
  | 'string'
  | 'boolean'
  | 'integer'
  | 'float'
  | 'percentage'
  | 'list';

export type SqlServerCsvFieldDef = {
  fieldName: keyof ISqlServerInventoryRecord;
} & (
  | { type: SqlServerCsvFieldType; optional: boolean; explicitNone?: never }
  | {
      type: 'list';
      optional: false;
      /** A required list every row must give a value or "None" in, or the row is refused. */
      explicitNone: true;
    }
);

/**
 * Mapping from SQL Server CSV column headers to internal field names.
 * Keys match the CSV header names exactly (including spaces and special chars).
 */
export const SQLSERVER_CSV_FIELD_DEFS: Record<string, SqlServerCsvFieldDef> = {
  'Server Name': { fieldName: 'serverName', type: 'string', optional: false },
  'Migration Databases': {
    fieldName: 'migrationDatabases',
    type: 'list',
    optional: false,
    explicitNone: true,
  },
  'SQL Server Current Edition': {
    fieldName: 'sqlServerCurrentEdition',
    type: 'string',
    optional: false,
  },
  'SQL Server current Version': {
    fieldName: 'sqlServerCurrentVersion',
    type: 'string',
    optional: false,
  },
  'Sql server Source': {
    fieldName: 'sqlServerSource',
    type: 'string',
    optional: true,
  },
  'SQL Server Replication': {
    fieldName: 'replication',
    type: 'boolean',
    optional: false,
  },
  'Heterogeneous linked server': {
    fieldName: 'heterogeneousLinkedServer',
    type: 'boolean',
    optional: false,
  },
  'Database Log Shipping': {
    fieldName: 'databaseLogShipping',
    type: 'boolean',
    optional: false,
  },
  FILESTREAM: { fieldName: 'filestream', type: 'boolean', optional: false },
  'Resource Governor': {
    fieldName: 'resourceGovernor',
    type: 'boolean',
    optional: false,
  },
  'Service Broker Endpoints': {
    fieldName: 'serviceBrokerEndpoints',
    type: 'boolean',
    optional: false,
  },
  'Non Standard Extended Proc': {
    fieldName: 'nonStandardExtendedProc',
    type: 'boolean',
    optional: false,
  },
  'TSQL Endpoints': {
    fieldName: 'tsqlEndpoints',
    type: 'boolean',
    optional: false,
  },
  PolyBase: { fieldName: 'polyBase', type: 'boolean', optional: false },
  'File Table': { fieldName: 'fileTable', type: 'boolean', optional: false },
  'buffer Pool Extension': {
    fieldName: 'bufferPoolExtension',
    type: 'boolean',
    optional: false,
  },
  'Stretch DB': { fieldName: 'stretchDb', type: 'boolean', optional: false },
  'Trust Worthy On': {
    fieldName: 'trustWorthyOn',
    type: 'boolean',
    optional: false,
  },
  'Server Side Trigger': {
    fieldName: 'serverSideTrigger',
    type: 'boolean',
    optional: false,
  },
  'R & Machine Learning': {
    fieldName: 'rAndMachineLearning',
    type: 'boolean',
    optional: false,
  },
  'Data Quality Services': {
    fieldName: 'dataQualityServices',
    type: 'boolean',
    optional: false,
  },
  'Policy Based Management': {
    fieldName: 'policyBasedManagement',
    type: 'boolean',
    optional: false,
  },
  'CLR Enabled (only supported in Ver 2016)': {
    fieldName: 'clrEnabled',
    type: 'boolean',
    optional: false,
  },
  'Free Check': { fieldName: 'freeCheck', type: 'string', optional: true },
  'DB count Over 100': {
    fieldName: 'dbCountOver100',
    type: 'boolean',
    optional: false,
  },
  'Total DB Size in GB': {
    fieldName: 'totalDbSizeGb',
    type: 'float',
    optional: false,
  },
  'Total Storage(GB)': {
    fieldName: 'totalStorageGb',
    type: 'float',
    optional: false,
  },
  'Always ON AG enabled': {
    fieldName: 'alwaysOnAgEnabled',
    type: 'boolean',
    optional: false,
  },
  'Always ON FCI enabled': {
    fieldName: 'alwaysOnFciEnabled',
    type: 'boolean',
    optional: false,
  },
  'Server Role Desc': {
    fieldName: 'serverRoleDesc',
    type: 'string',
    optional: false,
  },
  'Read Only Replica': {
    fieldName: 'readOnlyReplica',
    type: 'boolean',
    optional: false,
  },
  'Online Indexes': {
    fieldName: 'onlineIndexes',
    type: 'boolean',
    optional: true,
  },
  'RDS Compatible': {
    fieldName: 'rdsCompatible',
    type: 'boolean',
    optional: false,
  },
  'RDS Custom Compatible': {
    fieldName: 'rdsCustomCompatible',
    type: 'boolean',
    optional: false,
  },
  'EC2 Compatible': {
    fieldName: 'ec2Compatible',
    type: 'boolean',
    optional: false,
  },
  Elasticache: { fieldName: 'elasticache', type: 'string', optional: true },
  'Enterprise Level Feature Used': {
    fieldName: 'enterpriseLevelFeatureUsed',
    type: 'list',
    optional: false,
  },
  'Logical CPU Count': {
    fieldName: 'logicalCpuCount',
    type: 'integer',
    optional: false,
  },
  'MaxMemorySettings GB': {
    fieldName: 'maxMemorySettingsGb',
    type: 'float',
    optional: false,
  },
  'Collection Time': {
    fieldName: 'collectionTime',
    type: 'integer',
    optional: false,
  },
  'CPU Pressure Utilization(%)': {
    fieldName: 'cpuPressureUtilization',
    type: 'percentage',
    optional: false,
  },
  CPu95Percentile: {
    fieldName: 'cpu95Percentile',
    type: 'percentage',
    optional: false,
  },
  'Total CPU Utilization(%)': {
    fieldName: 'totalCpuUtilization',
    type: 'percentage',
    optional: false,
  },
  'Server Memory Utlization%': {
    fieldName: 'serverMemoryUtilization',
    type: 'percentage',
    optional: false,
  },
  MAX_Totaliops: {
    fieldName: 'maxTotalIops',
    type: 'float',
    optional: false,
  },
  'MAX_ThroughPut(MB)': {
    fieldName: 'maxThroughputMb',
    type: 'float',
    optional: false,
  },
  MIN_Totaliops: {
    fieldName: 'minTotalIops',
    type: 'float',
    optional: false,
  },
  'MIN_ThroughPut(MB)': {
    fieldName: 'minThroughputMb',
    type: 'float',
    optional: false,
  },
  AVG_Totaliops: {
    fieldName: 'avgTotalIops',
    type: 'float',
    optional: false,
  },
  'AVG_ThroughPut(MB)': {
    fieldName: 'avgThroughputMb',
    type: 'float',
    optional: false,
  },
  'SQl server edition': {
    fieldName: 'sqlServerEditionShort',
    type: 'string',
    optional: false,
  },
  DBCount: { fieldName: 'dbCount', type: 'integer', optional: false },
  'DBTtoalSize(GB)': {
    fieldName: 'dbTotalSizeGb',
    type: 'float',
    optional: false,
  },
  // Questionnaires
  isCOTSApplication: {
    fieldName: 'isCOTSApplication',
    type: 'boolean',
    optional: true,
  },
  isCompatibleWithMinimumVersion: {
    fieldName: 'isCompatibleWithMinimumVersion',
    type: 'boolean',
    optional: true,
  },
  isCOTSApplicationCompatibleWithMinimumSupportedVersion: {
    fieldName: 'isCOTSApplicationCompatibleWithMinimumSupportedVersion',
    type: 'boolean',
    optional: true,
  },
  osLevelAccessRequired: {
    fieldName: 'osLevelAccessRequired',
    type: 'boolean',
    optional: true,
  },
  systemAccessRequired: {
    fieldName: 'systemAccessRequired',
    type: 'boolean',
    optional: true,
  },
  softwareAssuranceAvailable: {
    fieldName: 'softwareAssuranceAvailable',
    type: 'boolean',
    optional: true,
  },
  requiresSSRS: {
    fieldName: 'requiresSSRS',
    type: 'boolean',
    optional: true,
  },
  requiresSSAS: {
    fieldName: 'requiresSSAS',
    type: 'boolean',
    optional: true,
  },
  isReadReplicaRequired: {
    fieldName: 'isReadReplicaRequired',
    type: 'boolean',
    optional: true,
  },
  readReplicaCount: {
    fieldName: 'readReplicaCount',
    type: 'integer',
    optional: true,
  },
  isRebuildingIndexesOnlineRequired: {
    fieldName: 'isRebuildingIndexesOnlineRequired',
    type: 'boolean',
    optional: true,
  },
  isUpgradeTo2019OrNewerPlanned: {
    fieldName: 'isUpgradeTo2019OrNewerPlanned',
    type: 'boolean',
    optional: true,
  },
  allTableHavePK: {
    fieldName: 'allTableHavePK',
    type: 'boolean',
    optional: true,
  },
  minimalCutoverDowntimeRequired: {
    fieldName: 'minimalCutoverDowntimeRequired',
    type: 'boolean',
    optional: true,
  },
  usesSparseColumns: {
    fieldName: 'usesSparseColumns',
    type: 'boolean',
    optional: true,
  },
  usesComputedColumns: {
    fieldName: 'usesComputedColumns',
    type: 'boolean',
    optional: true,
  },
  usesTemporalTables: {
    fieldName: 'usesTemporalTables',
    type: 'boolean',
    optional: true,
  },
  usesColumnLevelEncryption: {
    fieldName: 'usesColumnLevelEncryption',
    type: 'boolean',
    optional: true,
  },
  usesMemoryOptimizedTables: {
    fieldName: 'usesMemoryOptimizedTables',
    type: 'boolean',
    optional: true,
  },
  usesDelayedDurability: {
    fieldName: 'usesDelayedDurability',
    type: 'boolean',
    optional: true,
  },
  requireMultiAZ: {
    fieldName: 'requireMultiAZ',
    type: 'boolean',
    optional: true,
  },
  targetAWSRegion: {
    fieldName: 'targetAWSRegion',
    type: 'string',
    optional: true,
  },
  Environment: {
    fieldName: 'environment',
    type: 'string',
    optional: true,
  },
};

/**
 * Required SQL Server CSV headers.
 */
export const SQLSERVER_REQUIRED_CSV_HEADERS: string[] = Object.entries(
  SQLSERVER_CSV_FIELD_DEFS,
)
  .filter(([, def]) => !def.optional)
  .map(([header]) => header);

/**
 * All recognised SQL Server CSV headers.
 */
export const SQLSERVER_ALL_CSV_HEADERS: string[] = Object.keys(
  SQLSERVER_CSV_FIELD_DEFS,
);

// ─── Assessment-protected field keys ─────────────────────────────────────────

/**
 * Assessment status fields — populated by the assessment engine.
 */
export const SQLSERVER_ASSESSMENT_STATUS_FIELDS: (keyof ISqlServerInventoryRecord)[] =
  ['assessmentStatus', 'assessmentStatusReason', 'assessmentErrorCode'];

/**
 * Recommendation fields — populated by the assessment engine.
 */
export const SQLSERVER_RECOMMENDATION_FIELDS: (keyof ISqlServerInventoryRecord)[] =
  [
    'recTargetPlatform',
    'recLicenseModel',
    'recTargetVersion',
    'recIsUpgradeRequired',
    'recUpgradeNotes',
    'recEdition',
    'recMigrationStrategy',
    'recInstanceType',
    'recReadReplicaInstanceType',
    'recReadReplicaCount',
    'recInstanceVcpu',
    'recInstanceMemoryGib',
    'recStorageVolumeCount',
    'recStoragePerVolumeGiB',
    'recRequireMultiAZ',
  ];

/**
 * All assessment-related fields that should be protected from user edits.
 */
export const SQLSERVER_PROTECTED_ASSESSMENT_FIELDS: Set<string> = new Set([
  ...SQLSERVER_ASSESSMENT_STATUS_FIELDS,
  ...SQLSERVER_RECOMMENDATION_FIELDS,
] as string[]);
