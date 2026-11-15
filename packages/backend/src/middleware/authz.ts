/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { type AuthzMode, MAT_AUTHZ_MODE } from ':mat/common';
import { TRPCError, initTRPC } from '@trpc/server';
import {
  type AuthzContext,
  type AuthzDeps,
  type Principal,
  effectivePermissionsForRequest,
  rememberUser,
  resolvePrincipal,
} from '../authz/decide.js';
import { POLICY, type PolicyEntry } from '../authz/policy.js';
import { matches } from '../authz/match.js';
import {
  type ScopeResolvers,
  resolveMigrationScope,
  resolveTaskScope,
} from '../authz/scope.js';
import { MIGRATION_DETAILS_VIEW } from '../authz/catalogue.js';
import { canRunTaskSomewhere } from '../authz/engine-tasks.js';
import { PermissionStoreUnavailableError } from '../services/permissions/db.js';

/**
 * The one authorization chokepoint (R9).
 *
 * Attached to `publicProcedure` in `init.ts`, which **every** procedure is built
 * from — including the MCP router, which reuses the same procedure objects — so a
 * request cannot reach a resolver without passing through here. What it requires
 * comes from the central policy table, never from the procedure itself.
 *
 * `global` and `migration` entries are enforced. `filtered` entries are scoped by
 * the procedures' own filters (Stage 6) and `engineTask` entries by the task the
 * request targets (Stage 7); both currently resolve the principal — so an
 * unauthenticated deployed request is already refused — and are then allowed
 * through to the procedure's own guard. That is a declared state rather than a
 * gap: the policy table already names the permission each will require.
 */

export interface AuthzPluginOptions {
  /** Overrides for tests; production uses the real table. */
  readonly policy?: Record<string, PolicyEntry>;
  /** Overrides `MAT_AUTHZ_MODE`, for tests. */
  readonly mode?: AuthzMode;
  /** Collaborators for the decision path, for tests. */
  readonly deps?: Partial<AuthzDeps>;
  /** Lookups that turn a request into the migration it targets, for tests. */
  readonly scope?: Partial<ScopeResolvers>;
}

type Decision =
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      readonly error: TRPCError;
      readonly reason: string;
    };

export const createAuthzPlugin = (options: AuthzPluginOptions = {}) => {
  const t = initTRPC.context<AuthzContext>().create();

  return t.procedure.use(async (opts) => {
    const mode = options.mode ?? MAT_AUTHZ_MODE;
    if (mode === 'off') return opts.next();

    const policy = options.policy ?? POLICY;
    const decision = await decide(
      opts.path,
      policy[opts.path],
      opts.ctx,
      opts.getRawInput,
      options,
    );

    if (decision.allowed) return opts.next();

    if (mode === 'audit') {
      // The signal a deployment soak looks for: any line here is either a policy
      // entry that is wrong or a role that is missing, and it must be resolved
      // before the default flips to `enforce`.
      console.warn(
        `[Authz][audit] would deny ${opts.path}: ${decision.reason}`,
      );
      return opts.next();
    }

    // Denials are logged when enforcing too. Without this the only trace of a
    // refusal is the client's error code, which leaves an operator asked "why
    // can't this user do X" with nothing to read — and the answer (the exact
    // permission, in the exact migration) is already in hand here.
    console.warn(`[Authz] denied ${opts.path}: ${decision.reason}`);
    throw decision.error;
  });
};

async function decide(
  path: string,
  entry: PolicyEntry | undefined,
  ctx: AuthzContext,
  getRawInput: () => Promise<unknown>,
  options: AuthzPluginOptions,
): Promise<Decision> {
  const deps = options.deps;
  // An undeclared path is refused rather than allowed. The completeness test
  // makes this unreachable through the router, but "unknown" must never be the
  // one case that skips the check — that is how an endpoint added in a hurry
  // ends up unguarded.
  if (!entry) {
    return deny(
      new TRPCError({
        code: 'FORBIDDEN',
        message: `No access-control policy is declared for ${path}`,
      }),
      'no policy entry',
    );
  }

  if (entry.kind === 'public') return { allowed: true };

  // Callbacks carry a task token — a secret UUID the task store issued — and are
  // authenticated by that, not by user permissions. The procedures validate the
  // token themselves; what matters here is that this is declared rather than an
  // oversight (defect D4).
  if (entry.kind === 'callback') return { allowed: true };

  let principal: Principal;
  try {
    principal = resolvePrincipal(ctx);
  } catch (err) {
    return deny(asTRPCError(err), 'no authenticated identity');
  }
  rememberUser(principal, deps);

  // Everything below needs the granted set, and **any** failure to determine it
  // is a denial (design §7.4): degrading to "no permissions found" would be
  // indistinguishable from a user who has been granted nothing, and letting the
  // error escape would make an audit-mode run break requests it is only supposed
  // to observe. An unavailable store is reported as the operator-fixable
  // condition it is; anything else is an internal error that still denies.
  // The engine task the request works on (R5), and the migration it belongs to.
  // Both come from one task-store read, because an engine-task permission is
  // granted by a migration role and has to be evaluated in that migration.
  let task: { taskName: string; migrationId?: string } | undefined;
  if (entry.kind === 'engineTask') {
    let scope;
    try {
      scope = await resolveTaskScope(
        entry.task,
        await getRawInput(),
        options.scope,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return deny(
        new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: `Could not resolve the task for ${path}: ${message}`,
          cause: err,
        }),
        `task scope could not be resolved (${message})`,
      );
    }
    if (scope.kind === 'malformed') {
      return deny(
        new TRPCError({ code: 'BAD_REQUEST', message: scope.detail }),
        `malformed request (${scope.detail})`,
      );
    }
    if (scope.kind === 'resolved') {
      task = { taskName: scope.taskName, migrationId: scope.migrationId };
    }
  }

  // The migration the request targets, when its policy entry is scoped to one.
  // Resolved before the permission set, because the set depends on it.
  let migrationId: string | undefined = task?.migrationId;
  if (entry.kind === 'migration') {
    let scope;
    try {
      scope = await resolveMigrationScope(
        entry.migration,
        await getRawInput(),
        options.scope,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return deny(
        new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: `Could not resolve the migration for ${path}: ${message}`,
          cause: err,
        }),
        `migration scope could not be resolved (${message})`,
      );
    }

    if (scope.kind === 'malformed') {
      return deny(
        new TRPCError({ code: 'BAD_REQUEST', message: scope.detail }),
        `malformed request (${scope.detail})`,
      );
    }
    // `unattributable` — nothing owns the id in the request, so there are no
    // migration permissions to consult and nothing to leak by proceeding; the
    // procedure reports its own resource as missing. See scope.ts.
    if (scope.kind === 'resolved') migrationId = scope.migrationId;
  }

  let granted;
  try {
    granted = await effectivePermissionsForRequest(
      ctx,
      principal,
      migrationId,
      deps,
    );
  } catch (err) {
    if (err instanceof PermissionStoreUnavailableError) {
      return deny(
        new TRPCError({ code: 'PRECONDITION_FAILED', message: err.message }),
        `permission store unavailable (${err.reason})`,
      );
    }
    const message = err instanceof Error ? err.message : String(err);
    return deny(
      new TRPCError({
        code: 'INTERNAL_SERVER_ERROR',
        message: `Could not determine permissions: ${message}`,
        cause: err,
      }),
      `permissions could not be determined (${message})`,
    );
  }

  if (entry.kind === 'global') {
    if (matches(granted, entry.permission)) return { allowed: true };
    return deny(
      new TRPCError({
        code: 'FORBIDDEN',
        message: `This action requires the ${entry.permission} permission`,
      }),
      `${describe(principal)} lacks ${entry.permission}`,
    );
  }

  if (entry.kind === 'migration') {
    // An unattributable id was allowed through above and has no permissions to
    // check; the procedure's own guard handles it.
    if (!migrationId) return { allowed: true };
    if (matches(granted, entry.permission)) return { allowed: true };
    // NOT_FOUND, not FORBIDDEN: confirming that a migration exists to someone who
    // may not see it is itself a leak (the convention migration-access.ts set).
    return deny(
      new TRPCError({
        code: 'NOT_FOUND',
        message: `Migration ${migrationId} not found`,
      }),
      `${describe(principal)} lacks ${entry.permission} in migration ${migrationId}`,
    );
  }

  if (entry.kind === 'engineTask') {
    // Nothing behind the item or the name: allowed through to the procedure, which
    // reports its own resource as missing (see scope.ts).
    if (!task) return { allowed: true };

    // The task's own `<engine>:<task>` permission (R5), or the coarse permission
    // the entry names as an alternative — a definition *read* is engine-catalogue
    // information, not the right to run anything.
    if (matches(granted, task.taskName)) return { allowed: true };
    if (entry.permission && matches(granted, entry.permission)) {
      return { allowed: true };
    }

    // A catalogue read names no migration, so "may run this task" is asked across
    // every migration the caller holds a role in: someone who may run
    // mat-database:assessment somewhere may know the task exists.
    if (!task.migrationId && principal.mode === 'user') {
      if (canRunTaskSomewhere(principal.userId, task.taskName, deps)) {
        return { allowed: true };
      }
    }

    // Within a migration the caller cannot even see, say NOT_FOUND rather than
    // confirming the work item exists; otherwise name the permission they lack.
    const invisible =
      task.migrationId !== undefined &&
      !matches(granted, MIGRATION_DETAILS_VIEW);
    return deny(
      invisible
        ? new TRPCError({
            code: 'NOT_FOUND',
            message: `Migration ${task.migrationId} not found`,
          })
        : new TRPCError({
            code: 'FORBIDDEN',
            message: `This task requires the ${task.taskName} permission`,
          }),
      `${describe(principal)} lacks ${task.taskName}` +
        (task.migrationId ? ` in migration ${task.migrationId}` : ''),
    );
  }

  // Stage 6 territory: `filtered` entries are scoped by the procedures' own
  // filters, which is what their existing guards do.
  return { allowed: true };
}

function deny(error: TRPCError, reason: string): Decision {
  return { allowed: false, error, reason };
}

function asTRPCError(err: unknown): TRPCError {
  if (err instanceof TRPCError) return err;
  return new TRPCError({
    code: 'UNAUTHORIZED',
    message: err instanceof Error ? err.message : 'Unauthenticated',
  });
}

function describe(principal: Principal): string {
  switch (principal.mode) {
    case 'local':
      return 'the local user';
    case 'anonymous':
      // Shows up in the audit line as the reason, not as a user id: a refusal for
      // "nobody" reads very differently from one for a user with no roles.
      return 'an unauthenticated caller';
    case 'service':
      return `service ${principal.serviceId}`;
    case 'user':
      return `user ${principal.userId}`;
  }
}
