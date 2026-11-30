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

import {
  getSqlServerSourceDbSecret,
  getOracleSourceDbSecret,
} from './source-db-secret.js';

const CREDENTIALS = (async () => ({
  accessKeyId: 'a',
  secretAccessKey: 'b',
})) as never;

beforeEach(() => {
  vi.clearAllMocks();
});

describe('getOracleSourceDbSecret', () => {
  it('parses the Source DB secret by the deterministic project-scoped name', async () => {
    mockSend.mockResolvedValue({
      SecretString: JSON.stringify({
        host: 'source.example.com',
        port: 1521,
        connectType: 'SERVICE_NAME',
        connectValue: 'ORCL',
        username: 'mat_export',
        password: 'secret',
      }),
    });

    const secret = await getOracleSourceDbSecret(
      'my-project',
      CREDENTIALS,
      'us-east-1',
    );

    expect(secret).toEqual({
      host: 'source.example.com',
      port: 1521,
      connectType: 'SERVICE_NAME',
      connectValue: 'ORCL',
      username: 'mat_export',
      password: 'secret',
    });
    const command = mockSend.mock.calls[0][0];
    expect(command.input).toEqual({
      SecretId: 'my-project-source-db-credentials',
    });
  });

  it('throws when the secret has no string value', async () => {
    mockSend.mockResolvedValue({});

    await expect(
      getOracleSourceDbSecret('my-project', CREDENTIALS, 'us-east-1'),
    ).rejects.toThrow(/my-project/);
  });

  it('throws when the secret body fails schema validation', async () => {
    mockSend.mockResolvedValue({
      SecretString: JSON.stringify({ username: 'only-username' }),
    });

    await expect(
      getOracleSourceDbSecret('my-project', CREDENTIALS, 'us-east-1'),
    ).rejects.toThrow();
  });

  // I-19: the placeholders are a schema-valid secret, so they used to be handed
  // straight to buildConnectString and surfaced as a connect failure against a
  // host named SOURCE_HOST_PLACEHOLDER, phases away from the actual cause.
  it('refuses a secret still carrying the template placeholders', async () => {
    mockSend.mockResolvedValue({
      SecretString: JSON.stringify({
        host: 'SOURCE_HOST_PLACEHOLDER',
        port: 1521,
        connectType: 'SERVICE_NAME',
        connectValue: 'SOURCE_SERVICE_NAME_PLACEHOLDER',
        username: 'SOURCE_USER_PLACEHOLDER',
        password: 'generated-by-the-stack',
      }),
    });

    const error = await getOracleSourceDbSecret(
      'my-project',
      CREDENTIALS,
      'us-east-1',
    ).catch((e: Error) => e);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('host, connectValue, username');
    // The whole reason this issue was expensive: a redeploy looks like the fix
    // and is not one, so the error has to rule it out.
    expect((error as Error).message).toContain(
      "re-running 'cdk deploy' will NOT fix this",
    );
    // The generated password is never a placeholder, and must not be echoed.
    expect((error as Error).message).not.toContain('generated-by-the-stack');
  });

  it('names only the fields that are still unpopulated', async () => {
    mockSend.mockResolvedValue({
      SecretString: JSON.stringify({
        host: 'source.example.com',
        port: 1521,
        connectType: 'SERVICE_NAME',
        connectValue: 'SOURCE_SERVICE_NAME_PLACEHOLDER',
        username: 'mat_export',
        password: 'secret',
      }),
    });

    const error = await getOracleSourceDbSecret(
      'my-project',
      CREDENTIALS,
      'us-east-1',
    ).catch((e: Error) => e);

    expect((error as Error).message).toContain('for: connectValue.');
  });

  // A populated secret must not be second-guessed — MAT does not know the
  // Source's address, so anything that is not a placeholder is authoritative.
  it('accepts a value that merely mentions a placeholder-like host', async () => {
    mockSend.mockResolvedValue({
      SecretString: JSON.stringify({
        host: 'placeholder-db.example.com',
        port: 1521,
        connectType: 'SID',
        connectValue: 'ORCL',
        username: 'mat_export',
        password: 'secret',
      }),
    });

    const secret = await getOracleSourceDbSecret(
      'my-project',
      CREDENTIALS,
      'us-east-1',
    );
    expect(secret.host).toBe('placeholder-db.example.com');
  });
});

describe('getSqlServerSourceDbSecret', () => {
  const findSecret = (secret: Record<string, unknown>) => {
    mockSend.mockResolvedValue({ SecretString: JSON.stringify(secret) });
    return getSqlServerSourceDbSecret('my-project', CREDENTIALS, 'us-east-1');
  };
  const placeholders = {
    host: 'SOURCE_HOST_PLACEHOLDER',
    port: 1433,
    username: 'SOURCE_USER_PLACEHOLDER',
    password: 'generated-by-the-stack',
    trustServerCertificate: false,
  };

  it('verifies the source certificate unless the secret says otherwise', async () => {
    await expect(
      findSecret({
        host: 'sql.example.com',
        port: 1433,
        username: 'mat_backup',
        password: 'secret',
      }),
    ).resolves.toMatchObject({
      host: 'sql.example.com',
      trustServerCertificate: false,
    });
  });

  it('finds no login while the secret still holds its placeholders', async () => {
    await expect(findSecret(placeholders)).resolves.toBeUndefined();
  });

  it('refuses a half-populated secret, naming what is missing', async () => {
    const message = await findSecret({
      ...placeholders,
      host: 'sql.example.com',
    }).then(
      () => '',
      (error: Error) => error.message,
    );

    expect(message).toContain('my-project-source-db-credentials');
    expect(message).toContain('username');
    expect(message).toContain('trustServerCertificate');
    expect(message).not.toContain('generated-by-the-stack');
  });
});
