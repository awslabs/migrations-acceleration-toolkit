/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { fromTemporaryCredentials } from '@aws-sdk/credential-providers';
import type { AwsCredentialIdentityProvider } from '@smithy/types';
import { executorRoleName } from './executor-role.js';
import {
  awsClientConfig,
  matInstanceCredentials,
} from './aws-client-config.js';
import { matRegion } from './mat-region.js';

/**
 * Credentials for the migration executor role the customer deploys in their
 * account. Its ARN is built from the target account ID and the project name
 * with the same function the IaC generator names the role with, so the two
 * cannot drift apart. The ExternalId is the one stored when the IaC was
 * generated, so no other MAT can assume the role. The provider assumes the
 * role again before the credentials expire, signing with the instance's
 * credentials through one shared provider (aws-client-config.ts).
 */
export function assumeExecutorRole(
  targetAwsAccountId: string,
  projectName: string,
  externalId: string,
  durationSeconds = 3600,
): AwsCredentialIdentityProvider {
  const roleName = executorRoleName(projectName);
  return fromTemporaryCredentials({
    params: {
      RoleArn: `arn:aws:iam::${targetAwsAccountId}:role/${roleName}`,
      RoleSessionName: 'mat-execution',
      ExternalId: externalId,
      DurationSeconds: durationSeconds,
    },
    masterCredentials: matInstanceCredentials(),
    clientConfig: awsClientConfig(matRegion),
  });
}
