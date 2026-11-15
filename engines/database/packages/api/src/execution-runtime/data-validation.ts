/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  runSqlInline,
  buildConnectString,
} from '../oracle-collector/sqlplus-executor.js';
import { buildTargetConnectString } from './target-connection.js';
import { sanitizeProjectName } from '../procedures/generate-iac.js';
import {
  loadExecutionSettings,
  loadOrCreateExternalId,
} from '../procedures/inventory-io.js';
import { MigrationExecutionSettingsSchema } from '../schema/execution-settings.js';
import type {
  IDataValidationOutput,
  RowCountResultSchema,
  ChecksumResultSchema,
  SequenceAdjustmentSchema,
  IdentityAdjustmentSchema,
} from '../schema/oracle-execution-tasks.js';
import type { IInventoryRecord } from '../schema/inventory.js';
import { ORACLE_DATA_PUMP_AND_DMS } from '../assessment-workflows/types.js';
import type { ExecutionRunContext } from '../procedures/execution-async-tasks.js';
import type { z } from 'zod';
import { assumeExecutorRole } from './executor-credentials.js';
import { missingTargetAccountError } from './executor-role.js';
import { readCfnStackOutputs } from './cfn-outputs.js';
import { getTargetDbSecret } from './target-db-secret.js';
import { assertTargetCredentialsUsable } from './target-auth-failure.js';
import { getOracleSourceDbSecret } from './source-db-secret.js';
import { resolveMigrationSchemas } from './resolve-record.js';
import { loadIdentityColumns } from './identity-column-store.js';
import {
  isSameColumn,
  readIdentityColumnStates,
  restoreIdentityColumns,
  type IdentityColumn,
  type IdentityColumnState,
} from './identity-columns.js';
import {
  buildRestartSequenceSql,
  buildChecksumSql,
  buildPkIntegritySql,
  buildRowCountSql,
  buildSequenceLastNumberSql,
  parseChecksums,
  parseChecksumErrors,
  parsePkIntegrityResults,
  parseRowCounts,
  parseSequenceLastNumbers,
  sequenceRestartValue,
} from './data-validation-plsql-templates.js';
import { formatSqlErrors } from '../utils/errors.js';

type RowCountResult = z.TypeOf<typeof RowCountResultSchema>;
type ChecksumResult = z.TypeOf<typeof ChecksumResultSchema>;
type SequenceAdjustment = z.TypeOf<typeof SequenceAdjustmentSchema>;
type IdentityAdjustment = z.TypeOf<typeof IdentityAdjustmentSchema>;

/**
 * af3DataValidation (§5.5 F3). Row count/checksum/sequence comparisons need
 * Source-side values, which MAT reads itself over a Source connection. Only a
 * Hybrid wave reaches it: with Hybrid data migration = No the wave takes the
 * manual branch after Deploy. PK integrity is Target-only (catches DMS CDC
 * apply anomalies and post-Import constraint state).
 */
export async function runDataValidation(
  migrationId: string,
  record: IInventoryRecord,
  context: Pick<ExecutionRunContext, 'withSourceHost'> = {
    withSourceHost: (work) => work(),
  },
): Promise<IDataValidationOutput> {
  const settings =
    (await loadExecutionSettings(migrationId, record.dbIdentifier)) ??
    MigrationExecutionSettingsSchema.parse({ migrationId });

  const projectName = sanitizeProjectName(record.dbIdentifier);

  if (!settings.targetAwsAccountId) {
    throw missingTargetAccountError(migrationId, projectName);
  }
  const region = record.targetAWSRegion;
  // The application schemas DataPump moved (a1DataPumpExport's SCHEMA_EXPR),
  // so both sides of every comparison below cover exactly what was migrated.
  const schemaOwners = resolveMigrationSchemas(record);

  const externalId = await loadOrCreateExternalId(migrationId, projectName);
  const credentials = assumeExecutorRole(
    settings.targetAwsAccountId,
    projectName,
    externalId,
  );

  const targetSecret = await getTargetDbSecret(
    projectName,
    credentials,
    region,
  );
  const rdsOutputs = await readCfnStackOutputs(
    `${projectName}-rds`,
    credentials,
    region,
  );
  const targetConnectString = buildTargetConnectString(
    targetSecret,
    rdsOutputs,
  );

  // I-23: same reasoning as a2ImportToRds — a Target secret that has drifted
  // from the instance's master password is reported as such, not as a failure of
  // the first checksum query.
  await assertTargetCredentialsUsable({
    connectString: targetConnectString,
    projectName,
    endpointAddress: rdsOutputs.EndpointAddress,
    credentials,
    region,
  });

  // Target-side reads (always, both modes).
  const targetRowCountsResult = await runSqlInline(
    targetConnectString,
    buildRowCountSql(schemaOwners),
  );
  const targetRowCounts = parseRowCounts(targetRowCountsResult.stdout);

  const targetChecksumsResult = await runSqlInline(
    targetConnectString,
    buildChecksumSql(schemaOwners),
  );
  const targetChecksums = parseChecksums(targetChecksumsResult.stdout);
  const targetChecksumErrors = parseChecksumErrors(
    targetChecksumsResult.stdout,
  );

  const targetSequencesResult = await runSqlInline(
    targetConnectString,
    buildSequenceLastNumberSql(schemaOwners),
  );
  const targetSequences = parseSequenceLastNumbers(
    targetSequencesResult.stdout,
  );

  const targetPkResult = await runSqlInline(
    targetConnectString,
    buildPkIntegritySql(schemaOwners),
  );
  const pkIntegrityResults = parsePkIntegrityResults(targetPkResult.stdout);

  const sourceSecret = await getOracleSourceDbSecret(
    projectName,
    credentials,
    region,
  );
  const sourceConnectString = buildConnectString(
    sourceSecret.username,
    sourceSecret.password,
    sourceSecret.host,
    sourceSecret.port,
    sourceSecret.connectType,
    sourceSecret.connectValue,
  );

  // A full read of every table on the Source, counted against the host's
  // limit together with the Exports running there.
  const source = await context.withSourceHost(async () => ({
    rowCounts: await runSqlInline(
      sourceConnectString,
      buildRowCountSql(schemaOwners),
    ),
    checksums: await runSqlInline(
      sourceConnectString,
      buildChecksumSql(schemaOwners),
    ),
    sequences: await runSqlInline(
      sourceConnectString,
      buildSequenceLastNumberSql(schemaOwners),
    ),
  }));
  const sourceRowCounts = parseRowCounts(source.rowCounts.stdout);
  const sourceChecksums = parseChecksums(source.checksums.stdout);
  const sourceChecksumErrors = parseChecksumErrors(source.checksums.stdout);
  const sourceSequences = parseSequenceLastNumbers(source.sequences.stdout);

  // Compare row counts (union of table names from both sides so a table
  // missing entirely on one side still shows up as a mismatch).
  const rowCountResults: RowCountResult[] = [];
  const rowCountTableNames = new Set([
    ...sourceRowCounts.map((r) => r.tableName),
    ...targetRowCounts.map((r) => r.tableName),
  ]);
  for (const tableName of rowCountTableNames) {
    const sourceCount =
      sourceRowCounts.find((r) => r.tableName === tableName)?.count ?? null;
    const targetCount =
      targetRowCounts.find((r) => r.tableName === tableName)?.count ?? null;
    rowCountResults.push({
      tableName,
      sourceCount,
      targetCount,
      match: sourceCount !== null && sourceCount === targetCount,
    });
  }

  // Compare checksums. Tables that reported MAT_CHECKSUM_ERROR are folded into
  // the same union: a table whose checksum failed on both sides emits no
  // MAT_CHECKSUM line at all, so keying only off successful reads would drop it
  // from the report and let `overallPassed` stay true — the contents of a wide
  // table would go unverified while reading as verified.
  const checksumResults: ChecksumResult[] = [];
  const checksumTableNames = new Set([
    ...sourceChecksums.map((c) => c.tableName),
    ...targetChecksums.map((c) => c.tableName),
    ...sourceChecksumErrors.map((c) => c.tableName),
    ...targetChecksumErrors.map((c) => c.tableName),
  ]);
  for (const tableName of checksumTableNames) {
    const sourceChecksum =
      sourceChecksums.find((c) => c.tableName === tableName)?.checksum ?? null;
    const targetChecksum =
      targetChecksums.find((c) => c.tableName === tableName)?.checksum ?? null;
    checksumResults.push({
      tableName,
      sourceChecksum,
      targetChecksum,
      sourceError:
        sourceChecksumErrors.find((c) => c.tableName === tableName)?.error ??
        null,
      targetError:
        targetChecksumErrors.find((c) => c.tableName === tableName)?.error ??
        null,
      match: sourceChecksum !== null && sourceChecksum === targetChecksum,
    });
  }

  // Sequences: restart every Target sequence one past the Source's last_number,
  // to avoid post-cutover PK collisions with rows that arrived using the
  // Source's values (§5.5's "sequence-value re-set"). Every sequence, not only
  // those behind, as the AWS cutover procedure does: a Target ahead of the
  // Source holds no row above the Source's values unless it has rows of its own.
  //
  // That is the case this holds back for. Rows written on the Target alone
  // (a trigger firing during CDC, a test left behind) take the Target
  // sequence's numbers, and moving the sequence back would collide with them
  // (measured, records/verify-13-restart-ahead-20261028). Such rows show up as
  // a row-count mismatch, so a mismatch leaves every sequence as it is.
  // Checksums are not part of the condition: they compare row contents, which
  // say nothing about extra rows, and a table whose checksum cannot be computed
  // would otherwise hold every sequence back.
  const rowCountsMatch = rowCountResults.every((r) => r.match);
  const sequenceAdjustments: SequenceAdjustment[] = [];
  for (const sourceSeq of sourceSequences) {
    const targetSeq = targetSequences.find(
      (s) => s.sequenceName === sourceSeq.sequenceName,
    );
    // A sequence absent from the Target is not one sitting at 0: ALTER SEQUENCE
    // on a name that does not exist raises ORA-02289. It is reported as a
    // failure instead — a Source sequence missing from the Target means the
    // schema did not import completely, which the DBA needs to see before
    // releasing in UF4.
    const missingOnTarget = targetSeq === undefined;
    const targetLastNumberBefore =
      targetSeq === undefined ? null : String(targetSeq.lastNumber);
    const needsAdvance = !missingOnTarget && rowCountsMatch;

    // Sequence names arrive owner-qualified (`OWNER.SEQ`) from
    // buildSequenceLastNumberSql; ALTER SEQUENCE needs the two parts
    // separately; a bare name falls back to the only owner in scope.
    const dotIndex = sourceSeq.sequenceName.indexOf('.');
    const owner =
      dotIndex > 0
        ? sourceSeq.sequenceName.slice(0, dotIndex)
        : schemaOwners[0];
    const bareSequenceName =
      dotIndex > 0
        ? sourceSeq.sequenceName.slice(dotIndex + 1)
        : sourceSeq.sequenceName;

    // One past the Source's last_number, in the sequence's direction
    // (sequenceRestartValue): `last_number` is the on-disk high-water mark,
    // already up to CACHE entries past what the sequence has issued.
    const restartAt = sequenceRestartValue(
      sourceSeq.lastNumber,
      sourceSeq.incrementBy,
    );
    if (needsAdvance) {
      const restart = await runSqlInline(
        targetConnectString,
        buildRestartSequenceSql(owner, bareSequenceName, restartAt),
      );
      if (restart.errors.length > 0 || restart.exitCode !== 0) {
        throw new Error(
          `Restarting sequence ${sourceSeq.sequenceName} on the Target failed: ${
            formatSqlErrors(restart.errors) ||
            `sqlplus exited with ${restart.exitCode}`
          }`,
        );
      }
    }

    sequenceAdjustments.push({
      sequenceName: sourceSeq.sequenceName,
      sourceLastNumber: String(sourceSeq.lastNumber),
      targetLastNumberBefore,
      targetLastNumberAfter: needsAdvance
        ? String(restartAt)
        : targetLastNumberBefore,
      missingOnTarget,
      adjusted: needsAdvance,
      ...(!missingOnTarget && !rowCountsMatch
        ? { skippedReason: 'row-count-mismatch' as const }
        : {}),
    });
  }

  const identity = await validateIdentityColumns(
    migrationId,
    record,
    targetConnectString,
    schemaOwners,
  );

  const overallPassed =
    rowCountResults.every((r) => r.match) &&
    checksumResults.every((c) => c.match) &&
    sequenceAdjustments.every((s) => !s.missingOnTarget) &&
    identity.passed &&
    pkIntegrityResults.every(
      (p) => p.duplicatePkCount === 0 && p.constraintEnabled && p.indexValid,
    );

  return {
    rowCountResults,
    checksumResults,
    sequenceAdjustments,
    identityAdjustments: identity.adjustments,
    identityRecordFound: identity.recordFound,
    pkIntegrityResults,
    overallPassed,
    completedAt: new Date().toISOString(),
  };
}

/**
 * Identity columns (identity-columns.ts). For a database migrated with
 * DataPump + DMS, sets each column back to the kind recorded after the Import
 * and restarts it one past its current maximum — CDC has inserted ids the
 * Target's identity sequence never issued. A DataPump-only database needs no
 * change: the Import itself starts each column one past its maximum, and
 * nothing changed its kind. Both are then checked: the kind is the recorded
 * one, and the next id does not already exist.
 *
 * Without a record, a DataPump + DMS database's columns are left alone and the
 * comparison does not pass: they were set to BY DEFAULT ON NULL for CDC, and
 * reading their kind off the Target now would "restore" exactly that.
 */
async function validateIdentityColumns(
  migrationId: string,
  record: IInventoryRecord,
  targetConnectString: string,
  schemaOwners: string[],
): Promise<{
  adjustments: IdentityAdjustment[];
  recordFound: boolean;
  passed: boolean;
}> {
  const pathB = record.recMigrationStrategy === ORACLE_DATA_PUMP_AND_DMS;
  const recorded = await loadIdentityColumns(migrationId, record.dbIdentifier);
  const before = await readIdentityColumnStates(
    targetConnectString,
    schemaOwners,
  );

  const recordMissing = pathB && recorded === null && before.length > 0;
  const restore = pathB && recorded !== null && recorded.length > 0;
  if (restore) {
    // Only the recorded columns that are still identity columns: a column
    // that is not would fail the whole script, and is reported below.
    await restoreIdentityColumns(
      targetConnectString,
      recorded.filter((r) => before.some((b) => isSameColumn(b, r))),
    );
  }
  const after = restore
    ? await readIdentityColumnStates(targetConnectString, schemaOwners)
    : before;

  const adjustments: IdentityAdjustment[] = after.map((state) => {
    const rec = recorded?.find((r) => isSameColumn(r, state)) ?? null;
    const was = before.find((b) => isSameColumn(b, state)) ?? null;
    return {
      tableName: `${state.owner}.${state.tableName}`,
      columnName: state.columnName,
      recordedGenerationType: rec?.generationType ?? null,
      recordedDefaultOnNull: rec?.defaultOnNull ?? null,
      generationType: state.generationType,
      defaultOnNull: state.defaultOnNull,
      startWithBefore: was?.startWith ?? null,
      startWithAfter: state.startWith,
      maxValue: state.maxValue,
      restored: restore && rec !== null,
      definitionMatches: rec ? sameKind(rec, state) : null,
      nextValueClear: isNextValueClear(state),
      missingOnTarget: false,
    };
  });
  for (const rec of recorded ?? []) {
    if (after.some((a) => isSameColumn(a, rec))) continue;
    adjustments.push({
      tableName: `${rec.owner}.${rec.tableName}`,
      columnName: rec.columnName,
      recordedGenerationType: rec.generationType,
      recordedDefaultOnNull: rec.defaultOnNull,
      generationType: null,
      defaultOnNull: null,
      startWithBefore: null,
      startWithAfter: null,
      maxValue: null,
      restored: false,
      definitionMatches: false,
      nextValueClear: false,
      missingOnTarget: true,
    });
  }

  return {
    adjustments,
    recordFound: !recordMissing,
    passed:
      !recordMissing &&
      adjustments.every(
        (a) =>
          !a.missingOnTarget &&
          a.nextValueClear &&
          a.definitionMatches !== false,
      ),
  };
}

function sameKind(a: IdentityColumn, b: IdentityColumn): boolean {
  return (
    a.generationType === b.generationType && a.defaultOnNull === b.defaultOnNull
  );
}

/** The next id the column issues does not already exist. `START WITH` is that
 * next id as long as nothing has drawn from the sequence since it was set —
 * the Import or the restore above, with the application still off the
 * Target. */
function isNextValueClear(state: IdentityColumnState): boolean {
  if (state.maxValue === null) return true;
  return state.startWith !== null && state.startWith > state.maxValue;
}
