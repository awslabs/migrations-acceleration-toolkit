/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  migrationStackName,
  migrationSyncStackName,
} from '../execution-runtime/project-scoped-names.js';
import { assertCommandRegion } from '../schema/execution-settings.js';

/**
 * Synth builds every stack, even for a deploy of one. The README has a
 * Required CDK context section only when the project needs one (a MAT worker
 * or an EC2 target); its Optional section holds the Client VPN values, which
 * a redeploy of the database stack does not need: the VPN endpoint is in the
 * migration stack, which is deleted by then.
 */
export const ADD_REQUIRED_CONTEXT =
  "adding the `-c` values the project's README lists under **Required CDK context**, if it has that section (without it there are none to add). The Client VPN values under **Optional CDK context** are not needed: the VPN endpoint was in the migration stack and was deleted with it";

interface IMigrationStacks {
  withSyncStack: boolean;
}

/** A project's migration stacks, in the order they are deleted. */
export function migrationStackNames(
  projectName: string,
  { withSyncStack }: IMigrationStacks,
): string[] {
  return [
    ...(withSyncStack ? [migrationSyncStackName(projectName)] : []),
    migrationStackName(projectName),
  ];
}

/**
 * Deletes a project's migration stacks, its sync stack first where it has one,
 * stopping at the first that fails. Not `cdk destroy`, which would select the
 * database stack too.
 */
export function migrationStacksDeletionCommands(
  projectName: string,
  region: string,
  stacks: IMigrationStacks,
): string {
  assertCommandRegion(region);
  return migrationStackNames(projectName, stacks)
    .flatMap((stackName) => [
      `aws cloudformation delete-stack --region ${region} --stack-name ${stackName}`,
      `aws cloudformation wait stack-delete-complete --region ${region} --stack-name ${stackName}`,
    ])
    .join(' &&\n');
}
