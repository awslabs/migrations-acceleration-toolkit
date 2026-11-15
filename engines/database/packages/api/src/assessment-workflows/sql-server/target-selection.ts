/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  MaxCapacity,
  SqlServerUtilisationMetrics,
  TargetAssessmentResult,
} from '../types';
import { SqlServerAssessmentError, TARGET_SELECTION_ERRORS } from './error';
import {
  calculateIOPSRequirements,
  calculateMemoryRequirements,
  calculateStorageSize,
  calculateThrougputRequirements,
  calculatevCPURequirements,
} from './sizing-rds';

import { sqlServerConfig } from './config';

interface TargetAssessmentInput {
  needsOsLevelOrSysAccess: boolean;
  version: number;
  featureUsage: string[];
  utilisationMetrics: SqlServerUtilisationMetrics;
  softwareAssuranceAvailable: boolean;
  biFeaturesInUse: string[];
}

function decideTarget(
  input: TargetAssessmentInput,
  eventTrail: string[],
): TargetAssessmentResult {
  eventTrail.push('Starting target assessment...');

  // step 1: os level access assessment
  eventTrail.push('Checking if OS or system level access is required...');
  if (input.needsOsLevelOrSysAccess) {
    eventTrail.push(
      'OS or system level access required, proceeding with version and upgrade path asessment...',
    );

    // step 2: version and upgrade path assessment
    const versionUpgradeAssessment = assessVersionAndUpgradePath(
      input,
      eventTrail,
    );

    if (versionUpgradeAssessment) {
      return versionUpgradeAssessment;
    } else {
      return capacityAssessmentForRdsCustom(input, eventTrail);
    }
  }

  // step 3: feature compatibility check
  const isUsingUnsupportedFeature = checkFeatureCompatibility(
    input,
    eventTrail,
  );

  if (isUsingUnsupportedFeature) {
    eventTrail.push(
      'Unsupported features detected, suggesting RDS custom, proceeding with RDS custom capacity check...',
    );
    return capacityAssessmentForRdsCustom(input, eventTrail);
  }

  // step 4: capacity assessment
  eventTrail.push(
    'All features are supported, suggesting RDS, proceeding with RDS capacity check...',
  );
  return capacityAssessmentForRds(input, eventTrail);
}

function assessVersionAndUpgradePath(
  input: TargetAssessmentInput,
  eventTrail: string[],
): TargetAssessmentResult | undefined {
  eventTrail.push('Assessing version and upgrade path...');
  if (input.version >= 15) {
    eventTrail.push(
      `Source version is ${input.version} which is newer or equal to SQL Server 2019 (15), checking RDS custom capacity...  `,
    );
    return undefined;
  }

  eventTrail.push(
    `Source version is ${input.version} which is older than SQL Server 2019 (15) detected, suggesting EC2...`,
  );
  return { target: 'ec2' };
}

function checkFeatureCompatibility(
  input: TargetAssessmentInput,
  eventTrail: string[],
): boolean {
  eventTrail.push(
    'Checking if any unsupported features are unsed by the application...',
  );
  if (
    sqlServerConfig.rdsUnsupportedFeatures.some((x) =>
      input.featureUsage.includes(x),
    )
  ) {
    eventTrail.push(
      `Unsupported features detected, ${sqlServerConfig.rdsUnsupportedFeatures
        .filter((x) => input.featureUsage.includes(x))
        .join(', ')}`,
    );
    return true;
  }

  return false;
}

function capacityAssessmentForRds(
  input: TargetAssessmentInput,
  eventTrail: string[],
): TargetAssessmentResult {
  eventTrail.push('Assessing capacity for RDS...');
  if (isWithinRdsCapacity(input, sqlServerConfig.rdsMaxCapacity)) {
    eventTrail.push(
      'Capacity is within RDS limits, proceeding BI unsupported features check...',
    );
    if (
      sqlServerConfig.unsupportedBIFeatures.some((x) =>
        input.biFeaturesInUse.includes(x),
      )
    ) {
      eventTrail.push(
        `BI unsupported features detected, ${sqlServerConfig.unsupportedBIFeatures
          .filter((x) => input.biFeaturesInUse.includes(x))
          .join(', ')} suggesting discussion with AWS DB Specialist SA...`,
      );
      throw new SqlServerAssessmentError(
        TARGET_SELECTION_ERRORS.UNSUPPORTED_BI_FEATURES,
        'Unsupported BI features in use, contact AWS DB Specialist SA',
        'target-selection',
      );
    } else {
      eventTrail.push('All checks passed, proceeding with RDS...');
      return { target: 'rds-li' };
    }
  } else {
    eventTrail.push(
      'Capacity exceeds RDS limits, suggesting discussion with AWS DB Specialist SA...',
    );
    throw new SqlServerAssessmentError(
      TARGET_SELECTION_ERRORS.CAPACITY_EXCEEDS_RDS,
      'Capacity exceeds RDS limits, contact AWS DB Specialist SA',
      'target-selection',
    );
  }
}

function capacityAssessmentForRdsCustom(
  input: TargetAssessmentInput,
  eventTrail: string[],
): TargetAssessmentResult {
  eventTrail.push('Assessing capacity for RDS Custom...');
  if (isWithinRdsCapacity(input, sqlServerConfig.rdsCustomMaxCapacity)) {
    eventTrail.push(
      'Capacity is within RDS Custom limits, proceeding with RDS Custom...',
    );
    if (input.softwareAssuranceAvailable) {
      eventTrail.push(
        'Software Assurance available, proceeding with RDS Custom for SQL Server BYOM...',
      );
      return { target: 'rds-byom' };
    } else {
      eventTrail.push(
        'Software Assurance not available, proceeding with RDS Custom for SQL Server License Included...',
      );
      return { target: 'rds-custom' };
    }
  } else {
    eventTrail.push(
      'Capacity exceeds RDS Custom limits, suggesting discussion with AWS DB Specialist SA...',
    );
    throw new SqlServerAssessmentError(
      TARGET_SELECTION_ERRORS.CAPACITY_EXCEEDS_RDS_CUSTOM,
      'Capacity exceeds RDS Custom limits, contact AWS DB Specialist SA',
      'target-selection',
    );
  }
}

function isWithinRdsCapacity(
  input: TargetAssessmentInput,
  maxCapacity: MaxCapacity,
): boolean {
  const vCPURequirement = calculatevCPURequirements(input.utilisationMetrics);
  const memoryRequirement = calculateMemoryRequirements(
    input.utilisationMetrics,
  );
  const iopsRequirement = calculateIOPSRequirements(input.utilisationMetrics);
  const storageRequirement = calculateStorageSize(input.utilisationMetrics);
  const throughputRequirement = calculateThrougputRequirements(
    input.utilisationMetrics,
  );

  return (
    vCPURequirement <= maxCapacity.vCPU &&
    memoryRequirement <= maxCapacity.memory &&
    iopsRequirement <= maxCapacity.iops &&
    storageRequirement <= maxCapacity.storage &&
    throughputRequirement <= maxCapacity.throughput
  );
}

export { decideTarget };
