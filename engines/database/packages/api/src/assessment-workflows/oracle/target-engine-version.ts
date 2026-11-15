/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Checks the engine version resolved at IaC-generation time for the
 * recommended major version. Returns a human-readable warning when the target
 * region offers none, or `undefined` when it does.
 */
export function checkTargetEngineVersionOffered(
  targetMajorVersion: number,
  resolvedEngineVersion: string | undefined,
): string | undefined {
  if (!resolvedEngineVersion) {
    return `No RDS Oracle engine version is offered for major version ${targetMajorVersion} in the target region.`;
  }
  return undefined;
}
