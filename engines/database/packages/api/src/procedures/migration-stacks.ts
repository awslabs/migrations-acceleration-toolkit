/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  migrationStackName,
  migrationSyncStackName,
} from '../execution-runtime/project-scoped-names.js';
import { assertCommandRegion } from '../schema/execution-settings.js';

/** Synth builds every stack, even for a deploy of one. */
export const ADD_REQUIRED_CONTEXT =
  "adding any `-c` values the project's README lists under **Required CDK context**";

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
