/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * The permission grammar (requirements R4, R5) — the rules a permission string
 * obeys, and nothing about *which* permissions exist. The closed set of
 * predefined keys, with their descriptions, is declared once in `catalogue.ts`;
 * this module has no knowledge of it, which is what keeps the dependency one-way.
 *
 * A permission is a string with exactly one `:` separating a **namespace** from
 * a dot-separated **action path**:
 *
 * - `platform:<domain>.<action>` — a global action, assignable to system roles
 *   only (`platform:engine.start`).
 * - `migration:<domain>.<action>` — an action scoped to a single migration,
 *   assignable to that migration's roles only (`migration:details.edit`).
 * - `<engineName>:<taskName>` — the right to work on a task an engine exposes
 *   (`mat-database:assessment`). This is the form R5 mandates, and it is the
 *   identifier the orchestrator already builds for every task.
 *
 * `platform` and `migration` are therefore **reserved** namespaces: an engine may
 * not register under either name, or its tasks would be indistinguishable from
 * platform actions.
 *
 * A trailing `*` segment is a wildcard (`platform:*`, `platform:engine.*`,
 * `mat-database:*`). Wildcards are only ever the *last* segment — `platform:*.edit`
 * is not a permission. Matching lives in `match.ts`.
 */

/** Namespace for global (system-level) actions. */
export const PLATFORM_NAMESPACE = 'platform';

/** Namespace for migration-scoped actions. */
export const MIGRATION_NAMESPACE = 'migration';

/**
 * Namespaces an engine may not use as its name, because they are the platform's
 * own. Enforced at engine registration.
 */
export const RESERVED_NAMESPACES = [
  PLATFORM_NAMESPACE,
  MIGRATION_NAMESPACE,
] as const;

/** The wildcard segment. */
export const WILDCARD = '*';

/**
 * What a permission governs. Derived from the namespace, never stored twice:
 * `global` for `platform:`, `migration` for `migration:`, `engineTask` for
 * anything else (which is, by construction, an engine name).
 */
export type PermissionKind = 'global' | 'migration' | 'engineTask';

/**
 * A set of granted permission strings — catalogued keys, wildcards, and
 * `<engine>:<task>` keys alike. Read-only because it is memoised per request.
 */
export type PermissionSet = ReadonlySet<string>;

/** A permission string broken into its parts. */
export interface ParsedPermission {
  /** The original string. */
  readonly key: string;
  /** The part before the `:` — `platform`, `migration`, or an engine name. */
  readonly namespace: string;
  /** The dot-separated action path, wildcard segment included. */
  readonly segments: readonly string[];
  /** What the permission governs, derived from the namespace. */
  readonly kind: PermissionKind;
  /** Whether the last segment is `*`. */
  readonly isWildcard: boolean;
}

// A namespace (platform, migration, or an engine name) and each action segment.
// Deliberately narrow: no `:`, no `.`, no whitespace, no `*` except as a whole
// trailing segment, so a permission string always parses one way.
const NAMESPACE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/**
 * Parse a permission string, or return `null` when it is not a permission at
 * all. Callers treat `null` as "no match / not grantable" rather than throwing,
 * because these strings arrive from the database and from engine metadata.
 */
export function parsePermission(key: string): ParsedPermission | null {
  const colon = key.indexOf(':');
  if (colon <= 0) return null;
  // Exactly one `:` — a second one would make the namespace ambiguous.
  if (key.indexOf(':', colon + 1) !== -1) return null;

  const namespace = key.slice(0, colon);
  if (!NAMESPACE_RE.test(namespace)) return null;

  const action = key.slice(colon + 1);
  if (action.length === 0) return null;

  const segments = action.split('.');
  const isWildcard = segments[segments.length - 1] === WILDCARD;
  const literalSegments = isWildcard ? segments.slice(0, -1) : segments;
  if (!literalSegments.every((segment) => SEGMENT_RE.test(segment)))
    return null;

  return {
    key,
    namespace,
    segments,
    kind: namespaceKind(namespace),
    isWildcard,
  };
}

/** Whether a string is a syntactically valid permission. */
export function isValidPermission(key: string): boolean {
  return parsePermission(key) !== null;
}

/**
 * What kind of permission a string is, or `null` when it is not a permission.
 */
export function permissionKind(key: string): PermissionKind | null {
  return parsePermission(key)?.kind ?? null;
}

/** Whether `name` is a namespace the platform reserves for itself. */
export function isReservedNamespace(name: string): boolean {
  return (RESERVED_NAMESPACES as readonly string[]).includes(name);
}

/**
 * The permission string that grants the right to work on one engine task (R5).
 * This is the same `<engine>:<task>` identifier the orchestrator builds for
 * task instances, so nothing has to be translated between the two.
 */
export function engineTaskPermission(
  engineName: string,
  taskName: string,
): string {
  return `${engineName}:${taskName}`;
}

/** The permission string granting every task of one engine — `<engine>:*`. */
export function allEngineTasksPermission(engineName: string): string {
  return engineTaskPermission(engineName, WILDCARD);
}

function namespaceKind(namespace: string): PermissionKind {
  if (namespace === PLATFORM_NAMESPACE) return 'global';
  if (namespace === MIGRATION_NAMESPACE) return 'migration';
  return 'engineTask';
}
