/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Map MAT assessment records onto DBC "cmdb" request servers.
 *
 * Pure functions, no I/O — the mapping from MAT's recommendation fields to the
 * DBC vocabulary (engine, edition, licence model, deployment option) is the
 * part most likely to need adjusting as either side evolves, so it lives here
 * with its own tests.
 *
 * Only labor cost is consumed from the response, so each server is described
 * in the terms that drive DBC's labor model: source engine/edition, vCPUs,
 * storage and the recommended target. `cpuUtilization` is 100 so DBC sizes the
 * target to the source vCPUs rather than shrinking it again.
 */
import type { IInventoryRecord } from '../schema/inventory.js';
import {
  isRdsLicenseModel,
  normalizeTargetPlatform,
} from '../assessment-workflows/types.js';
import {
  DBC_MODEL,
  type DbcEdition,
  type DbcEngine,
  type DbcLicenseModel,
  type DbcRequest,
  type DbcServer,
} from './types.js';
import type { DbcCalculatorConfig } from './config.js';

/**
 * Servers per request. DBC has no documented cap; 25 servers in one request
 * were verified live on 2026-10-18, 20 keeps a margin.
 */
export const DBC_MAX_SERVERS_PER_REQUEST = 20;

/**
 * DBC requires a non-empty SFDC opportunity id; MAT has none, so a fixed
 * placeholder is sent (see task instruction — placeholders were chosen over
 * asking the user for these values).
 */
export const DBC_PLACEHOLDER_OPPORTUNITY_ID = 'MAT';

/** Customer name sent to DBC — the engine only knows the migration id. */
export function dbcCustomerName(migrationId: string): string {
  return `mat-${migrationId}`;
}

const DEFAULT_REGION = 'us-east-1';

type LooseRecord = Record<string, unknown>;

function num(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function firstPositive(...values: unknown[]): number | undefined {
  for (const v of values) {
    const n = num(v);
    if (n !== undefined && n > 0) return n;
  }
  return undefined;
}

/** Region the assessment priced this record for (mirrors assessment.ts). */
export function dbcRegion(record: IInventoryRecord): string {
  return record.targetAWSRegion?.trim() || DEFAULT_REGION;
}

function isSqlServer(record: IInventoryRecord): boolean {
  return record.sourceEngine === 'sqlserver';
}

/** MAT recommends same-engine targets, so source and target engine agree. */
export function dbcEngine(record: IInventoryRecord): DbcEngine {
  return isSqlServer(record) ? 'SQL Server' : 'Oracle';
}

/** DBC spells the non-Enterprise edition differently per engine. */
function standardEdition(record: IInventoryRecord): DbcEdition {
  return isSqlServer(record) ? 'Standard' : 'Standard Edition 2';
}

/** "Enterprise" when the source edition names Enterprise, else Standard. */
export function dbcSourceEdition(record: IInventoryRecord): DbcEdition {
  const loose = record as LooseRecord;
  const raw = String(
    (isSqlServer(record)
      ? loose.sqlServerCurrentEdition
      : record.dbEngineEdition) ?? '',
  ).toLowerCase();
  // Oracle CSVs carry "EE"/"Enterprise Edition"; SQL Server carries
  // "Enterprise Edition (64-bit)" / "Standard Edition".
  if (/enterprise/.test(raw) || /^ee\b/.test(raw)) return 'Enterprise';
  return standardEdition(record);
}

/** Edition of the recommended target (`recEdition` slug → DBC label). */
export function dbcTargetEdition(record: IInventoryRecord): DbcEdition {
  if (record.recEdition === 'enterprise-edition') return 'Enterprise';
  return standardEdition(record);
}

/**
 * The engine's bring-your-own licence label. `BYOM` is the SQL Server-only
 * value in `DbcLicenseModel`; Oracle's bring-your-own option is `BYOL`, and
 * sending Oracle+BYOM is a pair DBC does not recognise.
 */
function bringYourOwn(record: IInventoryRecord): DbcLicenseModel {
  return isSqlServer(record) ? 'BYOM' : 'BYOL';
}

/**
 * Licence model of the recommended target. DBC has no EC2 or RDS Custom
 * target, so those map to the bring-your-own RDS variant — the nearest proxy,
 * and labor cost does not depend on the licence model anyway.
 *
 * Only a *regular RDS* recommendation can report `LI`: RDS Custom License
 * Included (and EC2) have no DBC equivalent to report it against, and neither
 * does a record whose platform is missing or unrecognised — all of those fall
 * back to the engine's bring-your-own label.
 */
export function dbcTargetLicenseModel(
  record: IInventoryRecord,
): DbcLicenseModel {
  // `recLicenseModel` / `recTargetPlatform` are the authoritative fields; a
  // record assessed before the platform/license split carries both inside
  // `recTargetPlatform`, so normalize it as the fallback for each.
  const normalized = normalizeTargetPlatform(record.recTargetPlatform ?? '');
  const platform = normalized?.target;
  // `recLicenseModel` is a plain `z.string()` in the record, so an empty string
  // from a cleared edit or a near-miss like 'LI' must not win over the
  // platform-derived value — `??` let both through, and the DBC request then
  // disagreed with the pricing estimate, which already guards this way.
  const licenseModel = isRdsLicenseModel(record.recLicenseModel)
    ? record.recLicenseModel
    : normalized?.licenseModel;

  // Positive check on the platform rather than ruling out the other two: an
  // absent or unrecognised `recTargetPlatform` leaves `platform` undefined, and
  // ruling out meant a `recLicenseModel: 'li'` on such a record still reported
  // LI — contradicting the rule above, and reporting a DBC target that was
  // never recommended.
  if (platform === 'rds' && licenseModel === 'li') return 'LI';
  return bringYourOwn(record);
}

/** Source vCPUs: the cluster aggregate (Oracle) or logical CPU count (SQL). */
export function dbcSourceVcpus(record: IInventoryRecord): number | undefined {
  const loose = record as LooseRecord;
  return isSqlServer(record)
    ? firstPositive(loose.logicalCpuCount, record.recInstanceVcpu)
    : firstPositive(record.clusterVcpuCount, record.recInstanceVcpu);
}

/** Source storage in GB: allocated storage, falling back to totals / target. */
export function dbcSourceStorageGb(
  record: IInventoryRecord,
): number | undefined {
  const loose = record as LooseRecord;
  return isSqlServer(record)
    ? firstPositive(
        loose.totalStorageGb,
        loose.totalDbSizeGb,
        record.recStorageSizeGB,
      )
    : firstPositive(
        record.storageAllocatedGb,
        record.clusterTotalStorageGb,
        record.storageUsedGb,
        record.recStorageSizeGB,
      );
}

/**
 * A record can be sent to DBC when it was assessed successfully, is included,
 * and carries the source sizing DBC needs.
 */
export function isDbcEligible(record: IInventoryRecord): boolean {
  if (record.included === false) return false;
  if (record.assessmentStatus !== 'success') return false;
  return (
    dbcSourceVcpus(record) !== undefined &&
    dbcSourceStorageGb(record) !== undefined
  );
}

/**
 * Build one DBC server for an eligible record.
 *
 * The recommended instance type is deliberately NOT pinned via
 * `targetInstanceType`: DBC's price catalogue is sparse (it rejected a real
 * db.r7g.4xlarge for Oracle EE BYOL) and a pinned type it cannot price zeroes
 * every figure for that server, labor included. Left empty, DBC always finds
 * an instance of at least `vcpu` vCPUs; labor-cost.ts then rescales its labor
 * figure to the vCPUs MAT actually recommended.
 */
export function toDbcServer(
  record: IInventoryRecord,
  serverName: string,
): DbcServer {
  const engine = dbcEngine(record);
  return {
    serverName,
    sourceDbEngine: engine,
    sourceDbEdition: dbcSourceEdition(record),
    // Hosting location is not captured in the inventory; on-premises is the
    // common case and the conservative labor assumption.
    sourceLocation: 'On-Premises',
    targetDbEngine: engine,
    targetDbEdition: dbcTargetEdition(record),
    targetLicenseModel: dbcTargetLicenseModel(record),
    storage: Math.max(1, Math.round(dbcSourceStorageGb(record) ?? 1)),
    vcpu: Math.max(1, Math.round(dbcSourceVcpus(record) ?? 1)),
    cpuUtilization: 100,
    targetInstanceType: '',
    deploymentOption: record.recRequireMultiAZ ? 'Multi-AZ' : 'Single-AZ',
  };
}

/**
 * Server names must be unique within a request because the response is
 * matched back by name. Two databases can share a `dbIdentifier` (same name
 * on two hosts), so repeats get a numeric suffix: "ORCL", "ORCL (2)".
 */
export function uniqueServerNames(records: IInventoryRecord[]): string[] {
  const seen = new Map<string, number>();
  return records.map((record) => {
    const base = record.dbIdentifier;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return count === 1 ? base : `${base} (${count})`;
  });
}

/** One DBC request plus the record indices its servers came from. */
export interface DbcBatch {
  region: string;
  /** `recordIndices[i]` is the record behind `servers[i]`. */
  recordIndices: number[];
  servers: DbcServer[];
}

/**
 * Group eligible records into DBC batches: one region per request (the API
 * takes a single `aws_region`) and at most {@link DBC_MAX_SERVERS_PER_REQUEST}
 * servers each. Batches are ordered by first appearance so output is
 * deterministic.
 */
export function buildDbcBatches(records: IInventoryRecord[]): DbcBatch[] {
  const byRegion = new Map<string, number[]>();
  records.forEach((record, index) => {
    if (!isDbcEligible(record)) return;
    const region = dbcRegion(record);
    const list = byRegion.get(region) ?? [];
    list.push(index);
    byRegion.set(region, list);
  });

  const batches: DbcBatch[] = [];
  for (const [region, indices] of byRegion) {
    for (
      let start = 0;
      start < indices.length;
      start += DBC_MAX_SERVERS_PER_REQUEST
    ) {
      const slice = indices.slice(start, start + DBC_MAX_SERVERS_PER_REQUEST);
      const sliceRecords = slice.map((recordIndex) => records[recordIndex]!);
      const names = uniqueServerNames(sliceRecords);
      batches.push({
        region,
        recordIndices: slice,
        servers: sliceRecords.map((record, i) =>
          toDbcServer(record, names[i]!),
        ),
      });
    }
  }
  return batches;
}

/** Assemble the request body for one batch. */
export function buildDbcRequest(
  config: Pick<DbcCalculatorConfig, 'userId' | 'user_key'>,
  migrationId: string,
  batch: DbcBatch,
): DbcRequest {
  return {
    dbc_model: DBC_MODEL,
    userId: config.userId,
    user_key: config.user_key,
    customer_name: dbcCustomerName(migrationId),
    opportunity_id: DBC_PLACEHOLDER_OPPORTUNITY_ID,
    aws_region: batch.region,
    // 1-year horizon so the figures line up with MAT's other *YearlyUSD fields.
    tcoHorizon: 1,
    include_license_support_cost: true,
    servers: batch.servers,
  };
}
