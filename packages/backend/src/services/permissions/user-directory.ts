/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  CognitoIdentityProviderClient,
  ListUsersCommand,
  type UserType,
} from '@aws-sdk/client-cognito-identity-provider';
import { IS_AWS_DEPLOYMENT } from ':mat/common';
import type { DirectoryUser } from '../../schema/permission-api.js';
import {
  type PermissionStore,
  getPermissionStore,
} from './permission-store.js';

/**
 * The directory of users a role can be granted to (decision O2).
 *
 * Two sources, unioned: the Cognito user pool — so someone who has never signed in
 * can still be given a role — and the `users` table, which records everyone who
 * has (and is the only source in local mode, where there is no pool).
 *
 * A Cognito failure is **not** an error: the call degrades to the cached table and
 * reports `complete: false`, so the UI can say the list may be partial rather than
 * failing role management outright. Missing IAM permission is the likely cause and
 * it should not be fatal.
 */

/** How long a Cognito listing is reused; role editors are opened in bursts. */
const CACHE_TTL_MS = 60_000;

/** Cognito caps a page at 60; MAT deployments are small, so two pages is plenty. */
const PAGE_SIZE = 60;
const MAX_PAGES = 20;

export interface UserDirectoryResult {
  readonly users: DirectoryUser[];
  /** False when Cognito could not be read and only cached users are included. */
  readonly complete: boolean;
}

export interface UserDirectoryDeps {
  readonly store: PermissionStore;
  /** Lists the Cognito pool, or returns null when there is no pool to read. */
  readonly listPoolUsers: () => Promise<
    { userId: string; email?: string }[] | null
  >;
}

let cached: { at: number; result: UserDirectoryResult } | undefined;

export async function listDirectoryUsers(
  overrides?: Partial<UserDirectoryDeps>,
  now: number = Date.now(),
): Promise<UserDirectoryResult> {
  if (!overrides && cached && now - cached.at < CACHE_TTL_MS) {
    return cached.result;
  }

  const store = overrides?.store ?? getPermissionStore();
  const listPoolUsers = overrides?.listPoolUsers ?? listCognitoUsers;

  const seen = new Map(
    store.listUsers().map((row) => [row.user_id, row] as const),
  );

  // `null` from the lister means "there is no pool to read" (local mode), which
  // is a complete answer; a *throw* means the pool exists and could not be read,
  // which is not. Conflating the two would report a partial list as complete.
  let poolUsers: { userId: string; email?: string }[] | null = null;
  let poolReadFailed = false;
  try {
    poolUsers = await listPoolUsers();
  } catch (err) {
    poolReadFailed = true;
    console.warn(
      '[Authz] Could not list Cognito users; falling back to the users seen so far:',
      err instanceof Error ? err.message : err,
    );
  }

  const byId = new Map<string, DirectoryUser>();
  for (const [userId, row] of seen) {
    byId.set(userId, {
      userId,
      email: row.email,
      seen: true,
      lastSeenAt: row.last_seen_at,
    });
  }
  for (const user of poolUsers ?? []) {
    const existing = byId.get(user.userId);
    byId.set(user.userId, {
      userId: user.userId,
      email: existing?.email ?? user.email ?? null,
      seen: existing?.seen ?? false,
      lastSeenAt: existing?.lastSeenAt ?? null,
    });
  }

  const result: UserDirectoryResult = {
    users: [...byId.values()].sort((a, b) => a.userId.localeCompare(b.userId)),
    // Everything this installation knows about, unless the pool read failed.
    complete: !poolReadFailed,
  };

  if (!overrides) cached = { at: now, result };
  return result;
}

/** Test seam: drop the cached listing. */
export function resetUserDirectoryCache(): void {
  cached = undefined;
}

/**
 * Read the Cognito pool. Returns `null` when there is nothing to read — local
 * mode, or a deployment with no pool id configured — which the caller reports as
 * "cache only" rather than as a failure.
 */
async function listCognitoUsers(): Promise<
  { userId: string; email?: string }[] | null
> {
  const userPoolId = process.env.COGNITO_USER_POOL_ID;
  if (!IS_AWS_DEPLOYMENT || !userPoolId) return null;

  const client = new CognitoIdentityProviderClient({});
  const users: { userId: string; email?: string }[] = [];
  let paginationToken: string | undefined;

  for (let page = 0; page < MAX_PAGES; page++) {
    const response = await client.send(
      new ListUsersCommand({
        UserPoolId: userPoolId,
        Limit: PAGE_SIZE,
        PaginationToken: paginationToken,
      }),
    );
    for (const user of response.Users ?? []) {
      const mapped = mapCognitoUser(user);
      if (mapped) users.push(mapped);
    }
    paginationToken = response.PaginationToken;
    if (!paginationToken) break;
  }

  return users;
}

// `Username` is the identity MAT uses everywhere (it is what the JWT's `username`
// claim carries and what `Migration.createdBy` holds), so it is the key here too.
function mapCognitoUser(
  user: UserType,
): { userId: string; email?: string } | undefined {
  if (!user.Username) return undefined;
  const email = user.Attributes?.find(
    (attribute) => attribute.Name === 'email',
  )?.Value;
  return { userId: user.Username, email };
}
