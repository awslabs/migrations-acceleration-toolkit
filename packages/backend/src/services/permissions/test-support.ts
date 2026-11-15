/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type BetterSqlite3 from 'better-sqlite3';
import type { RoleRow } from '../../schema/permissions.js';
import { openPermissionDatabase } from './db.js';
import { PermissionStore } from './permission-store.js';
import { RoleTemplateStore } from './role-template-store.js';

/** A migration id used by the store tests that only need "some migration". */
export const MIGRATION = 'mig-1';
/** A second one, for the "cannot see another migration" cases. */
export const OTHER_MIGRATION = 'mig-2';
export const ALICE = 'alice';
export const BOB = 'bob';

export interface TestPermissionStore {
  db: BetterSqlite3.Database;
  store: PermissionStore;
  /** The migration-role-template store, on the same database. */
  templates: RoleTemplateStore;
  /** A custom role in `MIGRATION` (or the given migration) granting `permissions`. */
  migrationRole: (
    name: string,
    permissions: readonly string[],
    migrationId?: string,
  ) => RoleRow;
  /** A system role granting `permissions`. */
  systemRole: (name: string, permissions: readonly string[]) => RoleRow;
  /** Row counts, for asserting cascades. */
  count: (table: string) => number;
  close: () => void;
}

/**
 * A fresh in-memory permission database per test, injected into the store by
 * constructor (no `vi.mock`), closed by the returned `close`. The two role
 * helpers cover the shapes every suite needs.
 */
export function createTestStore(): TestPermissionStore {
  const db = openPermissionDatabase(':memory:');
  const store = new PermissionStore(db);
  const templates = new RoleTemplateStore(db);

  const migrationRole = (
    name: string,
    permissions: readonly string[],
    migrationId = MIGRATION,
  ): RoleRow =>
    store.createRole({
      name,
      scope: 'migration',
      migrationId,
      source: 'custom',
      permissions,
    });

  const systemRole = (name: string, permissions: readonly string[]): RoleRow =>
    store.createRole({
      name,
      scope: 'system',
      source: 'platform',
      permissions,
    });

  const count = (table: string): number =>
    (db.prepare(`SELECT COUNT(*) c FROM ${table}`).get() as { c: number }).c;

  return {
    db,
    store,
    templates,
    migrationRole,
    systemRole,
    count,
    close: () => db.close(),
  };
}
