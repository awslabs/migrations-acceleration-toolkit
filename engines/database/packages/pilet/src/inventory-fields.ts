/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Shared inventory field definitions used by Discovery and ReviewInventory pilet components.
 *
 * Structure:
 *   1. COMMON_FIELDS / COMMON_FIELD_GROUPS — fields shared by both Oracle and SQL Server
 *   2. ORACLE_ONLY_FIELDS / ORACLE_ONLY_FIELD_GROUPS — Oracle-specific
 *   3. SQLSERVER_ONLY_FIELDS / SQLSERVER_ONLY_FIELD_GROUPS — SQL Server-specific
 *   4. FIELDS / FIELD_GROUPS — full Oracle set (common + oracle-only), public API unchanged
 *   5. SQLSERVER_FIELDS / SQLSERVER_FIELD_GROUPS — full SQL Server set (common + ss-only)
 *
 * The InventoryRecord type is imported from the backend schema to ensure
 * a single source of truth for the record shape across frontend and backend.
 *
 * Labels and descriptions are i18n translation keys (namespace: engine-database).
 */

import type { IInventoryRecord } from '@mat/engine-database-api';
// Import the lever-field list from the schema module's subpath rather than the
// package barrel: the barrel re-exports `appRouter`, which pulls server-only
// deps (aws-xray-sdk, better-sqlite3, …) into the browser bundle. The schema
// module only depends on zod, so this stays browser-safe.
import { RECOMMENDATION_OVERRIDE_FIELDS } from '@mat/engine-database-api/dist/schema/inventory.js';

/**
 * Re-export the backend IInventoryRecord as InventoryRecord for use
 * throughout the pilet components.
 */
export type InventoryRecord = IInventoryRecord;

export interface FieldDef {
  key: keyof InventoryRecord | string;
  /** Translation key for the field label (e.g. 'fields.dbIdentifier.label') */
  labelKey: string;
  /** Translation key for the field description */
  descriptionKey: string;
  type: 'string' | 'number' | 'boolean' | 'list' | 'enum';
  options?: { label: string; value: string }[];
}

/** Logical grouping of fields for the edit modal UI */
export interface FieldGroup {
  /** Translation key for the section heading */
  titleKey: string;
  /** Translation key for optional description shown below the heading */
  descriptionKey?: string;
  /** Field keys that belong to this group */
  fields: (keyof InventoryRecord)[];
  /** Number of columns for ColumnLayout (default 1) */
  columns?: 1 | 2 | 3 | 4;
}

// ─── Common Field Definitions ─────────────────────────────────────────────────
// Fields that appear in both Oracle and SQL Server inventory records.

const COMMON_FIELDS: FieldDef[] = [
  // ── Identity ─────────────────────────────────────────────────────────────────
  {
    key: 'dbIdentifier',
    labelKey: 'fields.dbIdentifier.label',
    descriptionKey: 'fields.dbIdentifier.description',
    type: 'string',
  },

  // ── Shared questionnaire ──────────────────────────────────────────────────────
  {
    key: 'isCompatibleWithMinimumVersion',
    labelKey: 'fields.isCompatibleWithMinimumVersion.label',
    descriptionKey: 'fields.isCompatibleWithMinimumVersion.description',
    type: 'boolean',
  },
  {
    key: 'isCOTSApplicationCompatibleWithMinimumSupportedVersion',
    labelKey:
      'fields.isCOTSApplicationCompatibleWithMinimumSupportedVersion.label',
    descriptionKey:
      'fields.isCOTSApplicationCompatibleWithMinimumSupportedVersion.description',
    type: 'boolean',
  },
  {
    key: 'osLevelAccessRequired',
    labelKey: 'fields.osLevelAccessRequired.label',
    descriptionKey: 'fields.osLevelAccessRequired.description',
    type: 'boolean',
  },
  {
    key: 'systemAccessRequired',
    labelKey: 'fields.systemAccessRequired.label',
    descriptionKey: 'fields.systemAccessRequired.description',
    type: 'boolean',
  },
  {
    key: 'isReadReplicaRequired',
    labelKey: 'fields.isReadReplicaRequired.label',
    descriptionKey: 'fields.isReadReplicaRequired.description',
    type: 'boolean',
  },
  {
    key: 'readReplicaCount',
    labelKey: 'fields.readReplicaCount.label',
    descriptionKey: 'fields.readReplicaCount.description',
    type: 'number',
  },
  {
    key: 'minimalCutoverDowntimeRequired',
    labelKey: 'fields.minimalCutoverDowntimeRequired.label',
    descriptionKey: 'fields.minimalCutoverDowntimeRequired.description',
    type: 'boolean',
  },
  {
    key: 'requireMultiAZ',
    labelKey: 'fields.requireMultiAZ.label',
    descriptionKey: 'fields.requireMultiAZ.description',
    type: 'boolean',
  },
  {
    key: 'targetAWSRegion',
    labelKey: 'fields.targetAWSRegion.label',
    descriptionKey: 'fields.targetAWSRegion.description',
    type: 'string',
  },
  {
    key: 'targetVpcCidr',
    labelKey: 'fields.targetVpcCidr.label',
    descriptionKey: 'fields.targetVpcCidr.description',
    type: 'string',
  },
  {
    key: 'environment',
    labelKey: 'fields.environment.label',
    descriptionKey: 'fields.environment.description',
    type: 'enum',
    options: [
      { label: 'Production', value: 'prod' },
      { label: 'Non-production', value: 'non-prod' },
    ],
  },

  // ── Tags & inclusion ──────────────────────────────────────────────────────────
  {
    key: 'tags',
    labelKey: 'fields.tags.label',
    descriptionKey: 'fields.tags.description',
    type: 'list',
  },
  {
    key: 'included',
    labelKey: 'fields.included.label',
    descriptionKey: 'fields.included.description',
    type: 'boolean',
  },

  // ── Assessment status ─────────────────────────────────────────────────────────
  {
    key: 'assessmentStatus',
    labelKey: 'fields.assessmentStatus.label',
    descriptionKey: 'fields.assessmentStatus.description',
    type: 'string',
  },
  {
    key: 'assessmentErrorCode',
    labelKey: 'fields.assessmentErrorCode.label',
    descriptionKey: 'fields.assessmentErrorCode.description',
    type: 'string',
  },
  {
    key: 'assessmentStatusReason',
    labelKey: 'fields.assessmentStatusReason.label',
    descriptionKey: 'fields.assessmentStatusReason.description',
    type: 'string',
  },
  {
    key: 'assessmentEventTrail',
    labelKey: 'fields.assessmentEventTrail.label',
    descriptionKey: 'fields.assessmentEventTrail.description',
    type: 'list',
  },

  // ── Recommendations ───────────────────────────────────────────────────────────
  // Both of these are override levers, so a free-text box invited values the
  // engine then had to defend itself against ('BYOM', 'li ', 'License
  // Included', a typo'd platform) — the cause of a whole family of wrong
  // labels, wrong colours and silently-dropped overrides. Constrained to the
  // engine's vocabulary at the point of entry instead, following
  // `recStorageRoute`.
  {
    key: 'recTargetPlatform',
    labelKey: 'fields.recTargetPlatform.label',
    descriptionKey: 'fields.recTargetPlatform.description',
    type: 'enum',
    options: [
      { label: 'Amazon RDS (rds)', value: 'rds' },
      { label: 'Amazon RDS Custom (rds-custom)', value: 'rds-custom' },
      { label: 'Amazon EC2 (ec2)', value: 'ec2' },
    ],
  },
  {
    key: 'recLicenseModel',
    labelKey: 'fields.recLicenseModel.label',
    descriptionKey: 'fields.recLicenseModel.description',
    type: 'enum',
    options: [
      { label: 'License Included (li)', value: 'li' },
      { label: 'Bring Your Own Media (byom)', value: 'byom' },
      { label: 'Bring Your Own License (byol)', value: 'byol' },
    ],
  },
  {
    key: 'recTargetVersion',
    labelKey: 'fields.recTargetVersion.label',
    descriptionKey: 'fields.recTargetVersion.description',
    type: 'number',
  },
  {
    key: 'recIsUpgradeRequired',
    labelKey: 'fields.recIsUpgradeRequired.label',
    descriptionKey: 'fields.recIsUpgradeRequired.description',
    type: 'boolean',
  },
  {
    key: 'recUpgradeNotes',
    labelKey: 'fields.recUpgradeNotes.label',
    descriptionKey: 'fields.recUpgradeNotes.description',
    type: 'string',
  },
  {
    key: 'recEdition',
    labelKey: 'fields.recEdition.label',
    descriptionKey: 'fields.recEdition.description',
    type: 'string',
  },
  {
    key: 'recMigrationStrategy',
    labelKey: 'fields.recMigrationStrategy.label',
    descriptionKey: 'fields.recMigrationStrategy.description',
    type: 'string',
  },
  {
    key: 'recInstanceType',
    labelKey: 'fields.recInstanceType.label',
    descriptionKey: 'fields.recInstanceType.description',
    type: 'string',
  },
  {
    key: 'recReadReplicaInstanceType',
    labelKey: 'fields.recReadReplicaInstanceType.label',
    descriptionKey: 'fields.recReadReplicaInstanceType.description',
    type: 'string',
  },
  {
    key: 'recReadReplicaCount',
    labelKey: 'fields.recReadReplicaCount.label',
    descriptionKey: 'fields.recReadReplicaCount.description',
    type: 'number',
  },
  {
    key: 'recInstanceVcpu',
    labelKey: 'fields.recInstanceVcpu.label',
    descriptionKey: 'fields.recInstanceVcpu.description',
    type: 'number',
  },
  {
    key: 'recInstanceMemoryGib',
    labelKey: 'fields.recInstanceMemoryGib.label',
    descriptionKey: 'fields.recInstanceMemoryGib.description',
    type: 'number',
  },
  {
    key: 'recPricingYearlyUSD',
    labelKey: 'fields.recPricingYearlyUSD.label',
    descriptionKey: 'fields.recPricingYearlyUSD.description',
    type: 'number',
  },
  {
    key: 'recPricingRi1yrFullUpfrontYearlyUSD',
    labelKey: 'fields.recPricingRi1yrFullUpfrontYearlyUSD.label',
    descriptionKey: 'fields.recPricingRi1yrFullUpfrontYearlyUSD.description',
    type: 'number',
  },
  {
    key: 'recPricingRi3yrFullUpfrontYearlyUSD',
    labelKey: 'fields.recPricingRi3yrFullUpfrontYearlyUSD.label',
    descriptionKey: 'fields.recPricingRi3yrFullUpfrontYearlyUSD.description',
    type: 'number',
  },
  {
    key: 'recPricingRi3yrPartialUpfrontYearlyUSD',
    labelKey: 'fields.recPricingRi3yrPartialUpfrontYearlyUSD.label',
    descriptionKey: 'fields.recPricingRi3yrPartialUpfrontYearlyUSD.description',
    type: 'number',
  },
  {
    key: 'recPricingRi3yrPartialUpfrontRecurringYearlyUSD',
    labelKey: 'fields.recPricingRi3yrPartialUpfrontRecurringYearlyUSD.label',
    descriptionKey:
      'fields.recPricingRi3yrPartialUpfrontRecurringYearlyUSD.description',
    type: 'number',
  },
  {
    key: 'recPricingSavingsPlan1yrYearlyUSD',
    labelKey: 'fields.recPricingSavingsPlan1yrYearlyUSD.label',
    descriptionKey: 'fields.recPricingSavingsPlan1yrYearlyUSD.description',
    type: 'number',
  },
  {
    key: 'recStorageYearlyUSD',
    labelKey: 'fields.recStorageYearlyUSD.label',
    descriptionKey: 'fields.recStorageYearlyUSD.description',
    type: 'number',
  },
  // Labor cost from the DBC calculator (AWS deployments only). Shared by both
  // engines: the review table resolves every recommendation column through
  // the engine's field list, so a definition missing for one engine crashes
  // the page as soon as the assessment carries a labor figure.
  {
    key: 'recSourceLaborYearlyUSD',
    labelKey: 'fields.recSourceLaborYearlyUSD.label',
    descriptionKey: 'fields.recSourceLaborYearlyUSD.description',
    type: 'number',
  },
  {
    key: 'recTargetLaborYearlyUSD',
    labelKey: 'fields.recTargetLaborYearlyUSD.label',
    descriptionKey: 'fields.recTargetLaborYearlyUSD.description',
    type: 'number',
  },
  {
    key: 'recStorageType',
    labelKey: 'fields.recStorageType.label',
    descriptionKey: 'fields.recStorageType.description',
    type: 'string',
  },
  {
    key: 'recStorageSizeGB',
    labelKey: 'fields.recStorageSizeGB.label',
    descriptionKey: 'fields.recStorageSizeGB.description',
    type: 'number',
  },
  {
    key: 'recStorageIOPS',
    labelKey: 'fields.recStorageIOPS.label',
    descriptionKey: 'fields.recStorageIOPS.description',
    type: 'number',
  },
  {
    key: 'recStorageThroughputMiBps',
    labelKey: 'fields.recStorageThroughputMiBps.label',
    descriptionKey: 'fields.recStorageThroughputMiBps.description',
    type: 'number',
  },
  {
    key: 'recStorageVolumeCount',
    labelKey: 'fields.recStorageVolumeCount.label',
    descriptionKey: 'fields.recStorageVolumeCount.description',
    type: 'number',
  },
  {
    key: 'recStoragePerVolumeGiB',
    labelKey: 'fields.recStoragePerVolumeGiB.label',
    descriptionKey: 'fields.recStoragePerVolumeGiB.description',
    type: 'number',
  },
  {
    key: 'recRequireMultiAZ',
    labelKey: 'fields.recRequireMultiAZ.label',
    descriptionKey: 'fields.recRequireMultiAZ.description',
    type: 'boolean',
  },
  {
    key: 'recRouteBStrandedGbPerDb',
    labelKey: 'fields.recRouteBStrandedGbPerDb.label',
    descriptionKey: 'fields.recRouteBStrandedGbPerDb.description',
    type: 'number',
  },
  {
    key: 'recRouteBProjectedCostUsd',
    labelKey: 'fields.recRouteBProjectedCostUsd.label',
    descriptionKey: 'fields.recRouteBProjectedCostUsd.description',
    type: 'number',
  },
  {
    key: 'recRouteBExceedsCostThreshold',
    labelKey: 'fields.recRouteBExceedsCostThreshold.label',
    descriptionKey: 'fields.recRouteBExceedsCostThreshold.description',
    type: 'boolean',
  },
];

/** Shared field groups used by both Oracle and SQL Server edit modals */
const COMMON_FIELD_GROUPS: FieldGroup[] = [
  {
    titleKey: 'fieldGroups.assessmentRecommendation.title',
    descriptionKey: 'fieldGroups.assessmentRecommendation.description',
    fields: [
      'assessmentStatus',
      'assessmentStatusReason',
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
      'recStorageType',
      'recStorageSizeGB',
      'recStorageIOPS',
      'recStorageThroughputMiBps',
      'recStorageVolumeCount',
      'recStoragePerVolumeGiB',
      'recRequireMultiAZ',
      'recRouteBStrandedGbPerDb',
      'recRouteBProjectedCostUsd',
      'recRouteBExceedsCostThreshold',
    ],
  },
  {
    titleKey: 'fieldGroups.tags.title',
    descriptionKey: 'fieldGroups.tags.description',
    fields: ['tags'],
  },
];

// ─── Oracle-Only Field Definitions ───────────────────────────────────────────

const ORACLE_ONLY_FIELDS: FieldDef[] = [
  // ── Cluster scope ─────────────────────────────────────────────────────────────
  {
    key: 'clusterName',
    labelKey: 'fields.clusterName.label',
    descriptionKey: 'fields.clusterName.description',
    type: 'string',
  },
  {
    key: 'cdbName',
    labelKey: 'fields.cdbName.label',
    descriptionKey: 'fields.cdbName.description',
    type: 'string',
  },
  {
    key: 'sourceServiceName',
    labelKey: 'fields.sourceServiceName.label',
    descriptionKey: 'fields.sourceServiceName.description',
    type: 'string',
  },
  {
    key: 'migrationSchemas',
    labelKey: 'fields.migrationSchemas.label',
    descriptionKey: 'fields.migrationSchemas.description',
    type: 'list',
  },
  {
    key: 'dbEngineVersion',
    labelKey: 'fields.dbEngineVersion.label',
    descriptionKey: 'fields.dbEngineVersion.description',
    type: 'string',
  },
  {
    key: 'dbEngineEdition',
    labelKey: 'fields.dbEngineEdition.label',
    descriptionKey: 'fields.dbEngineEdition.description',
    type: 'string',
  },
  {
    key: 'nodeCount',
    labelKey: 'fields.nodeCount.label',
    descriptionKey: 'fields.nodeCount.description',
    type: 'number',
  },
  {
    key: 'pdbCount',
    labelKey: 'fields.pdbCount.label',
    descriptionKey: 'fields.pdbCount.description',
    type: 'number',
  },

  // ── DB scope — memory & storage ───────────────────────────────────────────────
  {
    key: 'sgaPgaTotalGb',
    labelKey: 'fields.sgaPgaTotalGb.label',
    descriptionKey: 'fields.sgaPgaTotalGb.description',
    type: 'number',
  },
  {
    key: 'storageAllocatedGb',
    labelKey: 'fields.storageAllocatedGb.label',
    descriptionKey: 'fields.storageAllocatedGb.description',
    type: 'number',
  },
  {
    key: 'storageUsedGb',
    labelKey: 'fields.storageUsedGb.label',
    descriptionKey: 'fields.storageUsedGb.description',
    type: 'number',
  },

  // ── DB scope — objects ────────────────────────────────────────────────────────
  {
    key: 'tableCount',
    labelKey: 'fields.tableCount.label',
    descriptionKey: 'fields.tableCount.description',
    type: 'number',
  },
  {
    key: 'viewCount',
    labelKey: 'fields.viewCount.label',
    descriptionKey: 'fields.viewCount.description',
    type: 'number',
  },
  {
    key: 'indexCount',
    labelKey: 'fields.indexCount.label',
    descriptionKey: 'fields.indexCount.description',
    type: 'number',
  },
  {
    key: 'storedProcCount',
    labelKey: 'fields.storedProcCount.label',
    descriptionKey: 'fields.storedProcCount.description',
    type: 'number',
  },
  {
    key: 'functionCount',
    labelKey: 'fields.functionCount.label',
    descriptionKey: 'fields.functionCount.description',
    type: 'number',
  },
  {
    key: 'triggerCount',
    labelKey: 'fields.triggerCount.label',
    descriptionKey: 'fields.triggerCount.description',
    type: 'number',
  },
  {
    key: 'tablesWithoutPk',
    labelKey: 'fields.tablesWithoutPk.label',
    descriptionKey: 'fields.tablesWithoutPk.description',
    type: 'number',
  },
  {
    key: 'tablesWithoutPkTables',
    labelKey: 'fields.tablesWithoutPkTables.label',
    descriptionKey: 'fields.tablesWithoutPkTables.description',
    type: 'list',
  },
  {
    key: 'tablesWithoutKeyCount',
    labelKey: 'fields.tablesWithoutKeyCount.label',
    descriptionKey: 'fields.tablesWithoutKeyCount.description',
    type: 'number',
  },
  {
    key: 'tablesWithoutKey',
    labelKey: 'fields.tablesWithoutKey.label',
    descriptionKey: 'fields.tablesWithoutKey.description',
    type: 'list',
  },
  {
    key: 'dmsUnsupportedTypeTableCount',
    labelKey: 'fields.dmsUnsupportedTypeTableCount.label',
    descriptionKey: 'fields.dmsUnsupportedTypeTableCount.description',
    type: 'number',
  },
  {
    key: 'dmsUnsupportedTypeTables',
    labelKey: 'fields.dmsUnsupportedTypeTables.label',
    descriptionKey: 'fields.dmsUnsupportedTypeTables.description',
    type: 'list',
  },

  // ── DB scope — features & components ─────────────────────────────────────────
  {
    key: 'featureUsage',
    labelKey: 'fields.featureUsage.label',
    descriptionKey: 'fields.featureUsage.description',
    type: 'list',
  },
  {
    key: 'dbLinkCount',
    labelKey: 'fields.dbLinkCount.label',
    descriptionKey: 'fields.dbLinkCount.description',
    type: 'number',
  },
  {
    key: 'saPrivilegeCount',
    labelKey: 'fields.saPrivilegeCount.label',
    descriptionKey: 'fields.saPrivilegeCount.description',
    type: 'number',
  },
  {
    key: 'jobCount',
    labelKey: 'fields.jobCount.label',
    descriptionKey: 'fields.jobCount.description',
    type: 'number',
  },
  {
    key: 'biComponents',
    labelKey: 'fields.biComponents.label',
    descriptionKey: 'fields.biComponents.description',
    type: 'list',
  },
  {
    key: 'haSetup',
    labelKey: 'fields.haSetup.label',
    descriptionKey: 'fields.haSetup.description',
    type: 'string',
  },
  {
    key: 'eeFeatureUsage',
    labelKey: 'fields.eeFeatureUsage.label',
    descriptionKey: 'fields.eeFeatureUsage.description',
    type: 'list',
  },

  // ── Cluster resource metrics ──────────────────────────────────────────────────
  {
    key: 'clusterVcpuCount',
    labelKey: 'fields.clusterVcpuCount.label',
    descriptionKey: 'fields.clusterVcpuCount.description',
    type: 'number',
  },
  {
    key: 'clusterTotalMemoryGb',
    labelKey: 'fields.clusterTotalMemoryGb.label',
    descriptionKey: 'fields.clusterTotalMemoryGb.description',
    type: 'number',
  },
  {
    key: 'clusterFreeMemoryGb',
    labelKey: 'fields.clusterFreeMemoryGb.label',
    descriptionKey: 'fields.clusterFreeMemoryGb.description',
    type: 'number',
  },
  {
    key: 'clusterTotalStorageGb',
    labelKey: 'fields.clusterTotalStorageGb.label',
    descriptionKey: 'fields.clusterTotalStorageGb.description',
    type: 'number',
  },

  // ── Cluster performance — CPU ─────────────────────────────────────────────────
  {
    key: 'clusterCpuAvgP99',
    labelKey: 'fields.clusterCpuAvgP99.label',
    descriptionKey: 'fields.clusterCpuAvgP99.description',
    type: 'number',
  },
  {
    key: 'clusterCpuMaxP90',
    labelKey: 'fields.clusterCpuMaxP90.label',
    descriptionKey: 'fields.clusterCpuMaxP90.description',
    type: 'number',
  },

  // ── Cluster performance — IOPS ────────────────────────────────────────────────
  {
    key: 'clusterIopsAvgP99',
    labelKey: 'fields.clusterIopsAvgP99.label',
    descriptionKey: 'fields.clusterIopsAvgP99.description',
    type: 'number',
  },
  {
    key: 'clusterIopsMaxP50',
    labelKey: 'fields.clusterIopsMaxP50.label',
    descriptionKey: 'fields.clusterIopsMaxP50.description',
    type: 'number',
  },

  // ── Cluster performance — throughput ──────────────────────────────────────────
  {
    key: 'clusterThroughputAvgP99',
    labelKey: 'fields.clusterThroughputAvgP99.label',
    descriptionKey: 'fields.clusterThroughputAvgP99.description',
    type: 'number',
  },
  {
    key: 'clusterThroughputMaxP50',
    labelKey: 'fields.clusterThroughputMaxP50.label',
    descriptionKey: 'fields.clusterThroughputMaxP50.description',
    type: 'number',
  },
  {
    key: 'clusterNetThroughputAvg',
    labelKey: 'fields.clusterNetThroughputAvg.label',
    descriptionKey: 'fields.clusterNetThroughputAvg.description',
    type: 'number',
  },
  {
    key: 'clusterNetThroughputMax',
    labelKey: 'fields.clusterNetThroughputMax.label',
    descriptionKey: 'fields.clusterNetThroughputMax.description',
    type: 'number',
  },

  // ── DB performance — CPU ──────────────────────────────────────────────────────
  {
    key: 'dbCpuAvgP99',
    labelKey: 'fields.dbCpuAvgP99.label',
    descriptionKey: 'fields.dbCpuAvgP99.description',
    type: 'number',
  },
  {
    key: 'dbCpuMaxP90',
    labelKey: 'fields.dbCpuMaxP90.label',
    descriptionKey: 'fields.dbCpuMaxP90.description',
    type: 'number',
  },

  // ── DB performance — IOPS ─────────────────────────────────────────────────────
  {
    key: 'dbIopsAvgP99',
    labelKey: 'fields.dbIopsAvgP99.label',
    descriptionKey: 'fields.dbIopsAvgP99.description',
    type: 'number',
  },
  {
    key: 'dbIopsMaxP50',
    labelKey: 'fields.dbIopsMaxP50.label',
    descriptionKey: 'fields.dbIopsMaxP50.description',
    type: 'number',
  },

  // ── DB performance — throughput ───────────────────────────────────────────────
  {
    key: 'dbThroughputAvgP99',
    labelKey: 'fields.dbThroughputAvgP99.label',
    descriptionKey: 'fields.dbThroughputAvgP99.description',
    type: 'number',
  },
  {
    key: 'dbThroughputMaxP50',
    labelKey: 'fields.dbThroughputMaxP50.label',
    descriptionKey: 'fields.dbThroughputMaxP50.description',
    type: 'number',
  },

  // ── DB performance — redo rate ────────────────────────────────────────────────
  {
    key: 'dbRedoRateAvgP99',
    labelKey: 'fields.dbRedoRateAvgP99.label',
    descriptionKey: 'fields.dbRedoRateAvgP99.description',
    type: 'number',
  },
  {
    key: 'dbRedoRateMaxP50',
    labelKey: 'fields.dbRedoRateMaxP50.label',
    descriptionKey: 'fields.dbRedoRateMaxP50.description',
    type: 'number',
  },

  // ── Oracle-only questionnaire ─────────────────────────────────────────────────
  {
    key: 'isIsvCotsApplication',
    labelKey: 'fields.isIsvCotsApplication.label',
    descriptionKey: 'fields.isIsvCotsApplication.description',
    type: 'boolean',
  },
  {
    key: 'preferLicenseIncluded',
    labelKey: 'fields.preferLicenseIncluded.label',
    descriptionKey: 'fields.preferLicenseIncluded.description',
    type: 'boolean',
  },
  {
    key: 'optimiseForLicense',
    labelKey: 'fields.optimiseForLicense.label',
    descriptionKey: 'fields.optimiseForLicense.description',
    type: 'boolean',
  },
  {
    key: 'preferEnterpriseEdition',
    labelKey: 'fields.preferEnterpriseEdition.label',
    descriptionKey: 'fields.preferEnterpriseEdition.description',
    type: 'boolean',
  },
  {
    key: 'preferGoldenGate',
    labelKey: 'fields.preferGoldenGate.label',
    descriptionKey: 'fields.preferGoldenGate.description',
    type: 'boolean',
  },
  {
    key: 'racRequired',
    labelKey: 'fields.racRequired.label',
    descriptionKey: 'fields.racRequired.description',
    type: 'boolean',
  },
];

const ORACLE_ONLY_FIELD_GROUPS: FieldGroup[] = [
  {
    titleKey: 'fieldGroups.databaseIdentification.title',
    descriptionKey: 'fieldGroups.databaseIdentification.description',
    fields: [
      'dbIdentifier',
      'clusterName',
      'cdbName',
      'sourceServiceName',
      'migrationSchemas',
    ],
  },
  {
    titleKey: 'fieldGroups.engineClusterConfig.title',
    descriptionKey: 'fieldGroups.engineClusterConfig.description',
    fields: ['dbEngineVersion', 'dbEngineEdition', 'nodeCount', 'pdbCount'],
    columns: 2,
  },
  {
    titleKey: 'fieldGroups.memoryStorage.title',
    descriptionKey: 'fieldGroups.memoryStorage.description',
    fields: ['sgaPgaTotalGb', 'storageAllocatedGb', 'storageUsedGb'],
    columns: 3,
  },
  {
    titleKey: 'fieldGroups.databaseObjects.title',
    descriptionKey: 'fieldGroups.databaseObjects.description',
    fields: [
      'tableCount',
      'viewCount',
      'indexCount',
      'storedProcCount',
      'functionCount',
      'triggerCount',
      'tablesWithoutPk',
      'tablesWithoutPkTables',
      'tablesWithoutKeyCount',
      'tablesWithoutKey',
      'dmsUnsupportedTypeTableCount',
      'dmsUnsupportedTypeTables',
    ],
    columns: 4,
  },
  {
    titleKey: 'fieldGroups.databaseFeatures.title',
    descriptionKey: 'fieldGroups.databaseFeatures.description',
    fields: [
      'featureUsage',
      'dbLinkCount',
      'saPrivilegeCount',
      'jobCount',
      'biComponents',
      'haSetup',
      'eeFeatureUsage',
    ],
    columns: 2,
  },
  {
    titleKey: 'fieldGroups.clusterResourceMetrics.title',
    descriptionKey: 'fieldGroups.clusterResourceMetrics.description',
    fields: [
      'clusterVcpuCount',
      'clusterTotalMemoryGb',
      'clusterFreeMemoryGb',
      'clusterTotalStorageGb',
    ],
    columns: 2,
  },
  {
    titleKey: 'fieldGroups.clusterCpuMetrics.title',
    descriptionKey: 'fieldGroups.clusterCpuMetrics.description',
    fields: ['clusterCpuAvgP99', 'clusterCpuMaxP90'],
    columns: 2,
  },
  {
    titleKey: 'fieldGroups.clusterIopsMetrics.title',
    descriptionKey: 'fieldGroups.clusterIopsMetrics.description',
    fields: ['clusterIopsAvgP99', 'clusterIopsMaxP50'],
    columns: 2,
  },
  {
    titleKey: 'fieldGroups.clusterThroughputMetrics.title',
    descriptionKey: 'fieldGroups.clusterThroughputMetrics.description',
    fields: [
      'clusterThroughputAvgP99',
      'clusterThroughputMaxP50',
      'clusterNetThroughputAvg',
      'clusterNetThroughputMax',
    ],
    columns: 2,
  },
  {
    titleKey: 'fieldGroups.databaseCpuMetrics.title',
    descriptionKey: 'fieldGroups.databaseCpuMetrics.description',
    fields: ['dbCpuAvgP99', 'dbCpuMaxP90'],
    columns: 2,
  },
  {
    titleKey: 'fieldGroups.databaseIopsMetrics.title',
    descriptionKey: 'fieldGroups.databaseIopsMetrics.description',
    fields: ['dbIopsAvgP99', 'dbIopsMaxP50'],
    columns: 2,
  },
  {
    titleKey: 'fieldGroups.databaseThroughputMetrics.title',
    descriptionKey: 'fieldGroups.databaseThroughputMetrics.description',
    fields: ['dbThroughputAvgP99', 'dbThroughputMaxP50'],
    columns: 2,
  },
  {
    titleKey: 'fieldGroups.databaseRedoRateMetrics.title',
    descriptionKey: 'fieldGroups.databaseRedoRateMetrics.description',
    fields: ['dbRedoRateAvgP99', 'dbRedoRateMaxP50'],
    columns: 2,
  },
  {
    titleKey: 'fieldGroups.questionnaire.title',
    descriptionKey: 'fieldGroups.questionnaire.description',
    fields: [
      'isIsvCotsApplication',
      'isCompatibleWithMinimumVersion',
      'isCOTSApplicationCompatibleWithMinimumSupportedVersion',
      'osLevelAccessRequired',
      'systemAccessRequired',
      'preferLicenseIncluded',
      'optimiseForLicense',
      'isReadReplicaRequired',
      'readReplicaCount',
      'preferEnterpriseEdition',
      'minimalCutoverDowntimeRequired',
      'preferGoldenGate',
      'racRequired',
      'requireMultiAZ',
      'targetAWSRegion',
      'targetVpcCidr',
      'environment',
    ],
    columns: 2,
  },
];

// ─── SQL Server-Only Field Definitions ───────────────────────────────────────

const SQLSERVER_ONLY_FIELDS: FieldDef[] = [
  // ── Server identification ─────────────────────────────────────────────────────
  {
    key: 'migrationDatabases',
    labelKey: 'fields.sqlserver.migrationDatabases.label',
    descriptionKey: 'fields.sqlserver.migrationDatabases.description',
    type: 'list',
  },

  // ── Engine info ───────────────────────────────────────────────────────────────
  {
    key: 'sqlServerCurrentEdition',
    labelKey: 'fields.sqlserver.currentEdition.label',
    descriptionKey: 'fields.sqlserver.currentEdition.description',
    type: 'string',
  },
  {
    key: 'sqlServerCurrentVersion',
    labelKey: 'fields.sqlserver.currentVersion.label',
    descriptionKey: 'fields.sqlserver.currentVersion.description',
    type: 'string',
  },
  {
    key: 'sqlServerEditionShort',
    labelKey: 'fields.sqlserver.editionShort.label',
    descriptionKey: 'fields.sqlserver.editionShort.description',
    type: 'string',
  },
  {
    key: 'sqlServerMajorVersion',
    labelKey: 'fields.sqlserver.majorVersion.label',
    descriptionKey: 'fields.sqlserver.majorVersion.description',
    type: 'number',
  },

  // ── Recommendation: unbundled SQL Server licensing (SQL Server only) ──────────
  {
    key: 'recLicenseYearlyUSD',
    labelKey: 'fields.recLicenseYearlyUSD.label',
    descriptionKey: 'fields.recLicenseYearlyUSD.description',
    type: 'number',
  },
  {
    key: 'recUnbundledLicensing',
    labelKey: 'fields.recUnbundledLicensing.label',
    descriptionKey: 'fields.recUnbundledLicensing.description',
    type: 'boolean',
  },

  // ── Feature flags ─────────────────────────────────────────────────────────────
  {
    key: 'replication',
    labelKey: 'fields.sqlserver.replication.label',
    descriptionKey: 'fields.sqlserver.replication.description',
    type: 'boolean',
  },
  {
    key: 'heterogeneousLinkedServer',
    labelKey: 'fields.sqlserver.heterogeneousLinkedServer.label',
    descriptionKey: 'fields.sqlserver.heterogeneousLinkedServer.description',
    type: 'boolean',
  },
  {
    key: 'databaseLogShipping',
    labelKey: 'fields.sqlserver.databaseLogShipping.label',
    descriptionKey: 'fields.sqlserver.databaseLogShipping.description',
    type: 'boolean',
  },
  {
    key: 'filestream',
    labelKey: 'fields.sqlserver.filestream.label',
    descriptionKey: 'fields.sqlserver.filestream.description',
    type: 'boolean',
  },
  {
    key: 'resourceGovernor',
    labelKey: 'fields.sqlserver.resourceGovernor.label',
    descriptionKey: 'fields.sqlserver.resourceGovernor.description',
    type: 'boolean',
  },
  {
    key: 'serviceBrokerEndpoints',
    labelKey: 'fields.sqlserver.serviceBrokerEndpoints.label',
    descriptionKey: 'fields.sqlserver.serviceBrokerEndpoints.description',
    type: 'boolean',
  },
  {
    key: 'nonStandardExtendedProc',
    labelKey: 'fields.sqlserver.nonStandardExtendedProc.label',
    descriptionKey: 'fields.sqlserver.nonStandardExtendedProc.description',
    type: 'boolean',
  },
  {
    key: 'tsqlEndpoints',
    labelKey: 'fields.sqlserver.tsqlEndpoints.label',
    descriptionKey: 'fields.sqlserver.tsqlEndpoints.description',
    type: 'boolean',
  },
  {
    key: 'polyBase',
    labelKey: 'fields.sqlserver.polyBase.label',
    descriptionKey: 'fields.sqlserver.polyBase.description',
    type: 'boolean',
  },
  {
    key: 'fileTable',
    labelKey: 'fields.sqlserver.fileTable.label',
    descriptionKey: 'fields.sqlserver.fileTable.description',
    type: 'boolean',
  },
  {
    key: 'bufferPoolExtension',
    labelKey: 'fields.sqlserver.bufferPoolExtension.label',
    descriptionKey: 'fields.sqlserver.bufferPoolExtension.description',
    type: 'boolean',
  },
  {
    key: 'stretchDb',
    labelKey: 'fields.sqlserver.stretchDb.label',
    descriptionKey: 'fields.sqlserver.stretchDb.description',
    type: 'boolean',
  },
  {
    key: 'trustWorthyOn',
    labelKey: 'fields.sqlserver.trustWorthyOn.label',
    descriptionKey: 'fields.sqlserver.trustWorthyOn.description',
    type: 'boolean',
  },
  {
    key: 'serverSideTrigger',
    labelKey: 'fields.sqlserver.serverSideTrigger.label',
    descriptionKey: 'fields.sqlserver.serverSideTrigger.description',
    type: 'boolean',
  },
  {
    key: 'clrEnabled',
    labelKey: 'fields.sqlserver.clrEnabled.label',
    descriptionKey: 'fields.sqlserver.clrEnabled.description',
    type: 'boolean',
  },
  {
    key: 'rAndMachineLearning',
    labelKey: 'fields.sqlserver.rAndMachineLearning.label',
    descriptionKey: 'fields.sqlserver.rAndMachineLearning.description',
    type: 'boolean',
  },
  {
    key: 'dataQualityServices',
    labelKey: 'fields.sqlserver.dataQualityServices.label',
    descriptionKey: 'fields.sqlserver.dataQualityServices.description',
    type: 'boolean',
  },
  {
    key: 'policyBasedManagement',
    labelKey: 'fields.sqlserver.policyBasedManagement.label',
    descriptionKey: 'fields.sqlserver.policyBasedManagement.description',
    type: 'boolean',
  },
  {
    key: 'enterpriseLevelFeatureUsed',
    labelKey: 'fields.sqlserver.enterpriseLevelFeatureUsed.label',
    descriptionKey: 'fields.sqlserver.enterpriseLevelFeatureUsed.description',
    type: 'list',
  },

  // ── Database scope ────────────────────────────────────────────────────────────
  {
    key: 'dbCount',
    labelKey: 'fields.sqlserver.dbCount.label',
    descriptionKey: 'fields.sqlserver.dbCount.description',
    type: 'number',
  },
  {
    key: 'totalDbSizeGb',
    labelKey: 'fields.sqlserver.totalDbSizeGb.label',
    descriptionKey: 'fields.sqlserver.totalDbSizeGb.description',
    type: 'number',
  },
  {
    key: 'totalStorageGb',
    labelKey: 'fields.sqlserver.totalStorageGb.label',
    descriptionKey: 'fields.sqlserver.totalStorageGb.description',
    type: 'number',
  },

  // ── HA / Availability ─────────────────────────────────────────────────────────
  {
    key: 'alwaysOnAgEnabled',
    labelKey: 'fields.sqlserver.alwaysOnAgEnabled.label',
    descriptionKey: 'fields.sqlserver.alwaysOnAgEnabled.description',
    type: 'boolean',
  },
  {
    key: 'alwaysOnFciEnabled',
    labelKey: 'fields.sqlserver.alwaysOnFciEnabled.label',
    descriptionKey: 'fields.sqlserver.alwaysOnFciEnabled.description',
    type: 'boolean',
  },
  {
    key: 'serverRoleDesc',
    labelKey: 'fields.sqlserver.serverRoleDesc.label',
    descriptionKey: 'fields.sqlserver.serverRoleDesc.description',
    type: 'string',
  },
  {
    key: 'readOnlyReplica',
    labelKey: 'fields.sqlserver.readOnlyReplica.label',
    descriptionKey: 'fields.sqlserver.readOnlyReplica.description',
    type: 'boolean',
  },

  // ── Compatibility ─────────────────────────────────────────────────────────────
  {
    key: 'rdsCompatible',
    labelKey: 'fields.sqlserver.rdsCompatible.label',
    descriptionKey: 'fields.sqlserver.rdsCompatible.description',
    type: 'boolean',
  },
  {
    key: 'rdsCustomCompatible',
    labelKey: 'fields.sqlserver.rdsCustomCompatible.label',
    descriptionKey: 'fields.sqlserver.rdsCustomCompatible.description',
    type: 'boolean',
  },
  {
    key: 'ec2Compatible',
    labelKey: 'fields.sqlserver.ec2Compatible.label',
    descriptionKey: 'fields.sqlserver.ec2Compatible.description',
    type: 'boolean',
  },

  // ── Resource metrics ──────────────────────────────────────────────────────────
  {
    key: 'logicalCpuCount',
    labelKey: 'fields.sqlserver.logicalCpuCount.label',
    descriptionKey: 'fields.sqlserver.logicalCpuCount.description',
    type: 'number',
  },
  {
    key: 'maxMemorySettingsGb',
    labelKey: 'fields.sqlserver.maxMemorySettingsGb.label',
    descriptionKey: 'fields.sqlserver.maxMemorySettingsGb.description',
    type: 'number',
  },

  // ── Performance metrics ───────────────────────────────────────────────────────
  {
    key: 'cpuPressureUtilization',
    labelKey: 'fields.sqlserver.cpuPressureUtilization.label',
    descriptionKey: 'fields.sqlserver.cpuPressureUtilization.description',
    type: 'number',
  },
  {
    key: 'cpu95Percentile',
    labelKey: 'fields.sqlserver.cpu95Percentile.label',
    descriptionKey: 'fields.sqlserver.cpu95Percentile.description',
    type: 'number',
  },
  {
    key: 'totalCpuUtilization',
    labelKey: 'fields.sqlserver.totalCpuUtilization.label',
    descriptionKey: 'fields.sqlserver.totalCpuUtilization.description',
    type: 'number',
  },
  {
    key: 'serverMemoryUtilization',
    labelKey: 'fields.sqlserver.serverMemoryUtilization.label',
    descriptionKey: 'fields.sqlserver.serverMemoryUtilization.description',
    type: 'number',
  },
  {
    key: 'maxTotalIops',
    labelKey: 'fields.sqlserver.maxTotalIops.label',
    descriptionKey: 'fields.sqlserver.maxTotalIops.description',
    type: 'number',
  },
  {
    key: 'maxThroughputMb',
    labelKey: 'fields.sqlserver.maxThroughputMb.label',
    descriptionKey: 'fields.sqlserver.maxThroughputMb.description',
    type: 'number',
  },
  {
    key: 'minTotalIops',
    labelKey: 'fields.sqlserver.minTotalIops.label',
    descriptionKey: 'fields.sqlserver.minTotalIops.description',
    type: 'number',
  },
  {
    key: 'avgTotalIops',
    labelKey: 'fields.sqlserver.avgTotalIops.label',
    descriptionKey: 'fields.sqlserver.avgTotalIops.description',
    type: 'number',
  },
  {
    key: 'avgThroughputMb',
    labelKey: 'fields.sqlserver.avgThroughputMb.label',
    descriptionKey: 'fields.sqlserver.avgThroughputMb.description',
    type: 'number',
  },

  // ── SQL Server-only questionnaire ─────────────────────────────────────────────
  {
    key: 'isCOTSApplication',
    labelKey: 'fields.sqlserver.isCOTSApplication.label',
    descriptionKey: 'fields.sqlserver.isCOTSApplication.description',
    type: 'boolean',
  },
  {
    key: 'softwareAssuranceAvailable',
    labelKey: 'fields.sqlserver.softwareAssuranceAvailable.label',
    descriptionKey: 'fields.sqlserver.softwareAssuranceAvailable.description',
    type: 'boolean',
  },
  {
    key: 'requiresSSRS',
    labelKey: 'fields.sqlserver.requiresSSRS.label',
    descriptionKey: 'fields.sqlserver.requiresSSRS.description',
    type: 'boolean',
  },
  {
    key: 'requiresSSAS',
    labelKey: 'fields.sqlserver.requiresSSAS.label',
    descriptionKey: 'fields.sqlserver.requiresSSAS.description',
    type: 'boolean',
  },
  {
    key: 'isRebuildingIndexesOnlineRequired',
    labelKey: 'fields.sqlserver.isRebuildingIndexesOnlineRequired.label',
    descriptionKey:
      'fields.sqlserver.isRebuildingIndexesOnlineRequired.description',
    type: 'boolean',
  },
  {
    key: 'isUpgradeTo2019OrNewerPlanned',
    labelKey: 'fields.sqlserver.isUpgradeTo2019OrNewerPlanned.label',
    descriptionKey:
      'fields.sqlserver.isUpgradeTo2019OrNewerPlanned.description',
    type: 'boolean',
  },
];

const SQLSERVER_ONLY_FIELD_GROUPS: FieldGroup[] = [
  {
    titleKey: 'fieldGroups.sqlserver.serverIdentification.title',
    fields: ['dbIdentifier', 'migrationDatabases'] as (keyof InventoryRecord)[],
  },
  {
    titleKey: 'fieldGroups.sqlserver.engineInfo.title',
    fields: [
      'sqlServerCurrentEdition',
      'sqlServerCurrentVersion',
      'sqlServerEditionShort',
      'sqlServerMajorVersion',
    ] as (keyof InventoryRecord)[],
    columns: 2,
  },
  {
    titleKey: 'fieldGroups.sqlserver.features.title',
    // Ordered to follow the SQL Server CSV template, so a field is easy to find
    // from the column it was filled in from.
    fields: [
      'replication',
      'heterogeneousLinkedServer',
      'databaseLogShipping',
      'filestream',
      'resourceGovernor',
      'serviceBrokerEndpoints',
      'nonStandardExtendedProc',
      'tsqlEndpoints',
      'polyBase',
      'fileTable',
      'bufferPoolExtension',
      'stretchDb',
      'trustWorthyOn',
      'serverSideTrigger',
      'clrEnabled',
      'rAndMachineLearning',
      'dataQualityServices',
      'policyBasedManagement',
      'enterpriseLevelFeatureUsed',
    ] as (keyof InventoryRecord)[],
    columns: 3,
  },
  {
    titleKey: 'fieldGroups.sqlserver.databaseScope.title',
    fields: [
      'dbCount',
      'totalDbSizeGb',
      'totalStorageGb',
    ] as (keyof InventoryRecord)[],
    columns: 3,
  },
  {
    titleKey: 'fieldGroups.sqlserver.availability.title',
    fields: [
      'alwaysOnAgEnabled',
      'alwaysOnFciEnabled',
      'serverRoleDesc',
      'readOnlyReplica',
    ] as (keyof InventoryRecord)[],
    columns: 2,
  },
  {
    titleKey: 'fieldGroups.sqlserver.compatibility.title',
    fields: [
      'rdsCompatible',
      'rdsCustomCompatible',
      'ec2Compatible',
    ] as (keyof InventoryRecord)[],
    columns: 3,
  },
  {
    titleKey: 'fieldGroups.sqlserver.performance.title',
    fields: [
      'logicalCpuCount',
      'maxMemorySettingsGb',
      'cpuPressureUtilization',
      'cpu95Percentile',
      'totalCpuUtilization',
      'serverMemoryUtilization',
      'maxTotalIops',
      'maxThroughputMb',
      'minTotalIops',
      'avgTotalIops',
      'avgThroughputMb',
    ] as (keyof InventoryRecord)[],
    columns: 3,
  },
  {
    titleKey: 'fieldGroups.questionnaire.title',
    descriptionKey: 'fieldGroups.questionnaire.description',
    fields: [
      'isCOTSApplication',
      'isCompatibleWithMinimumVersion',
      'isCOTSApplicationCompatibleWithMinimumSupportedVersion',
      'osLevelAccessRequired',
      'systemAccessRequired',
      'softwareAssuranceAvailable',
      'requiresSSRS',
      'requiresSSAS',
      'isReadReplicaRequired',
      'readReplicaCount',
      'isRebuildingIndexesOnlineRequired',
      'isUpgradeTo2019OrNewerPlanned',
      'minimalCutoverDowntimeRequired',
      'requireMultiAZ',
      'targetAWSRegion',
      'environment',
    ] as (keyof InventoryRecord)[],
    columns: 2,
  },
];

// ─── Public Oracle API ────────────────────────────────────────────────────────

/**
 * Full Oracle field definitions: common fields + Oracle-only fields.
 * Public API — consumed by InventoryTable, EditInventoryModal, etc.
 */
export const FIELDS: FieldDef[] = [...ORACLE_ONLY_FIELDS, ...COMMON_FIELDS];

/**
 * Full Oracle field groups: Oracle-only groups + shared groups.
 * Public API — consumed by EditInventoryModal.
 */
export const FIELD_GROUPS: FieldGroup[] = [
  ...ORACLE_ONLY_FIELD_GROUPS,
  ...COMMON_FIELD_GROUPS,
];

// ─── Public SQL Server API ────────────────────────────────────────────────────

/**
 * Full SQL Server field definitions: SQL Server-only fields + common fields.
 * Public API — consumed by InventoryTable, EditInventoryModal, etc.
 */
export const SQLSERVER_FIELDS: FieldDef[] = [
  ...SQLSERVER_ONLY_FIELDS,
  ...COMMON_FIELDS,
];

/**
 * Full SQL Server field groups: SQL Server-only groups + shared groups.
 * Public API — consumed by EditInventoryModal.
 */
export const SQLSERVER_FIELD_GROUPS: FieldGroup[] = [
  ...SQLSERVER_ONLY_FIELD_GROUPS,
  ...COMMON_FIELD_GROUPS,
];

// ─── Tab Column Maps ──────────────────────────────────────────────────────────

/**
 * Tab definitions for the Oracle multi-tab inventory table and edit modal.
 */
export const INVENTORY_TAB_COLUMNS = {
  generalInfo: [
    'clusterName',
    'cdbName',
    'sourceServiceName',
    'migrationSchemas',
    'dbEngineVersion',
    'dbEngineEdition',
    'nodeCount',
    'pdbCount',
    'sgaPgaTotalGb',
    'storageAllocatedGb',
    'storageUsedGb',
    'tableCount',
    'viewCount',
    'indexCount',
    'storedProcCount',
    'functionCount',
    'triggerCount',
    'tablesWithoutPk',
    'tablesWithoutPkTables',
    'tablesWithoutKeyCount',
    'tablesWithoutKey',
    'dmsUnsupportedTypeTableCount',
    'dmsUnsupportedTypeTables',
    'featureUsage',
    'dbLinkCount',
    'saPrivilegeCount',
    'jobCount',
    'biComponents',
    'haSetup',
    'eeFeatureUsage',
  ] as (keyof InventoryRecord)[],
  performance: [
    'clusterVcpuCount',
    'clusterTotalMemoryGb',
    'clusterFreeMemoryGb',
    'clusterTotalStorageGb',
    'clusterCpuAvgP99',
    'clusterCpuMaxP90',
    'clusterIopsAvgP99',
    'clusterIopsMaxP50',
    'clusterThroughputAvgP99',
    'clusterThroughputMaxP50',
    'clusterNetThroughputAvg',
    'clusterNetThroughputMax',
    'dbCpuAvgP99',
    'dbCpuMaxP90',
    'dbIopsAvgP99',
    'dbIopsMaxP50',
    'dbThroughputAvgP99',
    'dbThroughputMaxP50',
    'dbRedoRateAvgP99',
    'dbRedoRateMaxP50',
  ] as (keyof InventoryRecord)[],
  questionnaire: [
    'isIsvCotsApplication',
    'isCompatibleWithMinimumVersion',
    'isCOTSApplicationCompatibleWithMinimumSupportedVersion',
    'osLevelAccessRequired',
    'systemAccessRequired',
    'preferLicenseIncluded',
    'optimiseForLicense',
    'isReadReplicaRequired',
    'readReplicaCount',
    'preferEnterpriseEdition',
    'minimalCutoverDowntimeRequired',
    'preferGoldenGate',
    'racRequired',
    'requireMultiAZ',
    'targetAWSRegion',
    'targetVpcCidr',
    'environment',
  ] as (keyof InventoryRecord)[],
} as const;

/**
 * Tab definitions for the SQL Server multi-tab inventory table and edit modal.
 */
export const SQLSERVER_TAB_COLUMNS = {
  generalInfo: [
    'dbIdentifier',
    'migrationDatabases',
    'sqlServerCurrentEdition',
    'sqlServerCurrentVersion',
    'sqlServerEditionShort',
    'sqlServerMajorVersion',
    'dbCount',
    'totalDbSizeGb',
    'totalStorageGb',
    'alwaysOnAgEnabled',
    'alwaysOnFciEnabled',
    'serverRoleDesc',
    'readOnlyReplica',
  ] as string[],
  features: [
    'replication',
    'heterogeneousLinkedServer',
    'databaseLogShipping',
    'filestream',
    'resourceGovernor',
    'serviceBrokerEndpoints',
    'nonStandardExtendedProc',
    'tsqlEndpoints',
    'polyBase',
    'fileTable',
    'bufferPoolExtension',
    'stretchDb',
    'trustWorthyOn',
    'serverSideTrigger',
    'clrEnabled',
    'rAndMachineLearning',
    'dataQualityServices',
    'policyBasedManagement',
    'enterpriseLevelFeatureUsed',
  ] as string[],
  performance: [
    'logicalCpuCount',
    'maxMemorySettingsGb',
    'cpuPressureUtilization',
    'cpu95Percentile',
    'totalCpuUtilization',
    'serverMemoryUtilization',
    'maxTotalIops',
    'maxThroughputMb',
    'minTotalIops',
    'avgTotalIops',
    'avgThroughputMb',
  ] as string[],
  compatibility: [
    'rdsCompatible',
    'rdsCustomCompatible',
    'ec2Compatible',
  ] as string[],
  questionnaire: [
    'isCOTSApplication',
    'isCompatibleWithMinimumVersion',
    'isCOTSApplicationCompatibleWithMinimumSupportedVersion',
    'osLevelAccessRequired',
    'systemAccessRequired',
    'softwareAssuranceAvailable',
    'requiresSSRS',
    'requiresSSAS',
    'isReadReplicaRequired',
    'readReplicaCount',
    'isRebuildingIndexesOnlineRequired',
    'isUpgradeTo2019OrNewerPlanned',
    'minimalCutoverDowntimeRequired',
    'requireMultiAZ',
    'targetAWSRegion',
    'environment',
  ] as string[],
} as const;

// ─── Derived Column Lists ─────────────────────────────────────────────────────

/** Assessment status columns */
export const ASSESSMENT_STATUS_COLUMNS: (keyof InventoryRecord)[] = [
  'assessmentStatus',
  'assessmentStatusReason',
  'assessmentEventTrail',
];

/** Recommendation columns (populated by assessment) */
export const RECOMMENDATION_COLUMNS: (keyof InventoryRecord)[] = [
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
  'recStorageType',
  'recStorageSizeGB',
  'recStorageIOPS',
  'recStorageThroughputMiBps',
  'recStorageVolumeCount',
  'recStoragePerVolumeGiB',
  'recRequireMultiAZ',
  'recRouteBStrandedGbPerDb',
  'recRouteBProjectedCostUsd',
  'recRouteBExceedsCostThreshold',
  'recStorageYearlyUSD',
  'recPricingYearlyUSD',
  'recPricingRi1yrFullUpfrontYearlyUSD',
  'recPricingRi3yrFullUpfrontYearlyUSD',
  'recPricingRi3yrPartialUpfrontYearlyUSD',
  'recPricingRi3yrPartialUpfrontRecurringYearlyUSD',
  'recPricingSavingsPlan1yrYearlyUSD',
];

/** Metadata columns that are not inventory inputs and don't trigger re-assessment.
 * `sourceServiceName` is one: only the generated DMS Source endpoint reads it.
 * `targetVpcCidr` too: only Data Migration Settings reads it, as the range it
 * starts from. SQL Server has no such field, so its modals simply find no
 * definition for it. */
export const METADATA_COLUMNS: (keyof InventoryRecord)[] = [
  'tags',
  'included',
  'sourceServiceName',
  'targetVpcCidr',
];

/** All assessment-related columns */
export const ALL_ASSESSMENT_COLUMNS: (keyof InventoryRecord)[] = [
  ...ASSESSMENT_STATUS_COLUMNS,
  ...RECOMMENDATION_COLUMNS,
];

/**
 * Recommendation *lever* columns — the only recommendation fields a user may
 * manually override and have fed back into a re-assessment. Editing any other
 * recommendation field has no effect (it is recomputed every assessment pass),
 * so only these are editable in the review-assessment edit form.
 *
 * Sourced directly from the backend `RECOMMENDATION_OVERRIDE_FIELDS` (itself
 * derived from `RECOMMENDATION_OVERRIDE_KEYS`) so the frontend and backend
 * lever sets can never drift. The full recommendation set is still shown
 * read-only in the table via {@link RECOMMENDATION_COLUMNS}.
 */
export const RECOMMENDATION_OVERRIDE_COLUMNS: (keyof InventoryRecord)[] =
  RECOMMENDATION_OVERRIDE_FIELDS as (keyof InventoryRecord)[];

/** @deprecated Use RECOMMENDATION_COLUMNS instead */
export const ASSESSMENT_OUTPUT_COLUMNS = RECOMMENDATION_COLUMNS;

/**
 * SQL Server-only recommendation columns: the unbundled-licensing breakdown
 * (separately-billed Windows OS + SQL Server license cost, and the flag that
 * indicates the recommendation uses unbundled licensing). Shown after the
 * shared recommendation columns for SQL Server assessments only — Oracle has
 * no equivalent. Kept out of the inventory input columns via
 * {@link NON_INVENTORY_COLUMNS}.
 */
export const SQLSERVER_RECOMMENDATION_ONLY_COLUMNS: (keyof InventoryRecord)[] =
  ['recLicenseYearlyUSD', 'recUnbundledLicensing'] as (keyof InventoryRecord)[];

/**
 * Labor-cost recommendation columns, populated by the DBC calculator
 * integration (available only when MAT is deployed in AWS). Shown after the
 * pricing columns, and only when at least one record carries a value — see
 * {@link hasLaborCostData} — so non-AWS deployments never see empty columns.
 */
export const LABOR_COST_COLUMNS: (keyof InventoryRecord)[] = [
  'recSourceLaborYearlyUSD',
  'recTargetLaborYearlyUSD',
] as (keyof InventoryRecord)[];

/** True when any record has a labor-cost figure to show. */
export function hasLaborCostData(records: InventoryRecord[]): boolean {
  return records.some((r) =>
    LABOR_COST_COLUMNS.some((k) => typeof r[k] === 'number'),
  );
}

/**
 * Recommendation fields holding a USD amount — rendered as `$1,234.56`.
 * Single source of truth for every table that formats cost cells.
 */
export const CURRENCY_FIELD_KEYS: ReadonlySet<string> = new Set<string>([
  'recPricingYearlyUSD',
  'recPricingRi1yrFullUpfrontYearlyUSD',
  'recPricingRi3yrFullUpfrontYearlyUSD',
  'recPricingRi3yrPartialUpfrontYearlyUSD',
  'recPricingRi3yrPartialUpfrontRecurringYearlyUSD',
  'recPricingSavingsPlan1yrYearlyUSD',
  'recStorageYearlyUSD',
  'recLicenseYearlyUSD',
  ...(LABOR_COST_COLUMNS as string[]),
]);

/** Format a USD amount the way the assessment tables do. */
export function formatUsd(value: number): string {
  return (
    '$' +
    value.toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })
  );
}

/** Columns excluded from inventory inputs (assessment + metadata) */
const NON_INVENTORY_COLUMNS: (keyof InventoryRecord)[] = [
  ...ALL_ASSESSMENT_COLUMNS,
  ...METADATA_COLUMNS,
  ...SQLSERVER_RECOMMENDATION_ONLY_COLUMNS,
  ...LABOR_COST_COLUMNS,
];

/** Oracle inventory input columns (everything except assessment and metadata) */
/**
 * Shown but never edited by hand. `tablesWithoutKeyCount` is the collector's
 * own count; it lets the engine tell a truncated list from a complete one, so
 * the engine sets it to the list's length when the list is edited instead.
 * The DMS-unsupported-type count decides whether Hybrid is locked, and the
 * list is what it counted, so neither is edited here: collecting again is how
 * they change. The list of tables without a primary key is not edited either:
 * the Hybrid lock counts its tables in the migration schemas, which are how
 * the operator narrows it.
 */
export const COLLECTOR_ONLY_FIELDS: ReadonlySet<string> = new Set([
  'tablesWithoutPkTables',
  'tablesWithoutKeyCount',
  'dmsUnsupportedTypeTableCount',
  'dmsUnsupportedTypeTables',
]);

export const INVENTORY_INPUT_COLUMNS: (keyof InventoryRecord)[] = FIELDS.map(
  (f) => f.key,
).filter((k) => !NON_INVENTORY_COLUMNS.includes(k));

/** Visible columns in the Oracle table (all fields except assessment status — legacy compat) */
export const VISIBLE_COLUMNS: (keyof InventoryRecord)[] = FIELDS.map(
  (f) => f.key,
).filter((k) => k !== 'assessmentStatus' && k !== 'assessmentStatusReason');

/** Set of all known Oracle field keys */
export const KNOWN_FIELD_KEYS = new Set<string>(FIELDS.map((f) => f.key));

/** SQL Server inventory input columns (everything except assessment and metadata) */
export const SQLSERVER_INPUT_COLUMNS: (keyof InventoryRecord)[] =
  SQLSERVER_FIELDS.map((f) => f.key).filter(
    (k) => !NON_INVENTORY_COLUMNS.includes(k),
  );

// ─── Annotation Helpers ───────────────────────────────────────────────────────

/**
 * Extract annotation field keys from inventory records.
 * Annotation fields are any keys present on records that are not part of the
 * known field definitions for the engine (i.e. arbitrary user-provided columns).
 */
export function getAnnotationFieldKeys(
  records: InventoryRecord[],
  knownKeys: Set<string> = KNOWN_FIELD_KEYS,
): string[] {
  const keys = new Set<string>();
  for (const record of records) {
    for (const key of Object.keys(record)) {
      if (!knownKeys.has(key)) {
        keys.add(key);
      }
    }
  }
  return Array.from(keys);
}

export function validateAnnotationFieldName(
  name: string,
  existingNames: Set<string>,
  knownFieldKeys: Set<string>,
): string | null {
  const trimmed = name.trim();
  if (!trimmed) return 'editModal.validation.fieldNameRequired';
  if (trimmed.length > 64) return 'editModal.validation.fieldNameTooLong';
  if (!/^[a-zA-Z0-9 _-]+$/.test(trimmed))
    return 'editModal.validation.fieldNameInvalidChars';
  if (knownFieldKeys.has(trimmed))
    return 'editModal.validation.fieldNameConflictsBuiltIn';
  if (existingNames.has(trimmed))
    return 'editModal.validation.fieldNameAlreadyInUse';
  return null;
}

// ─── Known Field Key Sets ─────────────────────────────────────────────────────

/**
 * Complete set of all SQL Server schema field keys — every field the API
 * parses from CSV plus all Oracle stub names written by parseSqlServerOnlyCsv,
 * so none of them leak into the annotation tab.
 */
export const SQLSERVER_KNOWN_FIELD_KEYS = new Set<string>([
  // All SQL Server UI fields (own + shared)
  ...SQLSERVER_FIELDS.map((f) => f.key as string),
  // Oracle stub fields written by parseSqlServerOnlyCsv into IInventoryRecord
  ...KNOWN_FIELD_KEYS,
  // Extra schema fields that have no UI control but must not appear as annotations
  'serverName',
  'sourceEngine',
  'sqlServerSource',
  'freeCheck',
  'dbCountOver100',
  'onlineIndexes',
  'elasticache',
  'collectionTime',
  'minThroughputMb',
  'dbTotalSizeGb',
  'allTableHavePK',
  'usesSparseColumns',
  'usesComputedColumns',
  'usesTemporalTables',
  'usesColumnLevelEncryption',
  'usesMemoryOptimizedTables',
  'usesDelayedDurability',
  'assessmentErrorCode',
  'assessmentEventTrail',
  'recTargetVersion',
  'recIsUpgradeRequired',
  'recUpgradeNotes',
  'recEdition',
  'recInstanceVcpu',
  'recInstanceMemoryGib',
  'recPricingYearlyUSD',
  'recPricingRi1yrFullUpfrontYearlyUSD',
  'recPricingRi3yrFullUpfrontYearlyUSD',
  'recPricingRi3yrPartialUpfrontYearlyUSD',
  'recPricingRi3yrPartialUpfrontRecurringYearlyUSD',
  'recPricingSavingsPlan1yrYearlyUSD',
  'recStorageYearlyUSD',
  'recStorageType',
  'recStorageSizeGB',
  'recStorageIOPS',
  'recStorageThroughputMiBps',
  'recStorageVolumeCount',
  'recStoragePerVolumeGiB',
]);

// ─── Engine Detection & Helpers ───────────────────────────────────────────────

export type SourceEngine = 'oracle' | 'sqlserver';

/**
 * Detect the source engine from inventory records.
 * Checks the sourceEngine field on the first record.
 * Returns 'oracle' as default if no records or field is missing.
 */
export function detectSourceEngine(records: InventoryRecord[]): SourceEngine {
  if (records.length === 0) return 'oracle';
  const first = records[0] as Record<string, unknown>;
  return first.sourceEngine === 'sqlserver' ? 'sqlserver' : 'oracle';
}

/** Get the appropriate FIELDS array for the given engine. */
export function getFieldsForEngine(engine: SourceEngine): FieldDef[] {
  return engine === 'sqlserver' ? SQLSERVER_FIELDS : FIELDS;
}

/** Get the appropriate FIELD_GROUPS for the given engine. */
export function getFieldGroupsForEngine(engine: SourceEngine): FieldGroup[] {
  return engine === 'sqlserver' ? SQLSERVER_FIELD_GROUPS : FIELD_GROUPS;
}

/** Get the appropriate KNOWN_FIELD_KEYS for the given engine. */
export function getKnownFieldKeysForEngine(engine: SourceEngine): Set<string> {
  return engine === 'sqlserver' ? SQLSERVER_KNOWN_FIELD_KEYS : KNOWN_FIELD_KEYS;
}

/** Get the appropriate inventory input columns for the given engine. */
export function getInputColumnsForEngine(
  engine: SourceEngine,
): (keyof InventoryRecord)[] {
  return engine === 'sqlserver'
    ? SQLSERVER_INPUT_COLUMNS
    : INVENTORY_INPUT_COLUMNS;
}

/**
 * Get the recommendation columns to display for the given engine, in
 * assessment-results-table order. For SQL Server the unbundled-licensing
 * columns ({@link SQLSERVER_RECOMMENDATION_ONLY_COLUMNS}) are inserted right
 * after `recStorageYearlyUSD` (grouping the storage + license cost components
 * before the on-demand / RI / Savings Plan totals); Oracle uses the shared
 * {@link RECOMMENDATION_COLUMNS} only.
 */
export function getRecommendationColumnsForEngine(
  engine: SourceEngine,
  options: { includeLaborCost?: boolean } = {},
): (keyof InventoryRecord)[] {
  const result: (keyof InventoryRecord)[] = [];
  for (const col of RECOMMENDATION_COLUMNS) {
    result.push(col);
    if (col === 'recStorageYearlyUSD' && engine === 'sqlserver') {
      result.push(...SQLSERVER_RECOMMENDATION_ONLY_COLUMNS);
    }
  }
  // Labor cost (DBC calculator) trails the pricing columns; opt-in so the
  // columns only appear when the assessment actually produced the figures.
  if (options.includeLaborCost) result.push(...LABOR_COST_COLUMNS);
  return result;
}

/** Get the appropriate tab column map for the given engine. */
export function getTabColumnsForEngine(engine: SourceEngine) {
  return engine === 'sqlserver' ? SQLSERVER_TAB_COLUMNS : INVENTORY_TAB_COLUMNS;
}

/**
 * Interpret an inventory `boolean` field value as a tri-state flag.
 *
 * CSV-sourced values arrive inconsistently typed — a real boolean, or the
 * strings `'true'`/`'false'` and `'1'`/`'0'`. Both editing and viewing need to
 * map those onto yes/no, so the truthy/falsy rules live here in one place.
 *
 * Returns `true`/`false` for a recognised value, or `null` when the value is
 * unset or unrecognised (so callers can render a blank rather than guessing).
 */
export function parseBooleanFieldValue(value: unknown): boolean | null {
  if (value === true || value === 'true' || value === '1') return true;
  if (value === false || value === 'false' || value === '0') return false;
  return null;
}

/**
 * Convenience wrapper around {@link parseBooleanFieldValue} for callers that
 * only care whether a `boolean` field value is truthy (unset/unrecognised →
 * `false`).
 */
export function isBooleanFieldValueTruthy(value: unknown): boolean {
  return parseBooleanFieldValue(value) === true;
}

/** A `list` field's items from the comma-separated text the Edit modal takes. */
export function parseListFieldText(text: string): string[] {
  return text
    ? text
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
}

/** What was last typed into a `list` field, and the list it parses to. */
export interface ITypedListText {
  readonly text: string;
  readonly list: string[];
}

export function typedListTextOf(text: string): ITypedListText {
  return { text, list: parseListFieldText(text) };
}

/**
 * The text typed into a `list` field while `value` is still the list it
 * parsed to, so a trailing comma or space stays; nothing once `value` comes
 * from elsewhere, such as another record or a resolved conflict.
 */
export function findTypedText(
  typed: ITypedListText | undefined,
  value: unknown,
): string | undefined {
  return typed && typed.list === value ? typed.text : undefined;
}
