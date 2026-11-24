/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { TRPCError } from '@trpc/server';
import {
  IS_AWS_DEPLOYMENT,
  SERVICE_NAME_HEADER,
  SERVICE_TOKEN_HEADER,
  isValidServiceToken,
} from ':mat/common';
import type { PermissionSet } from './grammar.js';
import {
  ALL_PERMISSIONS,
  MIGRATION_DETAILS_VIEW,
  MIGRATION_WILDCARD,
  PLATFORM_WILDCARD,
  SERVICE_PERMISSIONS,
  type ServiceId,
  VIEW_ALL_MIGRATIONS,
  isServiceId,
} from './catalogue.js';
import { matches } from './match.js';
import { createThrottledLogger } from '../services/log-throttle.js';
import { MigrationStore } from '../services/migration-store.js';
import {
  PermissionStore,
  getPermissionStore,
} from '../services/permissions/permission-store.js';

/**
 * Who is making a request, and how the answer was reached (R2, R9).
 *
 * `local` is decided by the **environment**, never by the absence of a token —
 * that distinction is the whole point: today an identity-less request in a
 * deployment is read as "local user" and allowed everything (defect D1).
 */
export type Principal =
  /** Local / on-premises mode: the single local user is the system-wide admin. */
  | { readonly mode: 'local' }
  /**
   * A deployed caller with no identity. Its own mode rather than a `user` with an
   * empty id, because the difference has to survive every path that takes a
   * principal: a `user` is somebody, and "somebody" now carries the Users role
   * whatever their id (see `permissionsForUser`). Holding nothing has to be a
   * *kind* of principal, not a value one happens to have.
   */
  | { readonly mode: 'anonymous' }
  /** An authenticated Cognito user. */
  | {
      readonly mode: 'user';
      readonly userId: string;
      readonly email?: string;
      readonly sub?: string;
      readonly groups: readonly string[];
    }
  /** An internal MAT component presenting the service token (§8). */
  | { readonly mode: 'service'; readonly serviceId: ServiceId };

/** The slice of the request context the decision path reads. */
export interface AuthzContext {
  request?: { headers?: Record<string, unknown> };
  authenticatedUser?: {
    username: string;
    email?: string;
    userClaims?: Record<string, unknown>;
  };
}

/**
 * Collaborators, injectable so the decision logic is testable without mocking
 * modules — the convention the resource registry's store tests established.
 */
export interface AuthzDeps {
  readonly store: PermissionStore;
  /** The owner of a migration (`Migration.createdBy`), or undefined (R3, D3). */
  readonly migrationOwner: (migrationId: string) => Promise<string | undefined>;
}

let defaultDeps: AuthzDeps | undefined;

function deps(overrides?: Partial<AuthzDeps>): AuthzDeps {
  defaultDeps ??= {
    store: getPermissionStore(),
    migrationOwner: async (migrationId) => {
      const migration = await new MigrationStore().get(migrationId);
      return migration?.createdBy;
    },
  };
  return overrides ? { ...defaultDeps, ...overrides } : defaultDeps;
}

/**
 * Identify the caller.
 *
 * Order matters, and each step closes a known hole:
 *
 * 1. **Not a deployment ⇒ `local`** (R2). Decided before any header is read, so
 *    local mode can never derive an identity from request headers, and a
 *    deployment can never fall into local mode by losing one.
 * 2. **Service token ⇒ `service`** (§8, closes D2). The internal callers'
 *    forged JWTs never parsed, so they arrived with no identity at all.
 * 3. **Cognito claims ⇒ `user`.** The ALB has already authenticated these;
 *    this design is authorization only.
 * 4. **Nothing ⇒ `UNAUTHORIZED`** (closes D1). In a deployment this means a
 *    request that never traversed the ALB, or a WebSocket upgrade that dropped
 *    the OIDC headers. Today both are read as "local user, allow everything".
 */
export function resolvePrincipal(ctx: AuthzContext): Principal {
  if (!IS_AWS_DEPLOYMENT) return { mode: 'local' };

  const headers = ctx.request?.headers ?? {};
  const presented = headerValue(headers[SERVICE_TOKEN_HEADER]);
  if (presented) {
    if (!isValidServiceToken(presented)) {
      throw new TRPCError({
        code: 'UNAUTHORIZED',
        message: 'Invalid service token',
      });
    }
    const claimed = headerValue(headers[SERVICE_NAME_HEADER]);
    // The token proves the caller is an internal component; the name only picks
    // which internal permission set applies, so an unknown name falls back to
    // the narrowest rather than being treated as an authentication failure.
    return {
      mode: 'service',
      serviceId: isServiceId(claimed) ? claimed : 'unknown-service',
    };
  }

  const user = ctx.authenticatedUser;
  if (user?.username) {
    return {
      mode: 'user',
      userId: user.username,
      email: user.email,
      sub:
        typeof user.userClaims?.sub === 'string'
          ? user.userClaims.sub
          : undefined,
      groups: cognitoGroups(user.userClaims),
    };
  }

  throw new TRPCError({
    code: 'UNAUTHORIZED',
    message: 'No authenticated identity on this request',
  });
}

/**
 * This write happens on every authenticated request, so a persistent failure
 * here is a persistent failure *per request*. Throttled to one line a minute per
 * distinct cause after a corrupt database turned it into 56,417 CloudWatch
 * events carrying a full stack trace each. The cause is alarmed on separately —
 * the log line is for context, not for detection.
 */
const warnDirectoryWrite = createThrottledLogger(60_000);
/**
 * Last-resort logger for a failure that cannot even be described.
 *
 * Separate from `warnDirectoryWrite` so a sink failure in that one — one of the
 * conditions that reaches this path — cannot also suppress or break this line.
 */
const warnDirectoryWriteFallback = createThrottledLogger(60_000);

/**
 * Record a user in the directory so role assignment can offer people who have
 * been seen, and so `last_seen_at` is current. Never fails a request: the
 * directory is a convenience, and an unavailable permission store is handled by
 * the authz plugin (fail closed), not by throwing from a bookkeeping write.
 *
 * On shared storage the instance without the write lease cannot do this at all,
 * and that is fine — it is bookkeeping, the lease holder keeps it current, and
 * `last_seen_at` being a few minutes stale during a deploy costs nothing.
 */
export function rememberUser(
  principal: Principal,
  overrides?: Partial<AuthzDeps>,
): void {
  if (principal.mode !== 'user') return;
  try {
    deps(overrides).store.upsertUser({
      userId: principal.userId,
      email: principal.email,
      sub: principal.sub,
    });
  } catch (err) {
    // The whole reporting path is wrapped, not just its individual inputs.
    // Four rounds of review found four separate properties of the caught value
    // that can throw when read or interpolated — `message` on an `Error`,
    // `message` on a non-`Error`, `stack`, and the value itself — and the
    // general lesson is that inside a catch block the type system guarantees
    // nothing about *any* property: `constructor.name`, `code` and `reason` can
    // all be hostile getters, and the logger's own sink can throw too. Guarding
    // them one at a time is a losing game, and `rememberUser` is documented
    // never to fail a request, so the whole block is belt-and-braces.
    try {
      const reason =
        err instanceof Error && typeof err.message === 'string'
          ? err.message
          : safeString(err instanceof Error ? err.message : err);
      warnDirectoryWrite(
        throttleKey(err),
        `[Authz] Could not record a user in the directory ` +
          `(most recently ${principal.userId}): ${reason}` +
          // Kept for anything this code does not recognise as a storage
          // failure: those are the ones whose origin is not obvious from the
          // message, and dropping the stack lost it. A recognised storage
          // failure is reported by its reason and does not need 30 frames of
          // tRPC plumbing.
          (isRecognisedStorageFailure(err) ? '' : `\n${stackOf(err)}`),
      );
    } catch {
      // Nothing more can be said about it safely. Reported without touching the
      // value at all, so the fault is still visible — but throttled on a fixed
      // key and guarded, because the conditions that reach here (a getter that
      // always throws, a sink that always fails) repeat on *every* request, and
      // an unthrottled line here would be the same per-request flood the
      // throttle exists to stop. A separate logger, so a broken sink in the
      // main one cannot take this path down with it.
      try {
        warnDirectoryWriteFallback(
          'undescribable',
          '[Authz] Could not record a user in the directory, and the failure ' +
            'could not be described (a property of the thrown value threw)',
        );
      } catch {
        // Genuinely nothing left to do: console itself is failing, and
        // `rememberUser` is documented never to fail a request.
      }
    }
  }
}

/**
 * A key that groups failures by *cause*, not by message text.
 *
 * Keying on the raw message defeated the throttle whenever the message carried
 * variable text — a row value, a user id, a file offset — because every variant
 * got its own key, and it grew the throttle's per-key state for no benefit. The
 * class name plus the SQLite code is stable across those variants and still
 * separates the cases worth separating (`SQLITE_READONLY` during a lease wait
 * versus `SQLITE_CORRUPT`).
 */
function throttleKey(err: unknown): string {
  // A non-`Error` throw (a string, a plain object, `undefined`) still gets a
  // key of its own rather than all of them sharing one bucket — that collapse
  // is the same bug this function exists to avoid for plain `Error`s.
  if (!(err instanceof Error)) {
    // The object's own shape is included, because `String(obj)` is
    // "[object Object]" for nearly all of them — so keying on that alone put
    // every object-shaped throw in one bucket and suppressed a new, unrelated
    // one behind an earlier one, losing exactly the detail that distinguishes
    // them.
    return [
      'non-error',
      typeof err,
      normaliseMessage(safeString(err)),
      shapeOf(err),
    ]
      .filter(Boolean)
      .join('/');
  }
  const code = (err as { code?: unknown }).code;
  const reason = (err as { reason?: unknown }).reason;
  // `code` and `reason` go through the same normalisation as the message. They
  // are *usually* enum-like, but nothing enforces that — a `reason` carrying a
  // row value or a path would get a new key per occurrence and defeat the
  // throttle for exactly the errors it matters most for, which is the failure
  // this function was written to fix one level up.
  const parts = [
    err.constructor?.name ?? 'Error',
    typeof code === 'string' ? normaliseMessage(code) : '',
    typeof reason === 'string' ? normaliseMessage(reason) : '',
  ].filter(Boolean);
  // A recognised storage failure is fully described by its code and reason, so
  // those alone are the key. Anything else would otherwise collapse into the
  // single bucket `Error` — a plain `Error` has no `code` — and a brand new,
  // unrelated bug would be suppressed for a minute behind an earlier one, with
  // its stack dropped. So an unrecognised error also carries where it came
  // from and a normalised shape of its message.
  if (!isRecognisedStorageFailure(err)) {
    parts.push(originOf(err), normaliseMessage(err.message));
  }
  return parts.filter(Boolean).join('/');
}

/**
 * The message with its variable parts removed, so one bug keys to one bucket
 * however its text varies.
 *
 * Numbers, quoted strings and hex blobs are what differ between occurrences of
 * the same fault — a row id, an offset, a user id — and keying on them is what
 * defeated the throttle when the raw message was the key. Truncated as well, so
 * a pathological message cannot make the key itself unbounded.
 */
function normaliseMessage(message: unknown): string {
  // Guarded, not typed, because this runs *inside a catch block*: an
  // `Error`-like object whose `message` is undefined or non-string would make
  // the key computation throw, and that exception would escape `rememberUser` —
  // which is documented never to fail a request.
  if (typeof message !== 'string') return 'non-string-message';
  return message
    .replace(/'[^']*'|"[^"]*"/g, '?')
    .replace(/\b(?:0x)?[0-9a-f]{6,}\b/gi, '?')
    .replace(/\d+/g, '#')
    .slice(0, 80);
}

/** The first stack frame, which distinguishes two faults with similar text. */
function originOf(err: Error): string {
  // Matched, not indexed. `err.stack` starts with "Name: message", so with a
  // *multi-line* message line 1 is the rest of the message rather than a frame
  // — and two unrelated errors with similar multi-line text would then share a
  // key, which is the collision this function exists to break.
  // Guarded like `normaliseMessage`: this runs inside a catch block, and an
  // `Error`-like object whose `stack` is not a string would make the key
  // computation throw — which would escape `rememberUser`, documented never to
  // fail a request.
  if (typeof err.stack !== 'string') return '';
  const frame =
    err.stack
      .split('\n')
      .find((line) => /^\s*at\s/.test(line))
      ?.trim() ?? '';
  return frame.slice(0, 120);
}

/** Whether this is a storage failure whose message already explains itself. */
function isRecognisedStorageFailure(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = (err as { code?: unknown }).code;
  return (
    typeof code === 'string' &&
    (code.startsWith('SQLITE_') || code === 'STORE_UNAVAILABLE')
  );
}

function stackOf(err: unknown): string {
  // A non-`Error` throw has no stack, so the value itself is all the origin
  // information there is — and it is exactly the case where the message alone
  // explains least.
  if (!(err instanceof Error)) return safeString(err);
  return typeof err.stack === 'string' ? err.stack : safeString(err);
}

/**
 * A bounded description of an object's own keys, for distinguishing two
 * object-shaped throws that both stringify to `[object Object]`.
 */
function shapeOf(value: unknown): string {
  if (value === null || typeof value !== 'object') return '';
  try {
    return Object.keys(value).sort().join(',').slice(0, 80);
  } catch {
    // A hostile proxy, or a revoked one.
    return 'unknown-shape';
  }
}

/** `String(x)` that cannot itself throw on a hostile `toString`. */
function safeString(value: unknown): string {
  try {
    return String(value);
  } catch {
    return Object.prototype.toString.call(value);
  }
}

/**
 * The permissions a principal effectively holds, optionally within one migration.
 *
 * ```
 * global  = ∪ role_permissions of the user's system roles
 *           (held directly ∪ conferred by a Cognito group)
 * if migrationId:
 *     owner?      → migration:*        (R3: the owner always has full permission)
 *     platform:*  → migration:*        (R4: System Admin may do anything)
 *     otherwise   → ∪ role_permissions of the user's roles in THIS migration
 * effective = global ∪ migrationScoped
 * ```
 *
 * The union is the whole rule (R3) — there are no deny rules to subtract.
 */
export async function effectivePermissions(
  principal: Principal,
  migrationId?: string,
  overrides?: Partial<AuthzDeps>,
): Promise<PermissionSet> {
  if (!migrationId) return globalPermissions(principal, overrides);

  // The only asynchronous part of the rule: who owns the migration. Everything
  // else is a synchronous SQLite read, which is what lets the guard helpers stay
  // synchronous (see `effectivePermissionsInMigration`).
  const owner = await deps(overrides).migrationOwner(migrationId);
  return effectivePermissionsInMigration(
    principal,
    { id: migrationId, createdBy: owner },
    overrides,
  );
}

/** The caller's global (non-migration) permissions. */
export function globalPermissions(
  principal: Principal,
  overrides?: Partial<AuthzDeps>,
): PermissionSet {
  if (principal.mode === 'local') return ALL_PERMISSIONS;
  if (principal.mode === 'anonymous') return new Set();
  if (principal.mode === 'service') {
    return SERVICE_PERMISSIONS[principal.serviceId];
  }
  return new Set(
    deps(overrides).store.permissionsForUser({
      userId: principal.userId,
      groups: principal.groups,
    }),
  );
}

/**
 * `effectivePermissions` for a migration the caller already holds, and therefore
 * **synchronous** — the owner is read off the migration rather than fetched.
 *
 * This is the form the guard helpers use: `migration-access.ts` is called from 26
 * sites, several of them synchronous, and it always has the migration in hand.
 * Both entry points run the same rule, so there is still exactly one place where
 * ownership and super-user elevation are decided.
 */
export function effectivePermissionsInMigration(
  principal: Principal,
  migration: { id: string; createdBy?: string },
  overrides?: Partial<AuthzDeps>,
): PermissionSet {
  if (principal.mode === 'local') return ALL_PERMISSIONS;
  // Before ownership, before the wildcards: nobody holds nothing but nothing.
  if (principal.mode === 'anonymous') return new Set();
  if (principal.mode === 'service') {
    return SERVICE_PERMISSIONS[principal.serviceId];
  }

  const { store } = deps(overrides);
  const keys = new Set(
    store.permissionsForUser({
      userId: principal.userId,
      groups: principal.groups,
    }),
  );

  // R3: ownership is never revocable by deleting a role assignment. An *absent*
  // owner grants nothing (defect D3, decision O4): a legacy migration with no
  // `createdBy` is reachable only through `platform:migration.viewAll`.
  if (migration.createdBy && migration.createdBy === principal.userId) {
    keys.add(MIGRATION_WILDCARD);
    return keys;
  }

  // R4: the platform super user is a super user inside every migration too.
  // Applied here rather than in the matcher, so `matches()` stays a pure
  // namespace-scoped rule and this policy lives in exactly one place.
  if (matches(keys, PLATFORM_WILDCARD)) {
    keys.add(MIGRATION_WILDCARD);
    return keys;
  }

  // O5: `platform:migration.viewAll` is the operator's "see every migration".
  // It elevates to the migration's **read** permission and nothing more — an
  // operator can find and inspect a migration they are not a member of, but not
  // edit it, plan its waves or manage its roles. Notes and resources stay
  // membership-scoped, which is the privacy boundary O7 confirmed.
  if (matches(keys, VIEW_ALL_MIGRATIONS)) {
    keys.add(MIGRATION_DETAILS_VIEW);
  }

  for (const key of store.permissionsForUser({
    userId: principal.userId,
    groups: principal.groups,
    migrationId: migration.id,
  })) {
    keys.add(key);
  }
  return keys;
}

/**
 * The principal for a `User` the JWT plugin already resolved, for the guard
 * helpers that are handed one instead of a whole request.
 *
 * Deployed mode with no user resolves to a **user principal with no identity**
 * rather than to `local`: a guard reached without an authenticated user in a
 * deployment must grant nothing, which is the same D1 hole `resolvePrincipal`
 * closes for requests.
 */
export function principalFromUser(user?: {
  username: string;
  email?: string;
  userClaims?: Record<string, unknown>;
}): Principal {
  if (!IS_AWS_DEPLOYMENT) return { mode: 'local' };
  if (!user?.username) return ANONYMOUS;
  return {
    mode: 'user',
    userId: user.username,
    email: user.email,
    groups: cognitoGroups(user.userClaims),
  };
}

/**
 * Whether the request carries MAT's service token, i.e. comes from an internal
 * component such as the platform MCP server rather than from a signed-in user.
 */
function presentsServiceToken(ctx: AuthzContext): boolean {
  return (
    headerValue(ctx.request?.headers?.[SERVICE_TOKEN_HEADER]) !== undefined
  );
}

/**
 * The principal behind a call that is known by its user *and* its request.
 *
 * Internal components never carry an `authenticatedUser`: the MCP server builds
 * its context from the service token headers alone (§8). Deriving the principal
 * from the user alone therefore made the MCP server anonymous in deployments, and
 * `migration_list` / `migration_get` answered "no migrations" to the chat agent
 * even though `mcp-server` holds `platform:migration.viewAll` for exactly these
 * reads. A request presenting the token is resolved through
 * {@link resolvePrincipal}; everything else keeps the user-based answer, where no
 * identity still means no permissions (D1) rather than an error.
 */
export function principalFromCaller(
  user?: Parameters<typeof principalFromUser>[0],
  ctx?: AuthzContext,
): Principal {
  if (ctx && presentsServiceToken(ctx)) return resolvePrincipal(ctx);
  return principalFromUser(user);
}

/**
 * A deployed request with no identity. Holds no permissions at all, so every check
 * against it fails rather than falling through to "allow" (defect D1).
 *
 * It was `{ mode: 'user', userId: '' }` until the Users role arrived: that role is
 * held by every *user* principal regardless of id, so an anonymous caller quietly
 * acquired its baseline — which is to say the ability to create a migration without
 * being anybody. Caught in review of !417.
 */
const ANONYMOUS: Principal = { mode: 'anonymous' };

// Memoised per request object, keyed by migration scope. Without this, a
// middleware that resolves permissions on every check would repeat both the
// role queries and the migration read for a single request (defect D6). The
// WeakMap is keyed on the context object, so entries die with the request
// rather than needing to be cleaned up.
const perRequest = new WeakMap<object, Map<string, Promise<PermissionSet>>>();

/**
 * `effectivePermissions`, computed at most once per request per migration scope.
 */
export function effectivePermissionsForRequest(
  ctx: AuthzContext,
  principal: Principal,
  migrationId?: string,
  overrides?: Partial<AuthzDeps>,
): Promise<PermissionSet> {
  const key = migrationId ?? '';
  let byScope = perRequest.get(ctx);
  if (!byScope) {
    byScope = new Map();
    perRequest.set(ctx, byScope);
  }
  let pending = byScope.get(key);
  if (!pending) {
    pending = effectivePermissions(principal, migrationId, overrides);
    byScope.set(key, pending);
  }
  return pending;
}

/** The system roles a principal holds, for display (`users.getCurrentUser`). */
export function systemRoleNames(
  principal: Principal,
  overrides?: Partial<AuthzDeps>,
): string[] {
  if (principal.mode !== 'user') return [];
  const { store } = deps(overrides);
  const direct = store.listUserRoles({
    userId: principal.userId,
    scope: 'system',
  });
  const viaGroups = store
    .listGroupRoleMappings()
    .filter((mapping) => principal.groups.includes(mapping.group_name))
    .map((mapping) => store.getRole(mapping.role_id))
    .filter((role) => role !== undefined);

  return [
    ...new Set([...direct, ...viaGroups].map((role) => role.name)),
  ].sort();
}

/** Test seam: forget the lazily-built default collaborators. */
export function resetAuthzDeps(): void {
  defaultDeps = undefined;
}

function headerValue(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined;
  if (Array.isArray(value) && typeof value[0] === 'string') {
    return value[0].trim() || undefined;
  }
  return undefined;
}

function cognitoGroups(claims: Record<string, unknown> | undefined): string[] {
  const groups = claims?.['cognito:groups'];
  if (Array.isArray(groups)) {
    return groups.filter((group): group is string => typeof group === 'string');
  }
  // Cognito emits a bracketed, space-separated list in some token shapes.
  if (typeof groups === 'string') {
    return groups
      .replace(/^\[|\]$/g, '')
      .split(/[\s,]+/)
      .filter(Boolean);
  }
  return [];
}
