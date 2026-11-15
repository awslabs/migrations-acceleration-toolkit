/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import {
  GLOBAL_PERMISSION_KEYS,
  MIGRATION_PERMISSION_KEYS,
} from './catalogue.js';
import { matches, permissionGrants } from './match.js';

const granted = (...keys: string[]) => new Set(keys);

describe('permissionGrants — exact keys', () => {
  it('grants the identical key', () => {
    expect(
      permissionGrants('platform:engine.start', 'platform:engine.start'),
    ).toBe(true);
  });

  it('does not grant a sibling action', () => {
    expect(
      permissionGrants('platform:engine.start', 'platform:engine.stop'),
    ).toBe(false);
  });

  it('does not grant across namespaces', () => {
    expect(
      permissionGrants('migration:details.view', 'platform:migration.viewAll'),
    ).toBe(false);
  });
});

describe('permissionGrants — trailing wildcards', () => {
  it('grants every action below the wildcard, at any depth', () => {
    expect(permissionGrants('platform:engine.*', 'platform:engine.start')).toBe(
      true,
    );
    expect(
      permissionGrants('platform:engine.*', 'platform:engine.config.edit'),
    ).toBe(true);
  });

  it('is separator-aware: engine.* never grants engineer.start', () => {
    expect(
      permissionGrants('platform:engine.*', 'platform:engineer.start'),
    ).toBe(false);
    expect(
      permissionGrants('platform:engine.*', 'platform:engines.start'),
    ).toBe(false);
  });

  it('does not grant a sibling domain', () => {
    expect(
      permissionGrants('platform:engine.*', 'platform:workflow.create'),
    ).toBe(false);
  });

  it('does not grant the bare prefix itself', () => {
    // `platform:engine` is not a permission we issue, and a wildcard means
    // "everything under this", so it must not resolve to the prefix.
    expect(permissionGrants('platform:engine.*', 'platform:engine')).toBe(
      false,
    );
  });

  it('grants a narrower wildcard', () => {
    expect(permissionGrants('platform:*', 'platform:engine.*')).toBe(true);
    expect(
      permissionGrants('platform:engine.*', 'platform:engine.config.*'),
    ).toBe(true);
  });

  it('is not granted by a narrower wildcard', () => {
    expect(permissionGrants('platform:engine.*', 'platform:*')).toBe(false);
    expect(
      permissionGrants('platform:engine.config.*', 'platform:engine.start'),
    ).toBe(false);
  });

  it('treats a mid-path wildcard as no permission at all', () => {
    expect(permissionGrants('platform:*.edit', 'platform:engine.edit')).toBe(
      false,
    );
  });
});

describe('permissionGrants — namespace wildcards', () => {
  it('platform:* grants every global key', () => {
    for (const key of GLOBAL_PERMISSION_KEYS) {
      expect(permissionGrants('platform:*', key), key).toBe(true);
    }
  });

  it('platform:* grants no migration-scoped key', () => {
    // System Admin's authority over every migration is applied when the
    // effective set is computed, not by the matcher.
    for (const key of MIGRATION_PERMISSION_KEYS) {
      expect(permissionGrants('platform:*', key), key).toBe(false);
    }
  });

  it('platform:* grants no engine task', () => {
    expect(permissionGrants('platform:*', 'mat-database:assessment')).toBe(
      false,
    );
  });

  it('migration:* grants every migration-scoped key', () => {
    for (const key of MIGRATION_PERMISSION_KEYS) {
      expect(permissionGrants('migration:*', key), key).toBe(true);
    }
  });

  it('migration:* grants no global key', () => {
    for (const key of GLOBAL_PERMISSION_KEYS) {
      expect(permissionGrants('migration:*', key), key).toBe(false);
    }
  });
});

describe('permissionGrants — engine tasks (R5)', () => {
  it('grants the exact task', () => {
    expect(
      permissionGrants('mat-database:assessment', 'mat-database:assessment'),
    ).toBe(true);
  });

  it('does not grant a different task of the same engine', () => {
    expect(
      permissionGrants('mat-database:assessment', 'mat-database:discovery'),
    ).toBe(false);
  });

  it('<engine>:* grants every task of that engine', () => {
    expect(permissionGrants('mat-database:*', 'mat-database:assessment')).toBe(
      true,
    );
    expect(permissionGrants('mat-database:*', 'mat-database:discovery')).toBe(
      true,
    );
  });

  it('<engine>:* does not leak across engines', () => {
    expect(permissionGrants('mat-database:*', 'mat-core:assessment')).toBe(
      false,
    );
    expect(
      permissionGrants('mat-database:*', 'mat-database-2:assessment'),
    ).toBe(false);
  });

  it('migration:* grants engine tasks, because they are migration-level (R4/R5)', () => {
    // Migration Admin holds `migration:*` and R4 says it may perform every
    // action in the migration — engine tasks included.
    expect(permissionGrants('migration:*', 'mat-database:assessment')).toBe(
      true,
    );
    expect(permissionGrants('migration:*', 'mat-core:anything')).toBe(true);
  });

  it('a narrower migration wildcard grants no engine task', () => {
    expect(
      permissionGrants('migration:role.*', 'mat-database:assessment'),
    ).toBe(false);
    expect(
      permissionGrants('migration:details.view', 'mat-database:assessment'),
    ).toBe(false);
  });
});

describe('permissionGrants — malformed input', () => {
  it('never grants when either side is not a permission', () => {
    expect(permissionGrants('platform', 'platform:engine.start')).toBe(false);
    expect(permissionGrants('platform:engine.start', 'engine.start')).toBe(
      false,
    );
    expect(permissionGrants('', '')).toBe(false);
  });
});

describe('matches', () => {
  it('is the union of the granted set', () => {
    const set = granted('platform:workflow.*', 'migration:details.view');
    expect(matches(set, 'platform:workflow.delete')).toBe(true);
    expect(matches(set, 'migration:details.view')).toBe(true);
    expect(matches(set, 'migration:details.edit')).toBe(false);
    expect(matches(set, 'platform:engine.start')).toBe(false);
  });

  it('is false for an empty set — a user with no roles can do nothing', () => {
    expect(matches(new Set(), 'platform:engine.view')).toBe(false);
    expect(matches(new Set(), 'migration:details.view')).toBe(false);
    expect(matches(new Set(), 'mat-database:assessment')).toBe(false);
  });

  it('ignores unparseable entries rather than throwing', () => {
    expect(
      matches(granted('nonsense', 'platform:engine.*'), 'platform:engine.stop'),
    ).toBe(true);
    expect(matches(granted('nonsense'), 'platform:engine.stop')).toBe(false);
  });
});
