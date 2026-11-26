/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { ORACLE_DATA_PUMP_AND_DMS } from '../assessment-workflows/types.js';
import type { IInventoryRecord } from '../schema/inventory.js';

/**
 * The databases in the migration whose IaC cannot be generated because their
 * migration schemas are missing: a DataPump + DMS database's DMS task selects
 * exactly its migration schemas, so with none MAT refuses to generate it
 * (`validateMigrationSchemas` in generate-iac.ts). That refusal comes in the
 * wave, after Review recommended migration, the last place the schemas can
 * still be edited; this finds them in time to stop the assessment from being
 * finalized there. A database left out of the migration is not checked.
 *
 * The pilet imports this same function to warn and disable Finalize before
 * the request is made.
 */
export function databasesMissingMigrationSchemas(
  records: ReadonlyArray<IInventoryRecord>,
): string[] {
  return records
    .filter(
      (r) =>
        r.included !== false &&
        r.recMigrationStrategy === ORACLE_DATA_PUMP_AND_DMS &&
        (r.migrationSchemas ?? []).length === 0,
    )
    .map((r) => r.dbIdentifier);
}

/** Why the assessment cannot be finalized, or undefined when it can. */
export function missingMigrationSchemasProblem(
  records: ReadonlyArray<IInventoryRecord>,
): string | undefined {
  const missing = databasesMissingMigrationSchemas(records);
  if (missing.length === 0) return undefined;
  return (
    `Set the migration schemas of ${missing.join(', ')} before finalizing the assessment. ` +
    `${missing.length === 1 ? 'It migrates' : 'They migrate'} with DataPump + DMS, whose DMS task replicates only the listed schemas, ` +
    `and the infrastructure cannot be generated without them. Edit the database, fill in Migration schemas on the General info tab, and re-assess.`
  );
}
