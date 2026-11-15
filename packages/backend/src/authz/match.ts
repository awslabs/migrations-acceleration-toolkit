/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  MIGRATION_NAMESPACE,
  type ParsedPermission,
  type PermissionSet,
  WILDCARD,
  parsePermission,
} from './grammar.js';

/**
 * Whether one granted permission grants a required one.
 *
 * The rules, in order:
 *
 * 1. **Exact match** — `platform:engine.start` grants `platform:engine.start`.
 * 2. **Trailing wildcard** — a granted `ns:a.b.*` grants everything strictly
 *    below `ns:a.b`, at any depth: `platform:engine.*` grants
 *    `platform:engine.start` *and* `platform:engine.config.edit`. Matching is
 *    **separator-aware**, so it does not grant `platform:engineer.start`.
 * 3. **Namespace wildcard** — `ns:*` grants every permission in that namespace.
 * 4. **`migration:*` covers engine tasks.** Engine-task permissions
 *    (`<engine>:<task>`) are migration-level permissions (R5) and R4 says
 *    Migration Admin "has every permission in that migration and may perform
 *    every action in it" — so the migration super-wildcard grants them even
 *    though the namespace differs. Nothing narrower does: `migration:role.*`
 *    grants no engine task, and no other namespace crosses over.
 *
 * Everything else is a non-match. In particular `platform:*` does **not** grant
 * `migration:` keys here; System Admin's authority over every migration is
 * applied when the effective permission set is computed, not by the matcher.
 */
export function permissionGrants(granted: string, required: string): boolean {
  const g = parsePermission(granted);
  const r = parsePermission(required);
  if (!g || !r) return false;

  if (g.namespace !== r.namespace) {
    return isMigrationSuperWildcard(g) && r.kind === 'engineTask';
  }

  if (!g.isWildcard) return g.key === r.key;

  // `ns:a.b.*` — every literal segment before the `*` must match, and the
  // required key must go at least one segment deeper.
  const prefix = g.segments.slice(0, -1);
  if (r.segments.length <= prefix.length) return false;
  return prefix.every((segment, i) => r.segments[i] === segment);
}

/**
 * Whether a set of granted permissions grants a required one. This is the single
 * predicate the authorization decision is made with.
 */
export function matches(granted: PermissionSet, required: string): boolean {
  // The overwhelmingly common case: the exact key was granted.
  if (granted.has(required)) return true;
  for (const key of granted) {
    if (permissionGrants(key, required)) return true;
  }
  return false;
}

/** `migration:*` — and only that, not `migration:role.*`. */
function isMigrationSuperWildcard(permission: ParsedPermission): boolean {
  return (
    permission.namespace === MIGRATION_NAMESPACE &&
    permission.segments.length === 1 &&
    permission.segments[0] === WILDCARD
  );
}
