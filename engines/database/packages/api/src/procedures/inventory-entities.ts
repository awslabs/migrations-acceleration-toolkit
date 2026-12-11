/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { executionRouteOf } from '../execution-runtime/execution-routes.js';
import type { IInventoryRecord } from '../schema/inventory.js';
import { loadRevision } from './inventory-io.js';

/**
 * Maps this engine's inventory records to the MAT platform inventory contract.
 * Each workflow stage pushes its current inventory via the callback
 * `output.entities`; the engine maps its own record shape and internal status
 * onto the platform's required four fields here, keeping the platform
 * engine-agnostic.
 */

// The subset of the platform status enum this engine maps onto.
export type EntityStatus =
  | 'discovered'
  | 'assessed'
  | 'skipped'
  | 'failed'
  | 'in_progress'
  | 'completed';

export interface InventoryEntity {
  id: string;
  name: string;
  resource_id: string;
  resource_type: 'database';
  status: string;
  metadata: Record<string, unknown>;
}

// Oracle records use `dbIdentifier`, SQL Server records use `serverName`.
// TODO: the engine must guarantee these are unique within a batch (the platform
// treats resource_id as identity); it does not enforce that today.
export function entityIdOf(
  record: Record<string, unknown>,
  idx: number,
): string {
  return String(record.dbIdentifier || record.serverName || `db-${idx}`);
}

export function entityNameOf(
  record: Record<string, unknown>,
  idx: number,
): string {
  return String(
    record.dbIdentifier || record.serverName || `Database ${idx + 1}`,
  );
}

// A failed assessment stays at the stage default (e.g. `discovered`) rather than
// a terminal `failed`, so it remains in the pool to reassess and an assessment
// error isn't conflated with a lifecycle outcome. Items can thus diverge within
// a batch, and a re-included item is re-evaluated on the next push.
export function entityStatusOf(
  record: Record<string, unknown>,
  stageDefault: EntityStatus,
): string {
  if (record.included === false || onlyAssessed(record)) return 'skipped';
  return record.assessmentStatus === 'success' ? 'assessed' : stageDefault;
}

export function onlyAssessed(record: Record<string, unknown>): boolean {
  const inventoryRecord = record as IInventoryRecord;
  return (
    executionRouteOf(inventoryRecord.sourceEngine).onlyAssessed?.(
      inventoryRecord,
    ) ?? false
  );
}

// The reportable dimensions this engine surfaces. Single source of truth: the
// emitted `metadata` map (metadataOf) and the declared dimensions
// (dimensionDeclarations) both derive from this, so they can't drift.
export interface MetadataField {
  key: string;
  type: 'string' | 'number';
  unit?: string;
  // Source value is a boolean; emitted as 'Yes'/'No' so it groups with readable
  // labels (SQLite json_extract would otherwise surface it as 1/0). Declared as
  // a string dimension since it is only ever grouped/filtered, never aggregated.
  bool?: boolean;
}

export const METADATA_FIELDS: MetadataField[] = [
  // Classification
  { key: 'dbEngineEdition', type: 'string' },
  { key: 'dbEngineVersion', type: 'string' },
  { key: 'sourceEngine', type: 'string' },
  { key: 'environment', type: 'string' },
  { key: 'targetAWSRegion', type: 'string' },
  { key: 'haSetup', type: 'string' },
  { key: 'racRequired', type: 'string', bool: true },
  // Sizing
  { key: 'storageUsedGb', type: 'number', unit: 'GB' },
  { key: 'storageAllocatedGb', type: 'number', unit: 'GB' },
  { key: 'tableCount', type: 'number' },
  { key: 'clusterVcpuCount', type: 'number' },
  // Assessment outcome
  { key: 'assessmentStatus', type: 'string' },
  { key: 'assessmentErrorCode', type: 'string' },
  // Recommendation
  { key: 'recTargetPlatform', type: 'string' },
  // The platform no longer encodes the license model, so without this the
  // platform/license split silently removed a dimension the dashboards had:
  // every regular-RDS record became `rds`, and widgets grouping by platform
  // (including "Estimated yearly cost by target platform") stopped separating
  // License Included from BYOL/BYOM — the cost difference this engine exists to
  // surface.
  { key: 'recLicenseModel', type: 'string' },
  { key: 'recEdition', type: 'string' },
  { key: 'recInstanceType', type: 'string' },
  { key: 'recMigrationStrategy', type: 'string' },
  { key: 'recIsUpgradeRequired', type: 'string', bool: true },
  { key: 'recInstanceVcpu', type: 'number' },
  { key: 'recInstanceMemoryGib', type: 'number', unit: 'GiB' },
  // Cost — on-demand yearly, a 1-year reserved reference, and storage
  { key: 'recPricingYearlyUSD', type: 'number', unit: 'USD' },
  { key: 'recPricingRi1yrFullUpfrontYearlyUSD', type: 'number', unit: 'USD' },
  { key: 'recStorageYearlyUSD', type: 'number', unit: 'USD' },
];

// Dimension declarations for /.mat/metadata: each field by its `$.metadata.<key>`
// JSON path.
export const dimensionDeclarations = METADATA_FIELDS.map((f) => ({
  key: `$.metadata.${f.key}`,
  type: f.type,
  ...(f.unit ? { unit: f.unit } : {}),
}));

function metadataOf(record: Record<string, unknown>): Record<string, unknown> {
  const metadata: Record<string, unknown> = {};
  for (const field of METADATA_FIELDS) {
    const value = record[field.key];
    metadata[field.key] =
      field.bool && value !== undefined && value !== null
        ? value
          ? 'Yes'
          : 'No'
        : value;
  }
  return metadata;
}

// Every record is emitted — excluded and only-assessed ones as `skipped`, so
// the platform tracks them but keeps them out of waves. `stageDefault` applies
// to in-scope items with no per-item `assessmentStatus` yet.
export function toInventoryEntities(
  records: ReadonlyArray<Record<string, unknown>>,
  stageDefault: EntityStatus,
): InventoryEntity[] {
  return records.map((record, idx) => ({
    id: entityIdOf(record, idx),
    name: entityNameOf(record, idx),
    resource_id: entityIdOf(record, idx),
    resource_type: 'database' as const,
    status: entityStatusOf(record, stageDefault),
    metadata: metadataOf(record),
  }));
}

// Returns [] (and logs) on failure, so a stage's inventory push never breaks
// its callback.
export async function loadStageEntities(
  migrationId: string,
  revisionId: string,
  stageDefault: EntityStatus,
): Promise<InventoryEntity[]> {
  try {
    const inventoryData = await loadRevision(migrationId, revisionId);
    return toInventoryEntities(
      inventoryData.records as Array<Record<string, unknown>>,
      stageDefault,
    );
  } catch (err) {
    console.warn(
      `[InventoryEntities] Could not load entities for migration ${migrationId} revision ${revisionId}: ${err}`,
    );
    return [];
  }
}
