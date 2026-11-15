/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import {
  GLOBAL_PERMISSION_KEYS,
  MIGRATION_PERMISSION_KEYS,
} from './catalogue.js';
import {
  RESERVED_NAMESPACES,
  allEngineTasksPermission,
  engineTaskPermission,
  isReservedNamespace,
  isValidPermission,
  parsePermission,
  permissionKind,
} from './grammar.js';

describe('parsePermission', () => {
  it('splits a global key into namespace and action segments', () => {
    expect(parsePermission('platform:engine.start')).toEqual({
      key: 'platform:engine.start',
      namespace: 'platform',
      segments: ['engine', 'start'],
      kind: 'global',
      isWildcard: false,
    });
  });

  it('parses a three-segment action path', () => {
    expect(parsePermission('platform:engine.config.edit')?.segments).toEqual([
      'engine',
      'config',
      'edit',
    ]);
  });

  it('marks a trailing wildcard and keeps it as a segment', () => {
    expect(parsePermission('platform:engine.*')).toMatchObject({
      segments: ['engine', '*'],
      isWildcard: true,
    });
    expect(parsePermission('platform:*')).toMatchObject({
      segments: ['*'],
      isWildcard: true,
    });
  });

  it('derives the kind from the namespace', () => {
    expect(parsePermission('platform:workflow.view')?.kind).toBe('global');
    expect(parsePermission('migration:details.view')?.kind).toBe('migration');
    expect(parsePermission('mat-database:assessment')?.kind).toBe('engineTask');
    expect(parsePermission('mat-database:*')?.kind).toBe('engineTask');
  });

  it('rejects strings that are not permissions', () => {
    for (const invalid of [
      '',
      'platform',
      ':start',
      'platform:',
      'platform:engine..start',
      'platform:engine.',
      'platform:*.edit',
      'platform:en*gine',
      'platform:engine start',
      'platform:engine:start',
      '-engine:task',
      'engine name:task',
    ]) {
      expect(parsePermission(invalid), invalid).toBeNull();
      expect(isValidPermission(invalid), invalid).toBe(false);
    }
  });

  it('accepts every catalogued key', () => {
    for (const key of [
      ...GLOBAL_PERMISSION_KEYS,
      ...MIGRATION_PERMISSION_KEYS,
    ]) {
      expect(isValidPermission(key), key).toBe(true);
    }
  });
});

describe('permissionKind', () => {
  it('declares the kind each catalogued key belongs to', () => {
    for (const key of GLOBAL_PERMISSION_KEYS) {
      expect(permissionKind(key), key).toBe('global');
    }
    for (const key of MIGRATION_PERMISSION_KEYS) {
      expect(permissionKind(key), key).toBe('migration');
    }
  });

  it('is null for a non-permission', () => {
    expect(permissionKind('not a permission')).toBeNull();
  });
});

describe('reserved namespaces', () => {
  it('reserves exactly the two platform namespaces', () => {
    expect([...RESERVED_NAMESPACES]).toEqual(['platform', 'migration']);
    expect(isReservedNamespace('platform')).toBe(true);
    expect(isReservedNamespace('migration')).toBe(true);
  });

  it('does not reserve an engine name', () => {
    expect(isReservedNamespace('mat-database')).toBe(false);
    // Case matters: an engine called `Platform` is a different namespace, and
    // the check is only ever used to reject the exact reserved words.
    expect(isReservedNamespace('Platform')).toBe(false);
  });

  it('never lets a catalogued key sit outside a reserved namespace', () => {
    for (const key of [
      ...GLOBAL_PERMISSION_KEYS,
      ...MIGRATION_PERMISSION_KEYS,
    ]) {
      const parsed = parsePermission(key);
      expect(isReservedNamespace(parsed!.namespace), key).toBe(true);
    }
  });
});

describe('engine task permissions', () => {
  it('builds the <engine>:<task> form R5 mandates', () => {
    expect(engineTaskPermission('mat-database', 'assessment')).toBe(
      'mat-database:assessment',
    );
    expect(allEngineTasksPermission('mat-database')).toBe('mat-database:*');
  });

  it('produces valid engine-task permissions', () => {
    const key = engineTaskPermission('mat-database', 'discovery');
    expect(permissionKind(key)).toBe('engineTask');
  });
});
