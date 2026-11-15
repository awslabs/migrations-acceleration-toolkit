/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { SqlServerAssessmentError, VERSION_UPGRADE_ERRORS } from './error';
import {
  SqlServerVersionUpgradeAssessmentInput,
  VersionUpgradeAssessmentResult,
} from '../types';

import { sqlServerConfig } from './config';

function assessVersionUpgrade(
  input: SqlServerVersionUpgradeAssessmentInput,
  eventTrail: string[],
): VersionUpgradeAssessmentResult {
  eventTrail.push(
    `Starting version upgrade assessment for version ${input.currentVersion}`,
  );

  if (input.currentVersion >= sqlServerConfig.minimumSupportedVersion) {
    eventTrail.push(
      `Version ${input.currentVersion} is higher or equal the minimum supported version ${sqlServerConfig.minimumSupportedVersion}, migrating as is...`,
    );

    return { target: input.currentVersion };
  }

  eventTrail.push(
    `Version ${input.currentVersion} is lower than the minimum supported version ${sqlServerConfig.minimumSupportedVersion}, performing application type assessment...`,
  );
  if (input.isCOTSApplication) {
    eventTrail.push(
      'Application is COTS, checking compatibility with minimum supported version...',
    );
    if (input.isCOTSApplicationCompatibleWithMinimumSupportedVersion) {
      eventTrail.push(
        'Application is compatible with minimum supported version, proceeding with upgrade...',
      );
      return {
        target: sqlServerConfig.minimumSupportedVersion,
        isUpgradeRequired:
          input.currentVersion < sqlServerConfig.minimumSupportedVersion,
      };
    }

    throw new SqlServerAssessmentError(
      VERSION_UPGRADE_ERRORS.COTS_CONTACT_VENDOR,
      'COTS application detected and not compatible with minimum supported version, contact vendor for version compatibility',
      'version-upgrade',
    );
  }

  if (input.currentVersion <= 9) // sql server 2005
  {
    eventTrail.push(
      `Application is not COTS, however version is older than SQL Server 2005, suggesting discussion with AWS specialists...`,
    );
    throw new SqlServerAssessmentError(
      VERSION_UPGRADE_ERRORS.VERSION_TOO_LOW,
      'SQL Server version is older than 2005, contact AWS specialist',
      'version-upgrade',
    );
  }

  if (input.isCompatibleWithMinimumSupportedVersion) {
    eventTrail.push(
      'Application is compatible with minimum supported version, proceeding with upgrade...',
    );

    const targetVersion = input.isUpgradeTo2019OrNewerPlanned
      ? 15
      : sqlServerConfig.minimumSupportedVersion;

    return {
      target: targetVersion,
      isUpgradeRequired: input.currentVersion < targetVersion,
    };
  }

  throw new SqlServerAssessmentError(
    VERSION_UPGRADE_ERRORS.MINIMUM_VERSION_INCOMPATIBLE,
    'Application not compatible with minimum supported version, contact AWS specialist',
    'version-upgrade',
  );
}

export { assessVersionUpgrade };
