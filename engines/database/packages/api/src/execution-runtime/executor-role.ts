/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  EXECUTOR_ROLE_PREFIX,
  scopedRoleName,
} from './project-scoped-names.js';

/**
 * The executor role's name for a project, as the generated IaC deploys it.
 * Error messages name it so the customer can look the role up in their own
 * account.
 */
export function executorRoleName(projectName: string): string {
  return scopedRoleName(EXECUTOR_ROLE_PREFIX, projectName);
}

/** Thrown before AssumeRole when the settings have no Target AWS account ID. */
export function missingTargetAccountError(
  migrationId: string,
  projectName: string,
): Error {
  return new Error(
    `Migration ${migrationId} has no targetAwsAccountId configured — required to assume ${executorRoleName(projectName)} in the target account.`,
  );
}
