/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const mockSend = vi.fn();

vi.mock('@aws-sdk/client-secrets-manager', () => ({
  SecretsManagerClient: vi.fn().mockImplementation(function () {
    return { send: mockSend };
  }),
  GetSecretValueCommand: vi.fn().mockImplementation(function (input) {
    return { __type: 'GetSecretValue', input };
  }),
}));

import { getTargetDbSecret } from './target-db-secret.js';

const CREDENTIALS = (async () => ({
  accessKeyId: 'a',
  secretAccessKey: 'b',
})) as never;

beforeEach(() => {
  vi.clearAllMocks();
});

describe('getTargetDbSecret', () => {
  it('parses the Target DB secret by the deterministic project-scoped name', async () => {
    mockSend.mockResolvedValue({
      SecretString: JSON.stringify({ username: 'admin', password: 'secret' }),
    });

    const secret = await getTargetDbSecret(
      'my-project',
      CREDENTIALS,
      'us-east-1',
    );

    expect(secret).toEqual({ username: 'admin', password: 'secret' });
    const command = mockSend.mock.calls[0][0];
    expect(command.input).toEqual({
      SecretId: 'my-project-target-db-credentials',
    });
  });

  it('throws when the secret has no string value', async () => {
    mockSend.mockResolvedValue({});

    await expect(
      getTargetDbSecret('my-project', CREDENTIALS, 'us-east-1'),
    ).rejects.toThrow(/my-project/);
  });
});
