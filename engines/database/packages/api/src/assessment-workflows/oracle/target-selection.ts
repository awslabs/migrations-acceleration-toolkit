/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type {
  MaxCapacity,
  OracleUtilisationMetrics,
  TargetAssessmentResult,
} from '../types';
import { OracleAssessmentError, TARGET_SELECTION_ERRORS } from './errors';
import {
  calculateIOPSRequirements,
  calculateMemoryRequirements,
  calculateStorageSize,
  calculateThroughputRequirements,
  calculatevCPURequirements,
} from './sizing-rds';

import { rdsOracleConfig } from './config';

interface TargetAssessmentInput {
  needsOsLevelOrSysAccess: boolean;
  version: string;
  useRACOrExadata: boolean;
  featureUsage: string[];
  preferLicenseIncluded: boolean;
  utilisationMetrics: OracleUtilisationMetrics;
}

function decideTarget(
  input: TargetAssessmentInput,
  eventTrail: string[],
): TargetAssessmentResult {
  eventTrail.push('Starting target assessment...');
  // phase 1: access requirement assessment
  eventTrail.push(
    'Checking if OS level or system access is required for the application...',
  );

  if (input.needsOsLevelOrSysAccess) {
    eventTrail.push(
      'OS level or system access is required, suggesting EC2 with specialist SA consultation...',
    );
    return { target: 'ec2' };
  } else {
    eventTrail.push(
      'No OS level or system access required, proceeding with feature compatibility check...',
    );
    // phase 3: feature compatibility check
    return checkFeatureCompatibility(input, eventTrail);
  }
}

function capacityAssessmentForRds(
  input: TargetAssessmentInput,
  eventTrail: string[],
): TargetAssessmentResult {
  eventTrail.push('Assessing capacity for RDS...');
  if (isWithinRdsCapacity(input, rdsOracleConfig.rdsMaxCapacity)) {
    eventTrail.push('Capacity is within RDS limits, proceeding with RDS...');
    if (input.preferLicenseIncluded) {
      eventTrail.push(
        'License included preferred, checking if vCPU limit is met...',
      );
      if (calculatevCPURequirements(input.utilisationMetrics) <= 16) {
        eventTrail.push(
          'vCPU limit is met, proceeding with RDS License Included...',
        );
        return { target: 'rds-li' };
      } else {
        eventTrail.push(
          'vCPU limit exceeded, suggesting discussion with AWS DB Specialist SA...',
        );
        throw new OracleAssessmentError(
          TARGET_SELECTION_ERRORS.LICENSE_INCLUDED_VCPU_LIMIT,
          'RDS License Included not available for instances with more than 16 vCPUs, contact AWS DB specialist to discuss',
          'target-selection',
        );
      }
    } else {
      eventTrail.push('BYOL preferred, proceeding with RDS BYOL...');
      return { target: 'rds-byol' };
    }
  }
  eventTrail.push('Capacity exceeds RDS limits, suggesting EC2...');
  return { target: 'ec2' };
}

function checkFeatureCompatibility(
  input: TargetAssessmentInput,
  eventTrail: string[],
): TargetAssessmentResult {
  eventTrail.push(
    'Checking if any unsupported features are used by the application...',
  );
  if (
    rdsOracleConfig.rdsUnsupportedFeatures.some((x) =>
      input.featureUsage.includes(x),
    )
  ) {
    eventTrail.push(
      `Unsupported features detected ${rdsOracleConfig.rdsUnsupportedFeatures
        .filter((x) => input.featureUsage.includes(x))
        .join(', ')}`,
    );
    if (input.useRACOrExadata) {
      eventTrail.push(
        'RAC or Exadata is used, suggesting discussion with AWS DB Specialist SA...',
      );
      throw new OracleAssessmentError(
        TARGET_SELECTION_ERRORS.CONTACT_SPECIALIST_RAC,
        'Contact AWS DB Specialist SA to discuss',
        'target-selection',
      );
    } else {
      eventTrail.push(
        'Unsupported features detected, suggesting EC2 with specialist SA consultation...',
      );
      return { target: 'ec2' };
    }
  } else {
    eventTrail.push(
      'All features are supported, proceeding with RDS assessment...',
    );
    return capacityAssessmentForRds(input, eventTrail);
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
  const iopsRequirement = calculateIOPSRequirements(
    undefined,
    input.utilisationMetrics,
  );
  const storageRequirement = calculateStorageSize(input.utilisationMetrics);
  const throughputRequirement = calculateThroughputRequirements(
    undefined,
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

export { decideTarget as decideOracleTarget };
export type { TargetAssessmentInput };
