/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  AssessmentResult,
  RecommendationOverrides,
  SqlServerAssessmentInput,
  SqlServerAssessmentQuestionnaires,
  SqlServerAssessmentResult,
  SqlServerEdition,
  SqlServerMigrationDecisionOutput,
} from '../types';
import {
  SIZING_ERRORS,
  SqlServerAssessmentError,
  TARGET_SELECTION_ERRORS,
  VERSION_PARSE_ERRORS,
} from './error';

import { assessVersionUpgrade } from './version-upgrade';
import { decideTarget } from './target-selection';
import {
  downgradeEdition,
  recommendDeveloperForNonProd,
} from './downgrade-decision';
import { migrationDecision } from './migration-decision';
import {
  calculateMemoryRequirements,
  calculatevCPURequirements,
  sizeRdsInstance,
} from './sizing-rds';
import {
  EngineVersionNotAvailableError,
  resolveReadReplicaCount,
  resolveReadReplicaSizing,
} from '../rds-client';
import { ReadReplicaSizing } from '../types';

function parseSqlServerMajorVersion(version: string): number {
  const major = parseInt(version.split('.')[0], 10);
  if (isNaN(major) || major <= 0) {
    throw new SqlServerAssessmentError(
      VERSION_PARSE_ERRORS.INVALID_VERSION,
      `Unable to parse SQL Server major version from "${version}"`,
      'version-upgrade',
    );
  }
  return major;
}

async function getSqlServerAssessment(
  input: SqlServerAssessmentInput,
  questionaires: SqlServerAssessmentQuestionnaires,
  overrides?: RecommendationOverrides,
): Promise<SqlServerAssessmentResult> {
  const eventTrail: string[] = [];
  // Track the phase in flight so an unexpected exception (e.g. a transient AWS
  // SDK failure inside sizing) can be reported against the right phase with the
  // trail accumulated so far, instead of collapsing into an empty-trail
  // UNKNOWN_ERROR.
  let currentPhase: NonNullable<AssessmentResult['error']>['phase'] =
    'version-upgrade';
  try {
    eventTrail.push('Starting SQL Server assessment...');
    const majorVersion = parseSqlServerMajorVersion(input.databaseVersion);
    eventTrail.push(
      `Parsed major version ${majorVersion} from input version ${input.databaseVersion}`,
    );

    // step 1: version upgrade assessment.
    // A manual override of the target version short-circuits the upgrade
    // decision (and its incompatibility errors).
    let versionUpgradeAssessment;
    if (overrides?.targetVersion !== undefined) {
      eventTrail.push(
        `Using overridden target version: ${overrides.targetVersion}`,
      );
      versionUpgradeAssessment = {
        target: overrides.targetVersion,
        isUpgradeRequired: overrides.targetVersion > majorVersion,
      };
    } else {
      versionUpgradeAssessment = assessVersionUpgrade(
        {
          currentVersion: majorVersion,
          isCompatibleWithMinimumSupportedVersion:
            questionaires.isCompatibleWithMinimumVersion,
          isCOTSApplicationCompatibleWithMinimumSupportedVersion:
            questionaires.isCOTSApplicationCompatibleWithMinimumSupportedVersion,
          isCOTSApplication: questionaires.isCOTSApplication,
          isUpgradeTo2019OrNewerPlanned:
            questionaires.isUpgradeTo2019OrNewerPlanned,
        },
        eventTrail,
      );
    }

    // step 2: target assessment.
    // A manual override of the target platform is taken as-is (including 'ec2').
    currentPhase = 'target-selection';
    let targetAssessment;
    if (overrides?.targetPlatform !== undefined) {
      eventTrail.push(
        `Using overridden target platform: ${overrides.targetPlatform}`,
      );
      targetAssessment = { target: overrides.targetPlatform };
    } else {
      targetAssessment = decideTarget(
        {
          version: versionUpgradeAssessment.target,
          featureUsage: input.featureUsage,
          needsOsLevelOrSysAccess:
            questionaires.osLevelAccessRequired ||
            questionaires.systemAccessRequired,
          biFeaturesInUse: input.biFeatures,
          softwareAssuranceAvailable: questionaires.softwareAssuranceAvailable,
          utilisationMetrics: input.utilisationMetrics,
        },
        eventTrail,
      );
    }

    if (targetAssessment.target === 'ec2') {
      eventTrail.push(
        'Suggested target is ec2, ending assessment workflow and suggest discussions with AWS specialists...',
      );

      return {
        target: targetAssessment,
        error: {
          code: TARGET_SELECTION_ERRORS.CONTACT_SPECIALIST_EC2,
          message: 'Contact AWS Specialist to discuss SQL Server on EC2',
          phase: 'target-selection',
        },
        eventTrail,
      };
    }

    const sourceEdition = getSqlServerEdition(input.databaseEdition);

    // Environment-driven edition recommendation, decided before sizing so the
    // Developer Edition constraints and pricing feed into instance selection.
    // Skipped when the edition is manually overridden.
    const nonProdDeveloperEdition =
      overrides?.edition === undefined
        ? recommendDeveloperForNonProd(
            sourceEdition,
            questionaires.environment,
            eventTrail,
          )
        : undefined;

    // step 3: edition downgrade assessment.
    // This MUST run before sizing: the recommended (post-downgrade) edition
    // drives the pricing SKU, so an Enterprise source that is downgraded to
    // Standard must be priced at the Standard rate, not the (much higher)
    // Enterprise rate. The size-limit check therefore keys off the
    // edition-independent sizing *requirements* (computed the same way sizing
    // computes them) rather than a concrete selected instance.
    // A manual override, or the environment-driven Developer recommendation,
    // is taken as-is and short-circuits the downgrade logic.
    currentPhase = 'edition-downgrade';
    let downgradeAssessment;
    if (overrides?.edition !== undefined) {
      eventTrail.push(`Using overridden edition: ${overrides.edition}`);
      downgradeAssessment = overrides.edition;
    } else if (nonProdDeveloperEdition !== undefined) {
      downgradeAssessment = nonProdDeveloperEdition;
    } else {
      const requiredVCPU = calculatevCPURequirements(input.utilisationMetrics);
      const requiredMemoryGiB = calculateMemoryRequirements(
        input.utilisationMetrics,
      );
      downgradeAssessment = downgradeEdition(
        {
          currentEdition: sourceEdition,
          isReadReplicaRequired: questionaires.isReadReplicaRequired,
          requiredVCPU,
          requiredMemoryGiB,
          rebuildingIndexesOnline:
            questionaires.isRebuildingIndexesOnlineRequired,
          sqlServerDatabaseFeatures: input.featureUsage,
          targetVersion: versionUpgradeAssessment.target,
          isUpgradeTo2019OrNewerPlanned:
            questionaires.isUpgradeTo2019OrNewerPlanned,
        },
        eventTrail,
      );
    }

    // Edition used to constrain and price the instance during sizing: the
    // recommended (post-downgrade) edition, so an Enterprise source downgraded
    // to Standard is sized/priced as Standard and a non-prod Developer switch
    // feeds the Developer sizing/pricing constraints.
    const sizingEdition = downgradeAssessment as SqlServerEdition;

    // step 4: sizing.
    // Both RDS Custom targets use a `custom-sqlserver-*` engine so they are
    // priced from the dedicated RDS Custom SKUs: `rds-custom` is RDS Custom
    // with License Included (AWS-provided media) and `rds-byom` is RDS Custom
    // with Bring Your Own Media (Customer-provided media). `rds-li` is regular
    // Amazon RDS. The License-Included vs BYOM distinction is carried by the
    // sizing `licenseType` (derived from the target) and resolved to the
    // correct Custom media-type SKU during pricing.
    //
    // The engine's edition suffix comes from the recommended (post-downgrade)
    // edition — not the source edition — so the pricing SKU matches what the
    // recommendation actually proposes (e.g. Standard, not Enterprise).
    currentPhase = 'sizing';
    const isCustom =
      targetAssessment.target === 'rds-custom' ||
      targetAssessment.target === 'rds-byom';
    // Both Enterprise and Developer editions run on the `-ee` engine: Developer
    // Edition is functionally equivalent to Enterprise, and its supported
    // instance classes (m6i/r6i) are only orderable under the `sqlserver-ee`
    // engine — the `sqlserver-se` (Standard) engine offers a different, smaller
    // class set that excludes them. Querying `-se` for a Developer source
    // therefore returns no eligible classes and sizing fails. Developer pricing
    // is keyed off `sourceEdition === 'developer-edition'` (its own compute-only
    // SKUs), so it stays correct regardless of which engine name is used here.
    const usesEnterpriseEngine =
      downgradeAssessment === 'enterprise-edition' ||
      downgradeAssessment === 'developer-edition';
    const engineName = usesEnterpriseEngine
      ? isCustom
        ? 'custom-sqlserver-ee'
        : 'sqlserver-ee'
      : isCustom
        ? 'custom-sqlserver-se'
        : 'sqlserver-se';

    let sizingAssessment;
    try {
      sizingAssessment = await sizeRdsInstance(
        {
          engine: engineName,
          version: `${versionUpgradeAssessment.target}.00`,
          region: questionaires.targetAWSRegion,
          utilisationMetrics: input.utilisationMetrics,
          target: targetAssessment.target,
          deploymentOption: questionaires.requireMultiAZ
            ? 'Multi-AZ'
            : 'Single-AZ',
          environment: questionaires.environment,
          optimiseForLicense: questionaires.optimiseForLicense,
          sourceEdition: sizingEdition,
          // Developer EE vs SE follows the SOURCE edition: an Enterprise source
          // keeps the Enterprise feature set, so it sizes against Developer EE.
          // (The recommended edition is already 'developer-edition' here, so the
          // engine name alone can't distinguish the two variants.)
          developerVariant:
            sourceEdition === 'enterprise-edition' ? 'ee' : 'se',
        },
        eventTrail,
        overrides,
      );
    } catch (sizingError) {
      // AWS offers no engine version for the recommended target on this engine —
      // e.g. RDS Custom for SQL Server has no template for the source's major
      // version (2016/2017 run only on 2019/2022). This is a real, actionable
      // constraint, not an internal fault, so route it to a DB Specialist SA
      // with a clear message (and, when applicable, point out that planning an
      // upgrade to SQL 2019+ would let automated sizing proceed) instead of
      // letting a bare Error surface as an opaque UNKNOWN_ERROR.
      if (sizingError instanceof EngineVersionNotAvailableError) {
        const upgradeHint =
          isCustom && !questionaires.isUpgradeTo2019OrNewerPlanned
            ? ' Planning an upgrade to SQL Server 2019 or newer would allow automated sizing to proceed.'
            : '';
        eventTrail.push(
          `${targetAssessment.target} for SQL Server does not offer an engine version for SQL Server major version ${versionUpgradeAssessment.target}.${upgradeHint} Suggesting discussion with AWS DB Specialist SA, ending the workflow...`,
        );
        throw new SqlServerAssessmentError(
          SIZING_ERRORS.ENGINE_VERSION_NOT_SUPPORTED,
          `${targetAssessment.target} for SQL Server does not support the recommended version (SQL Server ${versionUpgradeAssessment.target}); arrange a discussion with AWS DB Specialist SA.${upgradeHint}`,
          'sizing',
        );
      }
      throw sizingError;
    }

    // step 4b: read-replica sizing. Independent of the edition decision — a
    // read-replica requirement affects cost regardless of edition. Resolve the
    // count (questionnaire + any override) and, when >= 1, derive the replica
    // class + Single-AZ pricing. Priced with the recommended (post-downgrade)
    // edition so the license SKU matches the recommendation.
    let readReplica: ReadReplicaSizing | undefined;
    const readReplicaCount = resolveReadReplicaCount(
      questionaires.isReadReplicaRequired,
      questionaires.readReplicaCount,
      overrides?.readReplicaCount,
      eventTrail,
    );
    if (readReplicaCount >= 1) {
      readReplica = await resolveReadReplicaSizing({
        master: sizingAssessment,
        count: readReplicaCount,
        instanceTypeOverride: overrides?.readReplicaInstanceType,
        engine: engineName,
        version: `${versionUpgradeAssessment.target}.00`,
        region: questionaires.targetAWSRegion,
        licenseType:
          targetAssessment.target === 'rds-byom' ? 'rds-byom' : 'rds-li',
        environment: questionaires.environment,
        sourceEdition: sizingEdition,
        eventTrail,
      });
    }

    // step 5: migration strategy.
    // A manual override of the migration strategy is taken as-is.
    currentPhase = 'migration-decision';
    let migrationAssessment: SqlServerMigrationDecisionOutput;
    if (overrides?.migrationStrategy !== undefined) {
      eventTrail.push(
        `Using overridden migration strategy: ${overrides.migrationStrategy}`,
      );
      migrationAssessment =
        overrides.migrationStrategy as SqlServerMigrationDecisionOutput;
    } else {
      migrationAssessment = migrationDecision(
        {
          targetPlatform: targetAssessment.target,
          targetEdition: downgradeAssessment,
          minimalCutoverDowntimeRequired:
            questionaires.minimalCutoverDowntimeRequired,
          allTablesHavePk: questionaires.allTableHavePK,
          usesSparseColumns: questionaires.usesSparseColumns,
          usesComputedColumns: questionaires.usesComputedColumns,
          usesTemporalTables: questionaires.usesTemporalTables,
          usesColumnLevelEncryption: questionaires.usesColumnLevelEncryption,
          usesClusteredColumnStoreIndex:
            questionaires.usesClusteredColumnStoreIndex,
          usesMemoryOptimizedTables: questionaires.usesMemoryOptimizedTables,
          usesDelayedDurability: questionaires.usesDelayedDurability,
        },
        eventTrail,
      );
    }

    return {
      eventTrail,
      versionUpgrade: versionUpgradeAssessment,
      target: targetAssessment,
      sizing: sizingAssessment,
      readReplica,
      edition: downgradeAssessment,
      migration: migrationAssessment,
    };
  } catch (error) {
    if (error instanceof SqlServerAssessmentError) {
      return {
        error: {
          code: error.code,
          message: error.message,
          phase: error.phase,
        },
        eventTrail,
      };
    }
    // Unexpected error (e.g. a transient AWS SDK failure during sizing). Report
    // it as a standard error result carrying the phase in flight and the trail
    // accumulated so far, so the reviewer can see how far the assessment got
    // rather than an opaque empty-trail UNKNOWN_ERROR.
    const message = error instanceof Error ? error.message : String(error);
    eventTrail.push(`Unexpected error during ${currentPhase}: ${message}`);
    return {
      error: {
        // Keep the existing UNKNOWN_ERROR code so the assessment BPMN still
        // routes this to the "Review with AWS Specialist" task; the fix here is
        // that the phase and accumulated trail are now populated.
        code: 'UNKNOWN_ERROR',
        message,
        phase: currentPhase,
      },
      eventTrail,
    };
  }
}

function getSqlServerEdition(currentEdition: string): SqlServerEdition {
  const lowerCase = currentEdition.toLowerCase();

  if (lowerCase.includes('enterprise')) {
    return 'enterprise-edition';
  } else if (lowerCase.includes('standard')) {
    return 'standard-edition';
  } else if (lowerCase.includes('web')) {
    return 'web-edition';
  } else if (lowerCase.includes('developer')) {
    return 'developer-edition';
  } else {
    return 'standard-edition';
  }
}

export { getSqlServerAssessment };
