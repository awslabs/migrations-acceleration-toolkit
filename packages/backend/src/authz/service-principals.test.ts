/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { mcpRouter } from '../mcp-router.js';
import { POLICY, type PolicyEntry } from './policy.js';
import { SERVICE_PERMISSIONS, VIEW_ALL_MIGRATIONS } from './catalogue.js';
import { matches } from './match.js';

/**
 * The AI agent's tools must stay inside what the agent may actually do (§8).
 *
 * `mcpRouter` is the allowlist of procedures exposed as MCP tools, and the
 * `mcp-server` service principal has a **fixed** permission set — so the two can
 * drift: add a tool whose permission is not in that set and the tool starts failing,
 * with nothing to catch it until someone reads a log. That is not hypothetical; the
 * Stage 9 audit soak turned up exactly this shape of line
 * (`kiroCredentials.getStatus: service mcp-server lacks platform:system.settings.view`),
 * and the flip to `enforce` turns such a line into a broken feature.
 *
 * These tests close it in both directions: every tool is reachable, and the set is
 * not wider than the tools need.
 */

const mcpPaths = Object.keys(
  (mcpRouter as unknown as { _def: { procedures: Record<string, unknown> } })
    ._def.procedures,
);

/** The permission a path requires, or undefined when it needs none. */
function requiredPermission(path: string): string | undefined {
  const entry: PolicyEntry | undefined = POLICY[path];
  if (!entry) throw new Error(`No policy entry for ${path}`);
  if (entry.kind === 'public' || entry.kind === 'callback') return undefined;
  if (entry.kind === 'engineTask') return entry.permission;
  return entry.permission;
}

describe('the MCP allowlist stays inside the mcp-server principal (§8)', () => {
  it('exposes tools at all, so this suite cannot pass vacuously', () => {
    expect(mcpPaths.length).toBeGreaterThan(10);
  });

  it.each(mcpPaths)('%s is callable by the mcp-server principal', (path) => {
    const required = requiredPermission(path);
    if (!required) return; // public: nothing to hold

    expect(
      matches(SERVICE_PERMISSIONS['mcp-server'], required),
      `${path} needs ${required}, which the mcp-server principal does not hold. ` +
        `Either grant it in SERVICE_PERMISSIONS or take the tool out of mcpRouter.`,
    ).toBe(true);
  });

  it('grants the agent nothing it has no tool for', () => {
    // The other direction: a permission left in the set after its tool was removed is
    // standing privilege with no user.
    //
    // Two kinds of key are justified without any path naming them, and both are
    // deliberate rather than slack:
    //
    // - `platform:migration.viewAll`, because the migration and task tools are read
    //   *filters* (R10) — the permission is consulted by `migrationVisibility`, not by
    //   the policy entry, and without it the agent would answer questions about only
    //   the migrations it happens to be a member of, which is none.
    // - migration-scoped keys, which the migration tools consume per migration.
    const needed = new Set(
      mcpPaths.map(requiredPermission).filter((key): key is string => !!key),
    );
    const consultedByReadFiltering = mcpPaths.some((path) => {
      const entry = POLICY[path];
      return entry.kind === 'filtered' || entry.kind === 'migration';
    });
    if (consultedByReadFiltering) needed.add(VIEW_ALL_MIGRATIONS);

    const unused = [...SERVICE_PERMISSIONS['mcp-server']].filter(
      (granted) =>
        granted.startsWith('platform:') &&
        ![...needed].some((required) => matches(new Set([granted]), required)),
    );

    expect(unused).toStrictEqual([]);
  });

  it('keeps the agent out of anything that writes to the platform', () => {
    // A read-mostly agent by construction: the only writes it may make are the ones
    // its own permission set names (notes and wave drafts), so a tool added later
    // cannot quietly bring engine or credential control with it.
    const granted = SERVICE_PERMISSIONS['mcp-server'];

    for (const forbidden of [
      'platform:system.settings.view',
      'platform:system.settings.edit',
      'platform:engine.start',
      'platform:engine.delete',
      'platform:workflow.delete',
      'platform:migration.create',
      'platform:migration.delete',
      'platform:dashboard.edit',
      'migration:role.assign',
    ]) {
      expect(matches(granted, forbidden), forbidden).toBe(false);
    }
  });
});

describe('the chat agent principal', () => {
  it('can list engines, which is all its own client calls', () => {
    const required = requiredPermission('engines.listEngines');
    expect(required).toBe('platform:engine.view');
    expect(matches(SERVICE_PERMISSIONS['chat-agent'], required!)).toBe(true);
  });

  it('cannot do anything else with the platform', () => {
    const granted = SERVICE_PERMISSIONS['chat-agent'];

    for (const forbidden of [
      'platform:engine.start',
      'platform:workflow.view',
      'platform:migration.viewAll',
      'migration:details.view',
      'migration:note.write',
    ]) {
      expect(matches(granted, forbidden), forbidden).toBe(false);
    }
  });
});

describe('an unrecognised service', () => {
  it('holds nothing, so a bad service name is not a way in', () => {
    expect([...SERVICE_PERMISSIONS['unknown-service']]).toStrictEqual([]);
  });
});
