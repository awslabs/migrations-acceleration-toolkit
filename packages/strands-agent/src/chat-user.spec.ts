/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { User } from ':mat/common';

/**
 * `IS_AWS_DEPLOYMENT` is read from the environment at module load, so the module
 * under test is imported fresh after stubbing `AWS_DEPLOYMENT`.
 */
async function loadChatUser(deployed: boolean) {
  vi.resetModules();
  vi.stubEnv('AWS_DEPLOYMENT', deployed ? '1' : '');
  return import('./chat-user.js');
}

const cognitoUser: User = {
  username: 'reader-wikipedia',
  email: 'reader@example.com',
  userClaims: { sub: '68ca6e91-fae9-4230-9fea-87701ddf5ad2' },
  isAdmin: false,
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('chatUserKey', () => {
  it('files everything under one local user when not deployed', async () => {
    const { chatUserKey, LOCAL_USER_KEY } = await loadChatUser(false);
    expect(chatUserKey(undefined)).toBe(LOCAL_USER_KEY);
    expect(chatUserKey(cognitoUser)).toBe(LOCAL_USER_KEY);
  });

  it('uses the Cognito sub when deployed', async () => {
    const { chatUserKey } = await loadChatUser(true);
    expect(chatUserKey(cognitoUser)).toBe(
      '68ca6e91-fae9-4230-9fea-87701ddf5ad2',
    );
  });

  it('rejects a deployed request without an identity', async () => {
    const { chatUserKey } = await loadChatUser(true);
    expect(() => chatUserKey(undefined)).toThrow('authenticated user');
  });

  it('rejects a sub that is not a safe path segment', async () => {
    const { chatUserKey } = await loadChatUser(true);
    const forged = { ...cognitoUser, userClaims: { sub: '../other' } };
    expect(() => chatUserKey(forged)).toThrow('authenticated user');
  });
});
