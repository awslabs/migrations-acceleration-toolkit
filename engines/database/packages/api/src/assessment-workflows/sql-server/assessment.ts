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
  TargetAssessmentResult,
  isRdsCustomPlatform,
  pricingLicenseTypeFor,
  sqlServerMajorEngineVersion,
} from '../types';
import {
  SIZING_ERRORS,
  SqlServerAssessmentError,
  TARGET_SELECTION_ERRORS,
  VERSION_PARSE_ERRORS,
} from './error';

import { assessVersionUpgrade } from './version-upgrade';
import {
  assessByomEligibility,
  decideTarget,
  reconcileSqlServerEditionLicense,
  resolveSqlServerLicenseModel,
} from './target-selection';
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
    let targetAssessment: TargetAssessmentResult;
    if (overrides?.targetPlatform !== undefined) {
      eventTrail.push(
        `Using overridden target platform: ${overrides.targetPlatform}`,
      );
      // RDS Custom decides BYOM from Software Assurance alone, and that
      // decision has to be made here too: step 3b only assesses regular RDS, so
      // a plain `rds-custom` override would otherwise be pinned to License
      // Included and sized/priced against the AWS-provided media SKUs even for
      // a customer with Software Assurance. (A legacy `rds-byom` override is
      // unaffected — `normalizeTargetPlatform` supplies `byom` for it.)
      // Regular RDS keeps License Included as the provisional value and is
      // refined below by the BYOM gates.
      const overriddenLicenseModel =
        overrides.targetPlatform === 'rds-custom' &&
        questionaires.softwareAssuranceAvailable
          ? ('byom' as const)
          : ('li' as const);
      if (overrides.targetPlatform === 'rds-custom') {
        eventTrail.push(
          questionaires.softwareAssuranceAvailable
            ? 'Software Assurance available, using RDS Custom for SQL Server BYOM for the overridden platform...'
            : 'Software Assurance not available, using RDS Custom for SQL Server License Included for the overridden platform...',
        );
      }
      targetAssessment = {
        target: overrides.targetPlatform,
        licenseModel: overriddenLicenseModel,
      };
    } else {
      targetAssessment = decideTarget(
        {
          version: versionUpgradeAssessment.target,
          featureUsage: input.featureUsage,
          needsOsLevelOrSysAccess:
            questionaires.osLevelAccessRequired ||
            questionaires.systemAccessRequired,
          biFeaturesInUse: input.biFeatures,
          requiresSSAS: questionaires.requiresSSAS ?? false,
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

    // step 3b: license model.
    // Decided here rather than inside target selection because the BYOM gates
    // key off the RECOMMENDED edition and major version, which are only known
    // once the version-upgrade and edition-downgrade steps have run. RDS Custom
    // is excluded because it has no edition/version/region constraints — its
    // license model comes from Software Assurance alone, resolved either by
    // `decideTarget` or, for an overridden platform, in step 2 above.
    currentPhase = 'target-selection';
    if (overrides?.licenseModel !== undefined) {
      eventTrail.push(
        `Using overridden license model: ${overrides.licenseModel}`,
      );
      // `RdsLicenseModel` is engine-agnostic, so an override can name BYOL —
      // which SQL Server does not offer. Narrow it here, or the recommendation
      // would report BYOL while pricing had already charged it as BYOM.
      targetAssessment.licenseModel = resolveSqlServerLicenseModel(
        overrides.licenseModel,
        eventTrail,
      );
    } else if (targetAssessment.target === 'rds') {
      targetAssessment.licenseModel = await assessByomEligibility(
        {
          recommendedEdition: downgradeAssessment as SqlServerEdition,
          recommendedMajorVersion: versionUpgradeAssessment.target,
          region: questionaires.targetAWSRegion,
          requiresSSRS: questionaires.requiresSSRS ?? false,
          requiresSSAS: questionaires.requiresSSAS ?? false,
          softwareAssuranceAvailable: questionaires.softwareAssuranceAvailable,
          environment: questionaires.environment,
        },
        eventTrail,
      );
    }

    // Both paths above can settle on License Included, and Developer Edition is
    // published as own-media only — so either can leave a Developer + License
    // Included pair AWS does not offer. Reconciled here, after both, rather
    // than inside the BYOM gates: the override path never reaches those gates.
    // Runs before sizing, so the engine name and pricing SKU below match the
    // edition that gets reported.
    downgradeAssessment = reconcileSqlServerEditionLicense(
      downgradeAssessment as SqlServerEdition,
      sourceEdition,
      targetAssessment.licenseModel,
      targetAssessment.target,
      eventTrail,
    );

    // Edition used to constrain and price the instance during sizing: the
    // recommended (post-downgrade, post-reconcile) edition, so an Enterprise
    // source downgraded to Standard is sized/priced as Standard and a non-prod
    // Developer switch feeds the Developer sizing/pricing constraints.
    const sizingEdition = downgradeAssessment as SqlServerEdition;

    // step 4: sizing.
    // RDS Custom uses a `custom-sqlserver-*` engine so it is priced from the
    // dedicated RDS Custom SKUs, whose License Included (AWS-provided media) vs
    // BYOM (Customer-provided media) split is selected by the license model.
    // Regular RDS prices from the standard SKUs, where the same license model
    // selects the "License included" or "Bring your own media" rows.
    //
    // The engine's edition suffix comes from the recommended (post-downgrade)
    // edition — not the source edition — so the pricing SKU matches what the
    // recommendation actually proposes (e.g. Standard, not Enterprise).
    currentPhase = 'sizing';
    const isCustom = isRdsCustomPlatform(targetAssessment.target);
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

    const runSizing = (licenseModel: TargetAssessmentResult['licenseModel']) =>
      sizeRdsInstance(
        {
          engine: engineName,
          version: sqlServerMajorEngineVersion(versionUpgradeAssessment.target),
          region: questionaires.targetAWSRegion,
          utilisationMetrics: input.utilisationMetrics,
          target: targetAssessment.target,
          licenseModel,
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

    let sizingAssessment;
    try {
      sizingAssessment = await runSizing(targetAssessment.licenseModel);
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

      // BYOM instance-family gate (decision-tree step 4). BYOM is published only
      // on the newer unbundled families, so a workload whose requirements can
      // only be met by another family has no BYOM-priced candidate and sizing
      // ends with NO_INSTANCE_FOUND. That is a license-model constraint rather
      // than a dead end: re-size the same workload as License Included, which is
      // orderable on every family, so the record still gets a recommendation.
      // Skipped when the reviewer pinned the license model by hand — then the
      // constraint is the answer they asked for and must surface as an error.
      // A pinned instance type is skipped for the same reason, and to match the
      // vCPU-shortfall fallback further down, which already declines to move
      // the licence model when the class was chosen by hand: here it means the
      // pinned class is not BYOM-eligible, and quietly re-pricing it as License
      // Included hides exactly that.
      // Developer Edition is excluded: AWS publishes it only as "Bring your own
      // media", so there is no License Included variant to fall back to and the
      // fallback would mask a genuine "no Developer class available" result.
      const canFallBackToLicenseIncluded =
        !isCustom &&
        targetAssessment.licenseModel === 'byom' &&
        sizingEdition !== 'developer-edition' &&
        overrides?.licenseModel === undefined &&
        overrides?.instanceType === undefined &&
        sizingError instanceof SqlServerAssessmentError &&
        sizingError.code === SIZING_ERRORS.NO_INSTANCE_FOUND;
      if (canFallBackToLicenseIncluded) {
        eventTrail.push(
          `No BYOM-eligible instance family in ${questionaires.targetAWSRegion} satisfies the sizing requirements; falling back to RDS License Included and re-sizing...`,
        );
        targetAssessment.licenseModel = 'li';
        sizingAssessment = await runSizing('li');
      } else {
        throw sizingError;
      }
    }

    // The family gate above only catches the case where BYOM sizing found
    // *nothing*. Sizing has its own memory-priority fallback: when no class
    // satisfies both the vCPU and the memory requirement it relaxes the vCPU
    // floor and returns the closest match. Restricted to the BYOM families that
    // can leave an under-provisioned recommendation standing while a License
    // Included family — orderable on every generation — would have met both.
    // So compare the result against the requirement and prefer License Included
    // when it genuinely does better.
    if (
      !isCustom &&
      targetAssessment.licenseModel === 'byom' &&
      sizingEdition !== 'developer-edition' &&
      overrides?.licenseModel === undefined &&
      overrides?.instanceType === undefined
    ) {
      const requiredVCPU = calculatevCPURequirements(input.utilisationMetrics);
      if (sizingAssessment.vCPU < requiredVCPU) {
        eventTrail.push(
          `BYOM-eligible families could only satisfy the memory requirement: ${sizingAssessment.instanceType} has ${sizingAssessment.vCPU} vCPU against a requirement of ${requiredVCPU.toFixed(1)}. Checking whether RDS License Included can satisfy both...`,
        );
        try {
          const licenseIncluded = await runSizing('li');
          if (licenseIncluded.vCPU >= requiredVCPU) {
            eventTrail.push(
              `RDS License Included satisfies both requirements with ${licenseIncluded.instanceType} (${licenseIncluded.vCPU} vCPU); falling back to License Included rather than recommending an under-provisioned BYOM instance.`,
            );
            targetAssessment.licenseModel = 'li';
            sizingAssessment = licenseIncluded;
          } else {
            eventTrail.push(
              'RDS License Included cannot satisfy the vCPU requirement either; keeping the BYOM recommendation.',
            );
          }
        } catch (liSizingError) {
          // Only "no orderable class" justifies keeping the under-provisioned
          // BYOM result. A pricing/API outage or a bug must not be reported as
          // "found no candidate either" — that reads as a priced answer while
          // silently recommending too few vCPU, and nothing downstream reads
          // the trail. Classified on the error code rather than the class,
          // since SqlServerAssessmentError covers every failure sizing raises.
          if (
            !(liSizingError instanceof SqlServerAssessmentError) ||
            liSizingError.code !== SIZING_ERRORS.NO_INSTANCE_FOUND
          ) {
            throw liSizingError;
          }
          eventTrail.push(
            'RDS License Included sizing found no candidate either; keeping the BYOM recommendation.',
          );
        }
      }
    }

    if (!isCustom && targetAssessment.licenseModel === 'byom') {
      const family = sizingAssessment.instanceType.split('.')[1];
      eventTrail.push(
        `Recommended instance ${sizingAssessment.instanceType} is on BYOM-eligible family ${family}; keeping the RDS BYOM recommendation.`,
      );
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
        version: sqlServerMajorEngineVersion(versionUpgradeAssessment.target),
        region: questionaires.targetAWSRegion,
        licenseType: pricingLicenseTypeFor(targetAssessment.licenseModel),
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
