/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { OracleAssessmentError, VERSION_UPGRADE_ERRORS } from './errors';
import type {
  VersionUpgradeAssessmentInput,
  VersionUpgradeAssessmentResult,
} from '../types';

import { rdsOracleConfig } from './config';

function assessVersionUpgrade(
  input: VersionUpgradeAssessmentInput,
  eventTrail?: string[],
): VersionUpgradeAssessmentResult {
  eventTrail?.push(
    `Starting version upgrade assessment for version ${input.currentVersion}`,
  );
  if (input.currentVersion >= rdsOracleConfig.minimumSupportedVersion) {
    eventTrail?.push(
      `Version ${input.currentVersion} is higher or equal the minimum supported version ${rdsOracleConfig.minimumSupportedVersion}, migrating as is...`,
    );
    // migrate as is
    return {
      target: input.currentVersion,
    };
  }

  eventTrail?.push(
    `Version ${input.currentVersion} is lower than minimum supported version ${rdsOracleConfig.minimumSupportedVersion}, performing application type assessment...`,
  );
  if (input.isCOTSApplication) {
    eventTrail?.push(
      'Application is COTS, checking compatibility with minimum supported version...',
    );
    if (input.isCOTSApplicationCompatibleWithMinimumSupportedVersion) {
      eventTrail?.push(
        'Application is compatible with minimum supported version, proceeding with upgrade...',
      );
      return {
        isUpgradeRequired:
          input.currentVersion < rdsOracleConfig.minimumSupportedVersion,
        target: rdsOracleConfig.minimumSupportedVersion,
      };
    } else {
      eventTrail?.push(
        'Application is not compatible with minimum supported version, suggesting discussion with AWS specialists...',
      );
      throw new OracleAssessmentError(
        VERSION_UPGRADE_ERRORS.COTS_VERSION_INCOMPATIBLE,
        'Current version is not compatible with COTS application, contact AWS specialist for assistance.',
        'version-upgrade',
      );
    }
  } else {
    eventTrail?.push(
      'Application is not COTS, checking compatibility with minimum supported version...',
    );
    if (input.isCompatibleWithMinimumSupportedVersion) {
      eventTrail?.push(
        'Application is compatible with minimum supported version, proceeding with upgrade...',
      );
      return {
        target: rdsOracleConfig.minimumSupportedVersion,
        isUpgradeRequired:
          input.currentVersion < rdsOracleConfig.minimumSupportedVersion,
      };
    } else {
      eventTrail?.push(
        'Application is not compatible with minimum supported version, suggesting discussion with AWS specialists...',
      );
      throw new OracleAssessmentError(
        VERSION_UPGRADE_ERRORS.MINIMUM_VERSION_INCOMPATIBLE,
        'Current version is not compatible with minimum supported version, please contact AWS specialist for POC.',
        'version-upgrade',
      );
    }
  }
}

export { assessVersionUpgrade };
export type { VersionUpgradeAssessmentInput };
