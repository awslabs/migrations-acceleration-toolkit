/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const send = vi.fn();

vi.mock('@aws-sdk/client-ecr', () => ({
  ECRClient: class {
    send = send;
  },
  GetAuthorizationTokenCommand: class {},
}));

const { clearEcrAuthCache, getEcrAuthConfig } = await import('./ecr-auth.js');

const ECR_IMAGE =
  '123456789012.dkr.ecr.ap-southeast-2.amazonaws.com/database-engine:0.12.5';

function tokenResponse(
  password: string,
  expiresAt = new Date(Date.now() + 12 * 3600_000),
) {
  return {
    authorizationData: [
      {
        authorizationToken: Buffer.from(`AWS:${password}`).toString('base64'),
        expiresAt,
      },
    ],
  };
}

afterEach(() => {
  clearEcrAuthCache();
  send.mockReset();
});

describe('getEcrAuthConfig', () => {
  it('returns credentials for an ECR image', async () => {
    send.mockResolvedValue(tokenResponse('secret'));

    expect(await getEcrAuthConfig(ECR_IMAGE)).toEqual({
      username: 'AWS',
      password: 'secret',
      serveraddress:
        'https://123456789012.dkr.ecr.ap-southeast-2.amazonaws.com',
    });
  });

  // Passwords are base64 and can contain ':', so only the first one separates
  // the username.
  it('keeps colons in the password', async () => {
    send.mockResolvedValue(tokenResponse('pa:ss:word'));
    const auth = await getEcrAuthConfig(ECR_IMAGE);
    expect(auth?.password).toBe('pa:ss:word');
  });

  it.each([
    ['a local engine image', 'mat-engines-core:latest'],
    ['a Docker Hub image', 'library/postgres:16'],
    ['another registry', 'ghcr.io/owner/image:tag'],
  ])('returns undefined for %s', async (_label, image) => {
    expect(await getEcrAuthConfig(image)).toBeUndefined();
    expect(send).not.toHaveBeenCalled();
  });

  it('caches the token across pulls of the same registry', async () => {
    send.mockResolvedValue(tokenResponse('secret'));
    await getEcrAuthConfig(ECR_IMAGE);
    await getEcrAuthConfig(ECR_IMAGE);
    expect(send).toHaveBeenCalledTimes(1);
  });

  // The 12-hour token expiry is what made pulls fail on long-lived instances.
  it('refreshes a token that is about to expire', async () => {
    send.mockResolvedValueOnce(
      tokenResponse('old', new Date(Date.now() + 60_000)),
    );
    send.mockResolvedValueOnce(tokenResponse('new'));

    expect((await getEcrAuthConfig(ECR_IMAGE))?.password).toBe('old');
    expect((await getEcrAuthConfig(ECR_IMAGE))?.password).toBe('new');
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('throws when ECR returns no token', async () => {
    send.mockResolvedValue({ authorizationData: [] });
    await expect(getEcrAuthConfig(ECR_IMAGE)).rejects.toThrow(
      /Failed to obtain an ECR token/,
    );
  });

  it('throws when the token is malformed', async () => {
    send.mockResolvedValue({
      authorizationData: [
        { authorizationToken: Buffer.from('no-separator').toString('base64') },
      ],
    });
    await expect(getEcrAuthConfig(ECR_IMAGE)).rejects.toThrow(/Malformed/);
  });
});
