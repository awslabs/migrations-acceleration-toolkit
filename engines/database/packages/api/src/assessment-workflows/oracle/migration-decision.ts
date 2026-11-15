/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { Edition, OracleMigrationDecisionOutput } from '../types';
import { estimateCutoverFit } from './export-time-estimation';

export interface MigrationDecisionInput {
  minimalCutoverDowntimeRequired: boolean;
  preferGoldenGate: boolean;
  tableWithoutPk: number;
  allTablesHavePk: boolean;
  allocatedStorage: number;
  storageUsed: number;
  databaseEdition: Edition;
  targetEdition: Edition;
  sourceVersion: number;
  targetVersion: number;
  sourcePlatform: string;
  featureUsage: string[];
  /**
   * Per-schema dump size in GB (Phase 1 `dba_segments`-based `storageUsedGb`).
   * Combined with `cutoverWindowMinutes` to drive the Q1 time-estimation
   * decision inside the DMS-eligible branch. Optional for backward
   * compatibility — when either this or `cutoverWindowMinutes` is omitted,
   * the DMS-eligible branch keeps its pre-Q1 behavior (always Path B).
   */
  dumpSizeGb?: number;
  /**
   * Customer's allowed cutover downtime in minutes (§6.6.2 Q1 input). See
   * `dumpSizeGb` for the optionality/backward-compatibility note.
   */
  cutoverWindowMinutes?: number;
}

export function migrationDecision(
  input: MigrationDecisionInput,
  eventTrail: string[],
): OracleMigrationDecisionOutput {
  eventTrail.push('Making migration decision...');
  if (!input.minimalCutoverDowntimeRequired) {
    eventTrail.push(
      'Minimal cutover downtime not required, proceeding with oracle-data-pump...',
    );
    return 'oracle-data-pump';
  }

  eventTrail.push(
    'Minimum cutover downtime is required, checking if GoldenGate is preferred and eligible...',
  );

  if (
    input.preferGoldenGate &&
    input.tableWithoutPk === 0 &&
    input.allTablesHavePk
  ) {
    eventTrail.push(
      'Golden Gate preferred, no tables without PK, proceeding with oracle-data-pump-and-golden-gate...',
    );

    return 'oracle-data-pump-and-golden-gate';
  }

  // Explain why Golden Gate is not eligible
  const ggReasons: string[] = [];
  if (!input.preferGoldenGate) {
    ggReasons.push('Golden Gate not preferred by user');
  }
  if (input.tableWithoutPk > 0 || !input.allTablesHavePk) {
    ggReasons.push(`${input.tableWithoutPk} table(s) without primary key`);
  }
  if (ggReasons.length > 0) {
    eventTrail.push(
      `Golden Gate not eligible: ${ggReasons.join(', ')}. Checking if storage exceeds 1TB and XTTS is eligible...`,
    );
  }
  const totalStorage = input.allocatedStorage + input.storageUsed;
  if (totalStorage > 1024 && isXttsEligible(input)) {
    eventTrail.push(
      'Storage exceeds 1TB and XTTS eligible, proceeding with xtts...',
    );
    return 'xtts';
  }

  // Explain why XTTS is not eligible
  const xttsReasons: string[] = [];
  if (totalStorage <= 1024) {
    xttsReasons.push(`storage ${totalStorage}GB does not exceed 1TB threshold`);
  }
  const xttsEligibilityReasons = getXttsIneligibilityReasons(input);
  if (xttsEligibilityReasons.length > 0) {
    xttsReasons.push(...xttsEligibilityReasons);
  }

  if (xttsReasons.length > 0) {
    eventTrail.push(
      `XTTS not eligible: ${xttsReasons.join(', ')}. Checking if DMS is eligible...`,
    );
  } else {
    return 'xtts';
  }

  if (isDMSEligible(input)) {
    // Q1: DMS is technically usable, but is it actually *needed*? Only run the
    // time-estimation check when both inputs are supplied — omitting either
    // preserves the pre-Q1 behavior (always Path B when DMS-eligible) for
    // callers that haven't wired up dump size / cutover window yet.
    if (input.dumpSizeGb !== undefined && input.cutoverWindowMinutes !== undefined) {
      const fit = estimateCutoverFit(input.dumpSizeGb, input.cutoverWindowMinutes);
      eventTrail.push(
        `DMS eligible. Q1 time estimate: export=${fit.exportMinutes.toFixed(1)}min, ` +
          `s3Transfer=${fit.s3TransferMinutes.toFixed(1)}min, import=${fit.importMinutes.toFixed(1)}min, ` +
          `+buffer=${fit.bufferMinutes}min, total=${fit.totalMinutes.toFixed(1)}min ` +
          `vs. cutover window=${input.cutoverWindowMinutes}min.`,
      );
      if (fit.fitsWithinWindow) {
        eventTrail.push(
          'DataPump-only fits within the cutover window, proceeding with oracle-data-pump (DataPump only)...',
        );
        return 'oracle-data-pump';
      }
      eventTrail.push(
        'DataPump-only exceeds the cutover window, proceeding with oracle-data-pump-and-aws-dms (DataPump + DMS)...',
      );
      return 'oracle-data-pump-and-aws-dms';
    }

    eventTrail.push(
      'DMS eligible, proceeding with oracle-data-pump-and-aws-dms...',
    );
    return 'oracle-data-pump-and-aws-dms';
  }

  // Minimal downtime needs DMS CDC, but some tables have no primary key, so
  // DMS cannot reliably apply their UPDATEs and DELETEs. The path stays
  // DataPump + DMS CDC so the customer still gets minimal downtime, and the
  // Data Migration Settings task forces Hybrid data migration to No for this
  // database: the customer runs the migration by hand and decides how to
  // handle those tables (configure-execution-settings.ts, isHybridLocked).
  eventTrail.push(
    `${input.tableWithoutPk} table(s) without primary key: proceeding with oracle-data-pump-and-aws-dms, migrated manually (Hybrid data migration = No)...`,
  );
  return 'oracle-data-pump-and-aws-dms';
}

function isXttsEligible(input: MigrationDecisionInput): boolean {
  // feature list 1 in the migration decision doc
  return (
    input.databaseEdition === 'enterprise-edition' &&
    input.targetEdition === 'enterprise-edition' && // source and target must be enterprise
    input.sourceVersion > 11 && // must be 11 or above
    input.sourcePlatform !== 'windows' && // must not be windows
    input.targetVersion > input.sourceVersion && // target version has to be newer
    !input.featureUsage.includes('tde') // must not have tde
  );
}

function getXttsIneligibilityReasons(input: MigrationDecisionInput): string[] {
  const reasons: string[] = [];

  if (input.databaseEdition !== 'enterprise-edition') {
    reasons.push(
      `source edition is ${input.databaseEdition}, requires enterprise-edition`,
    );
  }
  if (input.targetEdition !== 'enterprise-edition') {
    reasons.push(
      `target edition is ${input.targetEdition}, requires enterprise-edition`,
    );
  }
  if (input.sourceVersion <= 11) {
    reasons.push(
      `source version ${input.sourceVersion} is not supported, requires > 11`,
    );
  }
  if (input.sourcePlatform === 'windows') {
    reasons.push('source platform is Windows, not supported');
  }
  if (input.targetVersion < input.sourceVersion) {
    reasons.push(
      `target version ${input.targetVersion} must be newer than source version ${input.sourceVersion}`,
    );
  }
  if (input.featureUsage.includes('tde')) {
    reasons.push('TDE feature is in use, not supported');
  }

  return reasons;
}

function isDMSEligible(input: MigrationDecisionInput): boolean {
  return input.allTablesHavePk && input.tableWithoutPk === 0;
}
