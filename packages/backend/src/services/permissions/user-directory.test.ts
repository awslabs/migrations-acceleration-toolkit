/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listDirectoryUsers } from './user-directory.js';
import {
  ALICE,
  BOB,
  type TestPermissionStore,
  createTestStore,
} from './test-support.js';

let harness: TestPermissionStore;

beforeEach(() => {
  harness = createTestStore();
});

afterEach(() => {
  harness.close();
  vi.restoreAllMocks();
});

const pool =
  (...users: { userId: string; email?: string }[]) =>
  async () =>
    users;

describe('listDirectoryUsers (decision O2)', () => {
  it('unions the Cognito pool with the users seen before', async () => {
    harness.store.upsertUser({
      userId: ALICE,
      email: 'alice@example.com',
      lastSeenAt: '2026-01-01T00:00:00.000Z',
    });

    const result = await listDirectoryUsers({
      store: harness.store,
      listPoolUsers: pool(
        { userId: ALICE, email: 'alice@example.com' },
        { userId: BOB, email: 'bob@example.com' },
      ),
    });

    expect(result.complete).toBe(true);
    expect(result.users).toStrictEqual([
      {
        userId: ALICE,
        email: 'alice@example.com',
        seen: true,
        lastSeenAt: '2026-01-01T00:00:00.000Z',
      },
      // The point of O2: someone who has never signed in can still be granted a
      // role, so they appear with `seen: false`.
      { userId: BOB, email: 'bob@example.com', seen: false, lastSeenAt: null },
    ]);
  });

  it('keeps the email MAT already knows when Cognito reports none', async () => {
    harness.store.upsertUser({ userId: ALICE, email: 'alice@example.com' });

    const result = await listDirectoryUsers({
      store: harness.store,
      listPoolUsers: pool({ userId: ALICE }),
    });

    expect(result.users[0].email).toBe('alice@example.com');
  });

  it('degrades to the cache when Cognito cannot be read, and says so', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    harness.store.upsertUser({ userId: ALICE });

    const result = await listDirectoryUsers({
      store: harness.store,
      listPoolUsers: async () => {
        throw new Error('AccessDenied: cognito-idp:ListUsers');
      },
    });

    // A missing IAM permission must not break role management outright.
    expect(result.users.map((user) => user.userId)).toStrictEqual([ALICE]);
    expect(result.complete).toBe(false);
    expect(warn).toHaveBeenCalled();
  });

  it('is complete with no pool to read — local mode has only the cache', async () => {
    harness.store.upsertUser({ userId: ALICE });

    const result = await listDirectoryUsers({
      store: harness.store,
      listPoolUsers: async () => null,
    });

    expect(result.users.map((user) => user.userId)).toStrictEqual([ALICE]);
    expect(result.complete).toBe(true);
  });

  it('sorts by user id, so the picker is stable', async () => {
    const result = await listDirectoryUsers({
      store: harness.store,
      listPoolUsers: pool(
        { userId: 'zoe@example.com' },
        { userId: 'adam@example.com' },
        { userId: 'mary@example.com' },
      ),
    });

    expect(result.users.map((user) => user.userId)).toStrictEqual([
      'adam@example.com',
      'mary@example.com',
      'zoe@example.com',
    ]);
  });

  it('reports nobody rather than failing when there is nothing to report', async () => {
    const result = await listDirectoryUsers({
      store: harness.store,
      listPoolUsers: pool(),
    });

    expect(result.users).toStrictEqual([]);
    expect(result.complete).toBe(true);
  });
});
