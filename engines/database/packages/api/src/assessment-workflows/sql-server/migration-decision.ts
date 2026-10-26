/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { MIGRATION_DECISION_ERRORS, SqlServerAssessmentError } from './error';
import {
  RdsPlatform,
  SqlServerEdition,
  SqlServerMigrationDecisionOutput,
  isRdsCustomPlatform,
} from '../types';

interface MigrationDecisionInput {
  targetPlatform: RdsPlatform;
  targetEdition: SqlServerEdition;
  massMigrationRequired?: boolean;
  minimalCutoverDowntimeRequired?: boolean;
  allTablesHavePk: boolean;
  usesSparseColumns: boolean;
  usesComputedColumns: boolean;
  usesTemporalTables: boolean;
  usesColumnLevelEncryption: boolean;
  usesClusteredColumnStoreIndex: boolean;
  usesMemoryOptimizedTables: boolean;
  usesDelayedDurability: boolean;
}

function migrationDecision(
  input: MigrationDecisionInput,
  eventTrail: string[],
): SqlServerMigrationDecisionOutput {
  eventTrail.push('Making migration decision...');
  // Keyed off the platform, not a combined platform+license value: RDS Custom
  // uses the Custom strategies (native log shipping / DB mirroring /
  // distributed availability group) under BOTH of its license models, while
  // regular RDS uses the managed-service strategies under both of its own.
  if (!isRdsCustomPlatform(input.targetPlatform)) {
    return migrateRds(input, eventTrail);
  }
  return migrateRdsCustom(input, eventTrail);
}

function migrateRds(
  input: MigrationDecisionInput,
  eventTrail: string[],
): SqlServerMigrationDecisionOutput {
  eventTrail.push(
    'Target platform is RDS, assessing mass migration requirement...',
  );

  if (input.massMigrationRequired) {
    throw new SqlServerAssessmentError(
      MIGRATION_DECISION_ERRORS.MASS_MIGRATION_NOT_SUPPORTED,
      'Mass migration required, contact AWS specialist',
      'migration-decision',
    );
  }

  if (!input.minimalCutoverDowntimeRequired) {
    eventTrail.push(
      'Minimal cutover downtime not required, suggesting native backup & restore...',
    );
    return 'native-backup-restore';
  } else {
    eventTrail.push(
      'Minimal cutover downtime required, checking if all tables have PKs...',
    );
    if (input.allTablesHavePk) {
      eventTrail.push(
        'All tables have PKs, suggesting native backup restore with native replication...',
      );
      return 'native-backup-restore-replication';
    } else {
      eventTrail.push(
        'Not all tables have PKs, assessing eligibility for DMS...',
      );
      if (
        input.usesSparseColumns ||
        input.usesComputedColumns ||
        input.usesTemporalTables ||
        input.usesColumnLevelEncryption ||
        input.usesClusteredColumnStoreIndex ||
        input.usesMemoryOptimizedTables ||
        input.usesDelayedDurability
      ) {
        eventTrail.push(
          'Database features not supported by DMS, suggesting conversation with AWS Specialist SA...',
        );
        throw new SqlServerAssessmentError(
          MIGRATION_DECISION_ERRORS.DMS_INCOMPATIBLE_FEATURES,
          'Database features not supported by DMS, contact AWS Specialist SA',
          'migration-decision',
        );
      } else {
        eventTrail.push(
          'Database features supported by DMS, suggesting native backup restore with DMS...',
        );
        return 'native-backup-restore-dms';
      }
    }
  }
}

function migrateRdsCustom(
  input: MigrationDecisionInput,
  eventTrail: string[],
): SqlServerMigrationDecisionOutput {
  eventTrail.push(
    'Target platform is RDS custom, assessing minimal cutover downtime requirement...',
  );
  if (input.minimalCutoverDowntimeRequired) {
    eventTrail.push(
      'Minimal cutover downtime required, checking on-prem edition...',
    );
    switch (input.targetEdition) {
      case 'standard-edition':
        return 'db-mirroring';
      case 'enterprise-edition':
        return 'distributed-availability-group';
    }
  }
  return 'native-log-shipping';
}

export { migrationDecision };
