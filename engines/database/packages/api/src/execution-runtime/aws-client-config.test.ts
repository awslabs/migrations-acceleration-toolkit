/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import type { AwsCredentialIdentityProvider } from '@smithy/types';
import { awsClientConfig } from './aws-client-config.js';

describe('awsClientConfig', () => {
  it('retries adaptively, as Assessment does under the same load', () => {
    const credentials = (async () => ({
      accessKeyId: 'a',
      secretAccessKey: 's',
    })) as AwsCredentialIdentityProvider;

    expect(awsClientConfig('ap-southeast-2', credentials)).toEqual({
      region: 'ap-southeast-2',
      credentials,
      maxAttempts: 5,
      retryMode: 'adaptive',
    });
  });

  it('leaves credentials to the client when none are given', () => {
    expect(awsClientConfig('ap-southeast-2')).not.toHaveProperty('credentials');
  });
});
