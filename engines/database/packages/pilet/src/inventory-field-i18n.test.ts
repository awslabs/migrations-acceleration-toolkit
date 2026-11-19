/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Guards that every inventory field definition has a label and a description in
 * every shipped locale. A missing key is invisible at build time and surfaces in
 * the UI as the raw key path ("fields.sqlserver.trustWorthyOn.label") sitting
 * where a field label should be — on the Review Inventory table and the edit
 * modal, which is exactly where someone is trying to read their inventory.
 *
 * The translated bundles are read as files rather than imported: only the `en`
 * bundle is part of the TypeScript build, the rest are loaded at runtime from
 * `locales/`.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, it, expect } from 'vitest';

import { FIELDS, SQLSERVER_FIELDS, type FieldDef } from './inventory-fields';
import enTranslations from './i18n/locales/en/engine-database.json';

const HERE = dirname(fileURLToPath(import.meta.url));

/** Locales shipped alongside `en`. */
const TRANSLATED_LOCALES = ['de', 'es', 'ja', 'ko', 'zh-CN', 'zh-TW'];

function bundle(locale: string): Record<string, unknown> {
  if (locale === 'en') {
    return enTranslations as unknown as Record<string, unknown>;
  }
  const path = join(HERE, `../locales/${locale}/engine-database.json`);
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
}

/** Resolve a dotted i18n key path to its string value, or undefined. */
function lookup(tree: Record<string, unknown>, keyPath: string): unknown {
  return keyPath
    .split('.')
    .reduce<unknown>(
      (node, part) =>
        node != null && typeof node === 'object'
          ? (node as Record<string, unknown>)[part]
          : undefined,
      tree,
    );
}

/** Every field key appearing in either engine's field set, deduped by key. */
const ALL_FIELDS: FieldDef[] = Array.from(
  new Map(
    [...FIELDS, ...SQLSERVER_FIELDS].map((f) => [f.key as string, f]),
  ).values(),
);

describe('inventory field i18n coverage', () => {
  it('has fields to check', () => {
    // Guards against the lists becoming empty and the suite passing vacuously.
    expect(ALL_FIELDS.length).toBeGreaterThan(50);
  });

  for (const locale of ['en', ...TRANSLATED_LOCALES]) {
    it(`resolves every field label and description in ${locale}`, () => {
      const tree = bundle(locale);
      const missing: string[] = [];

      for (const field of ALL_FIELDS) {
        for (const keyPath of [field.labelKey, field.descriptionKey]) {
          if (keyPath == null) continue;
          const value = lookup(tree, keyPath);
          if (typeof value !== 'string' || value.trim() === '') {
            missing.push(`${field.key as string} → ${keyPath}`);
          }
        }
      }

      expect(missing).toEqual([]);
    });
  }

  // The six SQL Server feature flags that the engine parses and the assessment
  // reads, but that had no UI control until they were given one.
  it.each([
    'nonStandardExtendedProc',
    'tsqlEndpoints',
    'bufferPoolExtension',
    'trustWorthyOn',
    'serverSideTrigger',
    'policyBasedManagement',
  ])('exposes %s as a SQL Server field', (key) => {
    const field = SQLSERVER_FIELDS.find((f) => (f.key as string) === key);
    expect(field).toBeDefined();
    expect(field?.type).toBe('boolean');
  });
});
