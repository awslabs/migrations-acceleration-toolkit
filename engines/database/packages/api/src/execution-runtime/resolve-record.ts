/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { IInventoryRecord } from '../schema/inventory.js';
import { asSqlServerRecord } from '../schema/sqlserver-inventory.js';
import {
  findAllLatestRecordsAcrossScopes,
  findRecordsAcrossScopes,
} from '../procedures/inventory-io.js';
import { rdsOracleConfig } from '../assessment-workflows/oracle/config.js';

/**
 * Resolve the inventory records of the databases an execution Async Task
 * instance runs for. `entityIds` comes from the BPMN task's $input.entities
 * mapping (same pattern as generate-iac.ts) — the whole wave; falls back to
 * the migration's latest records when absent (pre-wave-execution callers).
 */
export async function resolveExecutionRecords(
  migrationId: string,
  entityIds: string[] | undefined,
): Promise<IInventoryRecord[]> {
  let records: IInventoryRecord[];
  if (entityIds && entityIds.length > 0) {
    const { records: found, missingIds } = await findRecordsAcrossScopes(
      migrationId,
      entityIds,
    );
    if (missingIds.length > 0) {
      throw new Error(
        `No inventory record found for entity ids: ${missingIds.join(', ')}`,
      );
    }
    records = found;
  } else {
    records = await findAllLatestRecordsAcrossScopes(migrationId);
    // Without the wave's entity list (the BPMN maps a missing one to []),
    // the migration's records are a guess, not the wave: running every one of
    // them would act on databases outside this wave. Only a migration of one
    // database can be resolved that way.
    if (records.length > 1) {
      throw new Error(
        `This task was started without the wave's databases, and migration ${migrationId} has ${records.length}, so MAT cannot tell which ones it is for. Add the databases to the wave and re-run it.`,
      );
    }
  }

  if (records.length === 0) {
    throw new Error(`No inventory records found for migration ${migrationId}`);
  }
  return records;
}

/**
 * The application schemas the execution tasks move and verify. `dbIdentifier` is a
 * database/PDB name and is NOT interchangeable with a schema name, so this
 * never falls back to it: an empty `migrationSchemas` means discovery hasn't
 * populated it (or Review Inventory cleared it), and continuing would export
 * zero objects from a SCHEMA_EXPR that matches nothing — a DataPump job that
 * reports COMPLETED while moving no data. Fail loudly instead.
 */
export function resolveMigrationSchemas(record: IInventoryRecord): string[] {
  const schemas = (record.migrationSchemas ?? [])
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);

  if (schemas.length === 0) {
    throw new Error(
      `Inventory record ${record.dbIdentifier} has no migrationSchemas — set the application schema owners in Review Inventory before the data migration starts. (dbIdentifier is a database/PDB name and cannot be used as a schema name.)`,
    );
  }
  return schemas;
}

export function listedMigrationDatabases(record: IInventoryRecord): string[] {
  return asSqlServerRecord(record).migrationDatabases ?? [];
}

/** What is wrong with a server whose inventory row lists no Migration Databases, and what fixes it. */
export const NO_MIGRATION_DATABASES =
  "Native backup and restore has nothing to migrate on a server whose inventory row lists no Migration Databases, and this migration's inventory can no longer change. To migrate the server, list its databases in its row, or None to only assess it, in a new migration's inventory.";

/** The refusal for those servers, followed by their identifiers. */
export const NO_MIGRATION_DATABASES_LISTED_FOR = `${NO_MIGRATION_DATABASES} No Migration Databases are listed for`;

/**
 * The Target's Oracle major version, used to pick the DataPump Export dump
 * format (§6.4.1 B1). A dump is only readable by an Import at or above the
 * version that wrote it, so getting this wrong does not fail the Export — it
 * fails the *Import*, one task later, with an opaque `ORA-39001` after the
 * whole dump has already been produced, hashed, and uploaded.
 *
 * `recTargetVersion` is the assessment's recommendation and is authoritative
 * when present. `dbEngineVersion` is the *Source's* version, so it is
 * deliberately NOT used as a fallback the way generate-iac.ts does: there it
 * describes a migrate-as-is target, but here substituting the Source version
 * means "no downgrade", which reintroduces exactly the failure above whenever
 * the Source is newer than the Target. An unassessed record falls back to
 * rdsOracleConfig.minimumSupportedVersion (19) — the only major version RDS
 * for Oracle offers for oracle-se2/oracle-ee — which is both the safe choice
 * (a 19c dump imports into anything 19c or newer) and the value assessment
 * would have produced.
 */
export function resolveTargetOracleVersion(record: IInventoryRecord): number {
  const version =
    record.recTargetVersion ?? rdsOracleConfig.minimumSupportedVersion;
  if (
    !Number.isInteger(version) ||
    version < rdsOracleConfig.minimumSupportedVersion
  ) {
    throw new Error(
      `Inventory record ${record.dbIdentifier} has recTargetVersion ${record.recTargetVersion}, which RDS for Oracle does not offer — the minimum supported major version is ${rdsOracleConfig.minimumSupportedVersion}. Re-run Assessment or correct the target version in Review Inventory before the data migration starts.`,
    );
  }
  return version;
}
