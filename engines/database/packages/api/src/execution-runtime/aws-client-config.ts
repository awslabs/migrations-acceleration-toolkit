/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { fromNodeProviderChain } from '@aws-sdk/credential-providers';
import type { AwsCredentialIdentityProvider, Provider } from '@smithy/types';

/**
 * SDK settings for every AWS client an execution Async Task creates. A wave's
 * databases run side by side, 5 at a time unless the wave sets otherwise
 * (DEFAULT_MAX_CONCURRENT_ENTITIES), and running Assessment with no limit is
 * what produced spurious "Could not load credentials from any providers"
 * failures once (6329dc1d). These are the settings that
 * fixed it there (assessment-workflows/rds-client.ts): retry a throttled or
 * failed call up to 5 times, backing off adaptively.
 */
export const AWS_CLIENT_MAX_ATTEMPTS = 5;

export function awsClientConfig(
  region: string | Provider<string>,
  credentials?: AwsCredentialIdentityProvider,
) {
  return {
    region,
    ...(credentials ? { credentials } : {}),
    maxAttempts: AWS_CLIENT_MAX_ATTEMPTS,
    retryMode: 'adaptive' as const,
  };
}

let instanceCredentials: AwsCredentialIdentityProvider | undefined;

/**
 * The MAT instance's own credentials, which every database's AssumeRole signs
 * with. One provider for the process, so the databases of a wave share one
 * cached copy rather than each fetching it from the instance metadata service
 * — that fetch is what was refused under load.
 */
export function matInstanceCredentials(): AwsCredentialIdentityProvider {
  instanceCredentials ??= fromNodeProviderChain();
  return instanceCredentials;
}
