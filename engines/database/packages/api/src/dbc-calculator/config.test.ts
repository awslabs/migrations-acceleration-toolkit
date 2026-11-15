/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const sendMock = vi.fn();
vi.mock('@aws-sdk/client-secrets-manager', () => ({
  SecretsManagerClient: class {
    send = sendMock;
    destroy = vi.fn();
  },
  GetSecretValueCommand: class {
    constructor(readonly input: unknown) {}
  },
}));

import {
  __resetDbcCalculatorConfigCache,
  DBC_CALCULATOR_SECRET_ID,
  isAwsDeployment,
  loadDbcCalculatorConfig,
} from './config.js';

const SECRET = {
  endpoint: 'https://dbc.example/api',
  apiKey: 'api-key',
  userId: 'alice',
  user_key: 'k',
};

describe('loadDbcCalculatorConfig', () => {
  beforeEach(() => {
    __resetDbcCalculatorConfigCache();
    sendMock.mockReset();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('is disabled outside AWS deployments without touching Secrets Manager', async () => {
    vi.stubEnv('AWS_DEPLOYMENT', '');
    expect(isAwsDeployment()).toBe(false);
    expect(await loadDbcCalculatorConfig()).toBeNull();
    vi.stubEnv('AWS_DEPLOYMENT', '0');
    expect(await loadDbcCalculatorConfig()).toBeNull();
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('reads and caches the secret on AWS', async () => {
    vi.stubEnv('AWS_DEPLOYMENT', '1');
    sendMock.mockResolvedValue({ SecretString: JSON.stringify(SECRET) });

    expect(await loadDbcCalculatorConfig()).toEqual(SECRET);
    expect(await loadDbcCalculatorConfig()).toEqual(SECRET);
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sendMock.mock.calls[0]![0].input).toEqual({
      SecretId: DBC_CALCULATOR_SECRET_ID,
    });
  });

  it('returns null (and caches the failure) when the secret is missing or malformed', async () => {
    vi.stubEnv('AWS_DEPLOYMENT', '1');
    const notFound = Object.assign(new Error('nope'), {
      name: 'ResourceNotFoundException',
    });
    sendMock.mockRejectedValue(notFound);
    expect(await loadDbcCalculatorConfig()).toBeNull();
    expect(await loadDbcCalculatorConfig()).toBeNull();
    expect(sendMock).toHaveBeenCalledTimes(1);

    __resetDbcCalculatorConfigCache();
    sendMock.mockResolvedValue({
      SecretString: JSON.stringify({ userId: 'x' }),
    });
    expect(await loadDbcCalculatorConfig()).toBeNull();
  });

  it('collapses concurrent loads into one Secrets Manager call', async () => {
    vi.stubEnv('AWS_DEPLOYMENT', '1');
    sendMock.mockResolvedValue({ SecretString: JSON.stringify(SECRET) });
    const [a, b] = await Promise.all([
      loadDbcCalculatorConfig(),
      loadDbcCalculatorConfig(),
    ]);
    expect(a).toEqual(SECRET);
    expect(b).toEqual(SECRET);
    expect(sendMock).toHaveBeenCalledTimes(1);
  });
});
