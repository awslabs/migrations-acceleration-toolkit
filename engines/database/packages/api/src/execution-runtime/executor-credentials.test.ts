/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { mockFromTemporaryCredentials, mockFromNodeProviderChain } = vi.hoisted(
  () => ({
    mockFromTemporaryCredentials: vi.fn(),
    mockFromNodeProviderChain: vi.fn(() => 'instance-credentials'),
  }),
);

vi.mock('@aws-sdk/credential-providers', () => ({
  fromTemporaryCredentials: mockFromTemporaryCredentials,
  fromNodeProviderChain: mockFromNodeProviderChain,
}));

import {
  EXECUTOR_ROLE_PREFIX,
  scopedRoleName,
} from './project-scoped-names.js';
import { assumeExecutorRole } from './executor-credentials.js';
import { matRegion } from './mat-region.js';

describe('assumeExecutorRole', () => {
  // Tests below read mock.calls to compare two ARNs, so the recorded calls must
  // not leak between them.
  beforeEach(() => {
    mockFromTemporaryCredentials.mockClear();
  });

  it('assumes the project-scoped executor role in the target account with the project ExternalId', () => {
    mockFromTemporaryCredentials.mockReturnValue('provider' as never);

    const provider = assumeExecutorRole('123456789012', 'orclee', 'ext-id-1');

    expect(mockFromTemporaryCredentials).toHaveBeenCalledWith({
      params: {
        RoleArn:
          'arn:aws:iam::123456789012:role/mat-migration-executor-orclee',
        RoleSessionName: 'mat-execution',
        ExternalId: 'ext-id-1',
        DurationSeconds: 3600,
      },
      masterCredentials: 'instance-credentials',
      clientConfig: {
        region: matRegion,
        maxAttempts: 5,
        retryMode: 'adaptive',
      },
    });
    expect(provider).toBe('provider');
  });

  it("signs every database's AssumeRole with one shared copy of the instance credentials", () => {
    assumeExecutorRole('123456789012', 'orclee', 'ext-a');
    assumeExecutorRole('123456789012', 'freepdb1', 'ext-b');

    expect(mockFromNodeProviderChain).toHaveBeenCalledTimes(1);
    const masters = mockFromTemporaryCredentials.mock.calls.map(
      (call) => (call[0] as { masterCredentials: unknown }).masterCredentials,
    );
    expect(masters).toEqual(['instance-credentials', 'instance-credentials']);
  });

  it('passes through a custom duration', () => {
    mockFromTemporaryCredentials.mockReturnValue('provider' as never);

    assumeExecutorRole('123456789012', 'orclee', 'ext-id-1', 900);

    expect(mockFromTemporaryCredentials).toHaveBeenCalledWith(
      expect.objectContaining({
        params: expect.objectContaining({ DurationSeconds: 900 }),
      }),
    );
  });

  it('assumes different roles for different projects in the same account', () => {
    mockFromTemporaryCredentials.mockReturnValue('provider' as never);

    assumeExecutorRole('123456789012', 'orclee', 'ext-a');
    assumeExecutorRole('123456789012', 'freepdb1', 'ext-b');

    const [first, second] = mockFromTemporaryCredentials.mock.calls.map(
      (call) => (call[0] as { params: { RoleArn: string } }).params.RoleArn,
    );
    expect(first).not.toBe(second);
  });

  /**
   * The whole point of routing the name through `scopedRoleName` is that this
   * side and the IaC generator cannot drift. If they ever do, the customer's
   * deployed role and the ARN assumed here differ and every execution Async Task
   * fails with an AccessDenied that names no cause — so assert the ARN is built
   * from the shared function rather than from a literal copied into this file.
   */
  it('derives the role name from the same helper the IaC generator uses', () => {
    mockFromTemporaryCredentials.mockReturnValue('provider' as never);
    // Long enough to force the truncation + hash branch, where an
    // independently reimplemented name would definitely diverge.
    const projectName =
      'orclcdb-extremely-long-source-database-identifier-here';

    assumeExecutorRole('123456789012', projectName, 'ext-id-1');

    expect(mockFromTemporaryCredentials).toHaveBeenCalledWith(
      expect.objectContaining({
        params: expect.objectContaining({
          RoleArn: `arn:aws:iam::123456789012:role/${scopedRoleName(
            EXECUTOR_ROLE_PREFIX,
            projectName,
          )}`,
        }),
      }),
    );
  });

  it('refuses to build an ARN when projectName is empty', () => {
    expect(() =>
      assumeExecutorRole('123456789012', '', 'ext-id-1'),
    ).toThrow(/empty projectName/);
  });
});
