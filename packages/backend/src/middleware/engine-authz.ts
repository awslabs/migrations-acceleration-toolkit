/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  IS_AWS_DEPLOYMENT,
  MAT_AUTHZ_MODE,
  SERVICE_TOKEN_HEADER,
  isValidServiceToken,
  userFromHeaders,
} from ':mat/common';
import { TaskStore } from ':mat/orchestrator';

import {
  canRunTaskInMigration,
  canRunUnattributedTask,
} from '../authz/engine-tasks.js';
import { MigrationStore } from '../services/migration-store.js';
import {
  type AuthzDeps,
  effectivePermissions,
  resolvePrincipal,
} from '../authz/decide.js';
import { matches } from '../authz/match.js';

/**
 * Authorization for **browser → engine** traffic, asked by the gateway.
 *
 * The problem this closes: a pilet talks to its engine directly, the engine authorizes
 * nothing (R1), and its callback to the platform is authenticated by the task token alone.
 * So `migrations.invoke` — the only place `<engine>:<task>` was enforced — was not on the
 * path the console actually uses, and any member of a migration could complete any of its
 * engine tasks. A reviewer holding four `mat-database:review*` permissions completed a
 * `mat-database:discovery` task that way.
 *
 * Rather than teach every engine to authorize (which R1 forbids, and which would have to be
 * repeated in each one), the **gateway** asks MAT. Traefik already fronts every engine —
 * and MAT itself writes that Traefik configuration — so a `forwardAuth` middleware puts the
 * platform back on the path that R11 always described, without a line of engine code.
 *
 * Traefik sends the original method and URI as headers and **not the body**, so the task a
 * request is acting on cannot be read from a tRPC payload. The platform therefore hands
 * pilets a task-scoped engine URL — `…/mat-task/<token>/…` — and the token travels in the
 * path, where this endpoint can see it. The token is already in the browser's address bar
 * on the task page, so this exposes nothing new.
 */

/** The path segment that carries a task token in a task-scoped engine URL. */
export const TASK_PATH_SEGMENT = 'mat-task';

/** Where Traefik is told to send its authorization sub-request. */
export const ENGINE_AUTHZ_PATH = '/internal/engine-authz';

/** Requests under `/.mat/` are an engine's own bootstrap surface: pilet code, metadata,
 * health. They carry no migration data and the shell must be able to load them for any
 * signed-in user (design §9.1), so they are allowed without a task. */
const ENGINE_BOOTSTRAP_PREFIX = '/.mat/';

interface Decision {
  allow: boolean;
  /** Why, for the log line. Present on a refusal and on an audited would-be refusal. */
  reason?: string;
}

/**
 * Decide a single gateway request. Exported for tests: the decision is the interesting
 * part, and it should be testable without a Traefik or an HTTP server.
 */
export async function decideEngineRequest(opts: {
  uri: string;
  method: string;
  headers: Record<string, unknown> | undefined;
  /** Injectable for tests. */
  deps?: {
    taskStore?: Pick<TaskStore, 'get'>;
    migrationOwner?: (migrationId: string) => Promise<string | undefined>;
    /** Permission-store collaborators, as the rest of authz takes them. */
    authz?: Partial<AuthzDeps>;
  };
}): Promise<Decision> {
  // Local mode has no authentication and bypasses every check by design (R2). The gateway
  // is in the path there too, so it has to bypass in exactly the same way — otherwise
  // local development would be the only place MAT enforced anything.
  if (!IS_AWS_DEPLOYMENT) return { allow: true };

  // The platform calling an engine on a user's behalf (R11) travels this same route: task
  // dispatch, discovery, health. Those calls were authorized where the user made them, and
  // they carry no ALB identity — so they are recognised by the service token MAT already
  // uses for internal callers (defect D2's resolution) rather than being searched for a user
  // that does not exist. Missing this is what took every engine offline the first time this
  // gateway was deployed: the platform's own POSTs were refused and every workflow failed.
  if (isValidServiceToken(headerValue(opts.headers?.[SERVICE_TOKEN_HEADER]))) {
    return { allow: true };
  }

  const user = userFromHeaders(opts.headers);
  const path = opts.uri.split('?')[0];
  const taskToken = taskTokenFrom(path);
  const method = opts.method.toUpperCase();

  if (!taskToken) {
    // An engine's own bootstrap surface: the shell needs it before any permission exists.
    if (method === 'GET' && path.includes(ENGINE_BOOTSTRAP_PREFIX)) {
      return { allow: true };
    }

    // Anything else without a task token is either engine administration (the engines
    // pages, which read through the platform and hold `platform:engine.view`) or an
    // attempt to reach a task the untraceable way. Reads are allowed to an engine
    // administrator; writes are not allowed at all, because a write always belongs to some
    // task and should have arrived task-scoped.
    if (method !== 'GET') {
      return {
        allow: false,
        reason: `${method} ${path} carries no task token`,
      };
    }

    const principal = resolvePrincipal({ authenticatedUser: user });
    const granted = await effectivePermissions(
      principal,
      undefined,
      opts.deps?.authz,
    );
    return matches(granted, 'platform:engine.view')
      ? { allow: true }
      : {
          allow: false,
          reason: `${describe(user)} lacks platform:engine.view for ${path}`,
        };
  }

  const store = opts.deps?.taskStore ?? new TaskStore();
  const task = await store.get(taskToken).catch(() => null);
  if (!task) {
    return { allow: false, reason: `unknown task token in ${path}` };
  }

  // A task with no migration cannot be attributed to anyone, so there are no migration
  // permissions to consult. It used to be allowed through on that basis; it now asks the
  // same question the token-issuance path asks (`canRunUnattributedTask`), so the two
  // cannot drift — this is the second half of the rule raised in review of !417. The
  // caller holds the token either way, but a capability that was issued narrowly should
  // not be honoured broadly.
  if (!task.migrationId) {
    return canRunUnattributedTask(
      user,
      task.taskDefinitionName,
      opts.deps?.authz,
    )
      ? { allow: true }
      : {
          allow: false,
          reason:
            `${describe(user)} may not run ${task.taskDefinitionName} in any ` +
            `migration, and this task belongs to none`,
        };
  }

  const owner = opts.deps?.migrationOwner
    ? await opts.deps.migrationOwner(task.migrationId)
    : await new MigrationStore()
        .get(task.migrationId)
        .then((migration) => migration?.createdBy)
        .catch(() => undefined);

  const allowed = canRunTaskInMigration(
    user,
    { id: task.migrationId, createdBy: owner },
    task.taskDefinitionName,
    opts.deps?.authz,
  );

  return allowed
    ? { allow: true }
    : {
        allow: false,
        reason:
          `${describe(user)} lacks ${task.taskDefinitionName} in migration ` +
          `${task.migrationId}`,
      };
}

/**
 * The connect-style handler Traefik calls. Answers 200 to forward the request and 403 to
 * stop it; `audit` mode logs what it would have refused and forwards anyway, so a
 * deployment can watch this gateway before switching it on, exactly as the API-side plugin
 * allows (O6).
 */
export async function handleEngineAuthz(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const headers = req.headers as Record<string, unknown>;
  // Traefik reports what the client actually asked for; req.url is the sub-request's own
  // path, which is always this endpoint.
  const uri = String(headers['x-forwarded-uri'] ?? req.url ?? '');
  const method = String(headers['x-forwarded-method'] ?? req.method ?? 'GET');

  let decision: Decision;
  try {
    decision = await decideEngineRequest({ uri, method, headers });
  } catch (error) {
    // Fail closed: a gateway that cannot decide must not forward. Under `audit` the
    // request still goes through, so a broken decision cannot take the console down
    // before anyone has chosen to enforce.
    decision = {
      allow: false,
      reason: `could not decide (${error instanceof Error ? error.message : String(error)})`,
    };
  }

  if (decision.allow) {
    res.writeHead(200).end();
    return;
  }

  if (MAT_AUTHZ_MODE === 'off') {
    res.writeHead(200).end();
    return;
  }

  if (MAT_AUTHZ_MODE === 'audit') {
    console.warn(`[EngineAuthz][audit] would deny ${decision.reason}`);
    res.writeHead(200).end();
    return;
  }

  console.warn(`[EngineAuthz] denied ${decision.reason}`);
  res.writeHead(403, { 'content-type': 'application/json' }).end(
    JSON.stringify({
      error: 'Forbidden',
      message: decision.reason ?? 'Not permitted',
    }),
  );
}

/** The task token in a task-scoped engine path, if the path is one. */
function taskTokenFrom(path: string): string | undefined {
  const segments = path.split('/').filter(Boolean);
  const at = segments.indexOf(TASK_PATH_SEGMENT);
  if (at === -1) return undefined;
  return segments[at + 1];
}

/** A header value as a single string, however the HTTP layer represents it. */
function headerValue(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
  return undefined;
}

function describe(user: { username?: string } | undefined): string {
  return user?.username
    ? `user ${user.username}`
    : 'a request with no identity';
}
