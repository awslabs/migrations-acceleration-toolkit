/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  AssessmentResult,
  Edition,
  OracleAssessmentInput,
  OracleAssessmentQuestionnaires,
  OracleAssessmentResult,
  OracleMigrationDecisionOutput,
  RecommendationOverrides,
  pricingLicenseTypeFor,
} from '../types';
import { OracleAssessmentError, TARGET_SELECTION_ERRORS } from './errors';

import { assessVersionUpgrade } from './version-upgrade';
import {
  decideOracleTarget,
  resolveOracleLicenseModel,
} from './target-selection';
import { downgradeEdition } from './downgrade-decision';
import { migrationDecision } from './migration-decision';
import { sizeRdsInstance } from './sizing-rds';
import {
  resolveReadReplicaCount,
  resolveReadReplicaSizing,
} from '../rds-client';
import { ReadReplicaSizing } from '../types';
import { projectRouteBCost } from './route-b-cost';

/**
 * Extracts the major version number from an Oracle version string.
 * Handles formats like "19.0.0.0.0", "19", "21.0.0.0.0", etc.
 * RDS DescribeDBEngineVersions uses MajorEngineVersion (e.g., "19") to match
 * full engine versions like "19.0.0.0.ru-2021-01.rur-2021-01.r2".
 */
export function parseOracleMajorVersion(version: string): number {
  const major = parseInt(version.split('.')[0], 10);
  if (isNaN(major) || major <= 0) {
    throw new OracleAssessmentError(
      'INVALID_VERSION',
      `Unable to parse Oracle major version from "${version}"`,
      'version-upgrade',
    );
  }
  return major;
}

export async function getOracleAssessment(
  input: OracleAssessmentInput,
  questionaires: OracleAssessmentQuestionnaires,
  overrides?: RecommendationOverrides,
): Promise<OracleAssessmentResult> {
  const eventTrail: string[] = [];
  eventTrail.push(`Starting Oracle assessment...`);

  // Track the phase in flight so an unexpected exception (e.g. a transient AWS
  // SDK failure inside sizing) can be reported against the right phase with the
  // trail accumulated so far, instead of collapsing into an empty-trail
  // UNKNOWN_ERROR.
  let currentPhase: NonNullable<AssessmentResult['error']>['phase'] =
    'version-upgrade';

  try {
    // Parse major version from input string (e.g., "19.0.0.0.0" -> 19, "19" -> 19)
    const majorVersion = parseOracleMajorVersion(input.databaseVersion);
    eventTrail.push(
      `Parsed major version ${majorVersion} from input version "${input.databaseVersion}"`,
    );

    // phase 1: version upgrade assessment.
    // A manual override of the target version short-circuits the upgrade
    // decision (and its incompatibility errors) — the user has chosen a target.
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
          isCOTSApplication: questionaires.isIsvCotsApplication,
          isCompatibleWithMinimumSupportedVersion:
            questionaires.isCompatibleWithMinimumVersion,
          isCOTSApplicationCompatibleWithMinimumSupportedVersion:
            questionaires.isCOTSApplicationCompatibleWithMinimumSupportedVersion,
        },
        eventTrail,
      );
    }

    // phase 2: target assessment.
    // A manual override of the target platform is taken as-is (including 'ec2',
    // which the user may explicitly choose), bypassing the normal decision.
    currentPhase = 'target-selection';
    let targetAssessment;
    if (overrides?.targetPlatform !== undefined) {
      eventTrail.push(
        `Using overridden target platform: ${overrides.targetPlatform}`,
      );
      // The platform decision is bypassed, so `decideOracleTarget`'s own rules
      // (RDS Custom is BYOL-only, License Included is SE2 and <= 16 vCPU) never
      // run. Clamp the license model to something Oracle actually offers rather
      // than pricing against a SKU that does not exist.
      targetAssessment = {
        target: overrides.targetPlatform,
        licenseModel: resolveOracleLicenseModel(
          {
            platform: overrides.targetPlatform,
            requested: overrides.licenseModel,
            preferLicenseIncluded: questionaires.preferLicenseIncluded,
            isEnterpriseEdition: input.databaseEdition === 'Enterprise Edition',
          },
          eventTrail,
        ),
      };
    } else {
      targetAssessment = decideOracleTarget(
        {
          version: versionUpgradeAssessment.target.toString(),
          featureUsage: input.featureUsage,
          needsOsLevelOrSysAccess:
            questionaires.osLevelAccessRequired ||
            questionaires.systemAccessRequired,
          preferLicenseIncluded: questionaires.preferLicenseIncluded,
          racRequired: questionaires.racRequired,
          utilisationMetrics: input.utilisationMetrics,
        },
        eventTrail,
      );
    }

    // A license-model override on its own (no platform override) must still be
    // honoured — the platform branch above only sees it when the reviewer
    // overrode both. Clamped the same way, so an Oracle-invalid value cannot
    // reach pricing.
    if (
      overrides?.licenseModel !== undefined &&
      overrides?.targetPlatform === undefined
    ) {
      eventTrail.push(
        `Using overridden license model: ${overrides.licenseModel}`,
      );
      targetAssessment = {
        ...targetAssessment,
        licenseModel: resolveOracleLicenseModel(
          {
            platform: targetAssessment.target,
            requested: overrides.licenseModel,
            preferLicenseIncluded: questionaires.preferLicenseIncluded,
            isEnterpriseEdition: input.databaseEdition === 'Enterprise Edition',
          },
          eventTrail,
        ),
      };
    }

    if (targetAssessment.target === 'ec2') {
      eventTrail.push(
        'Suggested target is ec2, ending assessment workflow and suggest discussions with AWS specialists...',
      );
      // end the workflow and suggest a consultation with aws sa
      return {
        target: targetAssessment,
        error: {
          code: TARGET_SELECTION_ERRORS.CONTACT_SPECIALIST_EC2,
          message: 'Contact AWS Specialist to discuss Oracle on EC2',
          phase: 'target-selection',
        },
        eventTrail,
      };
    }

    // phase 3: sizing
    currentPhase = 'sizing';
    // Map database edition to RDS engine name
    const engineName =
      input.databaseEdition === 'Enterprise Edition'
        ? 'oracle-ee'
        : 'oracle-se2';

    const sizingAssessment = await sizeRdsInstance(
      {
        engine: engineName,
        version: versionUpgradeAssessment.target,
        region: questionaires.targetAWSRegion,
        utilisationMetrics: input.utilisationMetrics,
        target: targetAssessment.target,
        licenseModel: targetAssessment.licenseModel,
        deploymentOption: questionaires.requireMultiAZ
          ? 'Multi-AZ'
          : 'Single-AZ',
        environment: questionaires.environment,
        optimiseForLicense: questionaires.optimiseForLicense,
      },
      eventTrail,
      overrides,
    );

    // phase 3b: read-replica sizing. Independent of the edition decision — a
    // read-replica requirement affects cost regardless of whether the instance
    // stays on Enterprise. Resolve the count (questionnaire + any override) and,
    // when >= 1, derive the replica class + Single-AZ pricing.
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
        version: versionUpgradeAssessment.target,
        region: questionaires.targetAWSRegion,
        licenseType: pricingLicenseTypeFor(targetAssessment.licenseModel),
        environment: questionaires.environment,
        eventTrail,
      });
    }

    // phase 4: edition downgrade assessment.
    // A manual override of the edition is taken as-is, bypassing the downgrade
    // eligibility checks (and their errors).
    currentPhase = 'edition-downgrade';
    let downgradeAssessment: Edition;
    if (overrides?.edition !== undefined) {
      eventTrail.push(`Using overridden edition: ${overrides.edition}`);
      downgradeAssessment = overrides.edition as Edition;
    } else {
      downgradeAssessment = downgradeEdition(
        {
          isLicenseIncluded: targetAssessment.licenseModel === 'li',
          isEnterpriseEdition: input.databaseEdition === 'Enterprise Edition',
          isReadReplicaRequired: questionaires.isReadReplicaRequired,
          recommendedInstance: sizingAssessment,
          stayOnEnterpriseEdition: questionaires.preferEnterpriseEdition,
          oracleDatabaseFeatures: input.featureUsage,
        },
        eventTrail,
      );
    }

    // phase 5: migration strategy.
    // A manual override of the migration strategy is taken as-is.
    currentPhase = 'migration-decision';
    const dumpSizeGb = input.utilisationMetrics.database?.storage.used;
    let migrationAssessment: OracleMigrationDecisionOutput;
    if (overrides?.migrationStrategy !== undefined) {
      eventTrail.push(
        `Using overridden migration strategy: ${overrides.migrationStrategy}`,
      );
      migrationAssessment =
        overrides.migrationStrategy as OracleMigrationDecisionOutput;
    } else {
      migrationAssessment = migrationDecision(
        {
          databaseEdition:
            input.databaseEdition.toLowerCase() === 'enterprise edition'
              ? 'enterprise-edition'
              : 'standard-edition',
          targetEdition: downgradeAssessment,
          sourcePlatform: input.sourcePlatform,
          sourceVersion: majorVersion,
          targetVersion: versionUpgradeAssessment.target,
          featureUsage: input.featureUsage,
          allTablesHavePk: questionaires.allTableHavePK,
          tableWithoutPk: questionaires.tablesWithoutPK,
          allocatedStorage:
            input.utilisationMetrics.database?.storage.allocated ?? -1,
          storageUsed: input.utilisationMetrics.database?.storage.used ?? -1,
          minimalCutoverDowntimeRequired:
            questionaires.minimalCutoverDowntimeRequired,
          preferGoldenGate: questionaires.preferGoldenGate,
          dumpSizeGb,
          cutoverWindowMinutes: questionaires.cutoverWindowMinutes,
        },
        eventTrail,
      );
    }

    // phase 6: stranded-EBS cost warning (only relevant to the DataPump+DMS
    // strategy; §6.1.4-§6.1.6). The .dmp is staged in the RDS instance's own
    // storage, which RDS cannot shrink after the Import.
    let routeBCostProjection;
    if (migrationAssessment === 'oracle-data-pump-and-aws-dms') {
      if (dumpSizeGb !== undefined) {
        const projection = await projectRouteBCost(
          questionaires.targetAWSRegion,
          dumpSizeGb,
          questionaires.routeBCostThresholdUsd,
          questionaires.routeBRetentionMonths,
        );
        if (projection) {
          routeBCostProjection = {
            strandedGbPerDb: projection.strandedGbPerDb,
            retentionMonths: projection.retentionMonths,
            projectedCostUsd: projection.projectedCostUsd,
            exceedsThreshold: projection.exceedsThreshold,
          };
          eventTrail.push(
            `Route B stranded-EBS projection: $${projection.projectedCostUsd.toFixed(2)} ` +
              `over ${projection.retentionMonths} months` +
              (projection.exceedsThreshold
                ? ' — WARNING: exceeds customer cost threshold.'
                : '.'),
          );
        } else {
          eventTrail.push(
            'Route B cost projection unavailable (no gp3 storage pricing for the target region).',
          );
        }
      }
    }

    console.log({
      versionUpgradeAssessment,
      targetAssessment,
      sizingAssessment,
      downgradeAssessment,
      migrationAssessment,
      routeBCostProjection,
    });

    return {
      versionUpgrade: versionUpgradeAssessment,
      target: targetAssessment,
      sizing: sizingAssessment,
      readReplica,
      edition: downgradeAssessment,
      migration: migrationAssessment,
      routeBCostProjection,
      eventTrail,
    };
  } catch (error) {
    if (error instanceof OracleAssessmentError) {
      // Return partial result with error information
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
