/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';

import {
  migrationRolePurpose,
  predefinedRolePurpose,
  starterTemplatePurpose,
  starterTemplateRolePurpose,
  type Translate,
} from './predefined-copy';
import commonEn from './locales/en/common.json';
import commonDe from './locales/de/common.json';
import commonEs from './locales/es/common.json';
import commonJa from './locales/ja/common.json';
import commonKo from './locales/ko/common.json';
import commonZhCn from './locales/zh-CN/common.json';
import commonZhTw from './locales/zh-TW/common.json';

/**
 * A stand-in for i18next's `t` over the real `common` bundles: resolves against `de`
 * unless the caller asks for `lng: 'en'`, which is exactly the behaviour the
 * still-unedited check depends on.
 */
const bundles: Record<string, unknown> = { en: commonEn, de: commonDe };

const translate =
  (active: string): Translate =>
  (key, options) => {
    const lng = (options?.lng as string | undefined) ?? active;
    const value = key
      .split('.')
      .reduce<unknown>(
        (node, part) =>
          node && typeof node === 'object'
            ? (node as Record<string, unknown>)[part]
            : undefined,
        bundles[lng],
      );
    return typeof value === 'string'
      ? value
      : ((options?.defaultValue as string | undefined) ?? key);
  };

const de = translate('de');
const en = translate('en');

/** Every locale that must carry a translation of the purposes. */
const TRANSLATED_LOCALES = [
  ['de', commonDe],
  ['es', commonEs],
  ['ja', commonJa],
  ['ko', commonKo],
  ['zh-CN', commonZhCn],
  ['zh-TW', commonZhTw],
] as const;

/** What the backend stores for these records, i.e. the canonical English. */
const CANONICAL = commonEn.predefined;

describe('predefinedRolePurpose', () => {
  it('translates a code-owned role by its template key', () => {
    expect(
      predefinedRolePurpose(de, {
        templateKey: 'workflow-manager',
        description: CANONICAL.rolePurpose['workflow-manager'],
      }),
    ).toBe(commonDe.predefined.rolePurpose['workflow-manager']);
  });

  it('translates even when the stored description has drifted, because it is code-owned', () => {
    // `reconcileRole` rewrites the description from the catalogue on every boot, so a
    // stale value is a transient the UI should not propagate.
    expect(
      predefinedRolePurpose(de, {
        templateKey: 'users',
        description: 'something a previous release stored',
      }),
    ).toBe(commonDe.predefined.rolePurpose.users);
  });

  it('keeps the stored description for a role the operator created', () => {
    expect(
      predefinedRolePurpose(de, {
        templateKey: null,
        description: 'Our own reviewer role',
      }),
    ).toBe('Our own reviewer role');
  });

  it('falls back to the stored description when the bundle has no purpose for the key', () => {
    expect(
      predefinedRolePurpose(de, {
        templateKey: 'some-future-role',
        description: 'Added in a later release',
      }),
    ).toBe('Added in a later release');
  });

  it('returns null rather than a key when there is nothing to show', () => {
    expect(
      predefinedRolePurpose(de, { templateKey: null, description: null }),
    ).toBeNull();
  });

  it('is a no-op in English', () => {
    const description = CANONICAL.rolePurpose['report-manager'];
    expect(
      predefinedRolePurpose(en, { templateKey: 'report-manager', description }),
    ).toBe(description);
  });
});

describe('starterTemplatePurpose', () => {
  it('translates a seeded template that still carries its seeded purpose', () => {
    expect(
      starterTemplatePurpose(de, {
        name: 'Standard',
        description: CANONICAL.templatePurpose.standard,
      }),
    ).toBe(commonDe.predefined.templatePurpose.standard);
  });

  it('keeps the operator’s wording once they have rewritten the purpose', () => {
    expect(
      starterTemplatePurpose(de, {
        name: 'Standard',
        description: 'How our team actually splits the work',
      }),
    ).toBe('How our team actually splits the work');
  });

  it('ignores surrounding whitespace when deciding whether it was edited', () => {
    expect(
      starterTemplatePurpose(de, {
        name: 'DB Migration Roles',
        description: `  ${CANONICAL.templatePurpose['db-migration-roles']}\n`,
      }),
    ).toBe(commonDe.predefined.templatePurpose['db-migration-roles']);
  });

  it('keeps the stored purpose once the template has been renamed', () => {
    // Renaming makes it theirs, and there is no key left to match it to.
    expect(
      starterTemplatePurpose(de, {
        name: 'Standard (ours)',
        description: CANONICAL.templatePurpose.standard,
      }),
    ).toBe(CANONICAL.templatePurpose.standard);
  });

  it('returns null for a template with no purpose at all', () => {
    expect(
      starterTemplatePurpose(de, { name: 'Standard', description: null }),
    ).toBeNull();
  });
});

describe('starterTemplateRolePurpose', () => {
  it.each([
    ['Migration Operator', 'migration-operator'],
    ['Reviewer', 'reviewer'],
    ['Read only', 'read-only'],
    ['DB Specialist', 'db-specialist'],
  ] as const)('translates the seeded %s role', (name, slug) => {
    expect(
      starterTemplateRolePurpose(de, {
        name,
        description: CANONICAL.templateRolePurpose[slug],
      }),
    ).toBe(commonDe.predefined.templateRolePurpose[slug]);
  });

  it('keeps the operator’s wording once they have rewritten it', () => {
    expect(
      starterTemplateRolePurpose(de, {
        name: 'Reviewer',
        description: 'Signs off on the data checks only',
      }),
    ).toBe('Signs off on the data checks only');
  });

  it('keeps the stored purpose for a role the operator added', () => {
    expect(
      starterTemplateRolePurpose(de, {
        name: 'Network Lead',
        description: 'Owns the connectivity cutover',
      }),
    ).toBe('Owns the connectivity cutover');
  });
});

describe('migrationRolePurpose', () => {
  it('translates Migration Admin, which is the one code-owned role in a migration', () => {
    expect(
      migrationRolePurpose(de, {
        name: 'Migration Admin',
        templateKey: 'migration-admin',
        description: CANONICAL.rolePurpose['migration-admin'],
      }),
    ).toBe(commonDe.predefined.rolePurpose['migration-admin']);
  });

  it('translates a role copied out of a starter template, which carries no key', () => {
    expect(
      migrationRolePurpose(de, {
        name: 'Migration Operator',
        templateKey: null,
        description: CANONICAL.templateRolePurpose['migration-operator'],
      }),
    ).toBe(commonDe.predefined.templateRolePurpose['migration-operator']);
  });

  it('keeps the wording of a role created in this migration', () => {
    expect(
      migrationRolePurpose(de, {
        name: 'Cutover Lead',
        templateKey: null,
        description: 'Runs the cutover window',
      }),
    ).toBe('Runs the cutover window');
  });

  it('keeps the operator’s wording on a copied role they have rewritten', () => {
    expect(
      migrationRolePurpose(de, {
        name: 'Reviewer',
        templateKey: null,
        description: 'Reviews the data checks for this migration only',
      }),
    ).toBe('Reviews the data checks for this migration only');
  });

  it('returns null when a role has no purpose, so the table can show its own dash', () => {
    expect(
      migrationRolePurpose(de, {
        name: 'Cutover Lead',
        templateKey: null,
        description: null,
      }),
    ).toBeNull();
  });
});

describe('the English bundle', () => {
  // The still-unedited check compares the stored description against the `en` value, so
  // the two must agree exactly. Keep this list in step with `catalogue.ts` — if a
  // description is reworded there without updating `en`, every locale silently stops
  // translating that row, which is the one failure mode this design has.
  it('has an entry for every slug the lookup can ask for', () => {
    expect(Object.keys(CANONICAL.rolePurpose).sort()).toStrictEqual([
      // migration scope: shown in every migration's Access tab
      'migration-admin',
      // system scope: shown on Admin → System → Roles
      'migration-manager',
      'report-manager',
      'system-admin',
      'users',
      'workflow-manager',
    ]);
    expect(Object.keys(CANONICAL.templatePurpose).sort()).toStrictEqual([
      'db-migration-roles',
      'standard',
    ]);
    expect(Object.keys(CANONICAL.templateRolePurpose).sort()).toStrictEqual([
      'db-specialist',
      'migration-operator',
      'read-only',
      'reviewer',
    ]);
  });

  // Every shipped locale, not just the one this file happens to drive `t` with: a
  // bundle missing a `predefined.*` entry, or left on the English text, shows the
  // purpose in English to those users and is exactly what this is here to catch.
  it.each(TRANSLATED_LOCALES)(
    'is translated in %s, with no entry left in English',
    (_name, bundle) => {
      for (const group of [
        'rolePurpose',
        'templatePurpose',
        'templateRolePurpose',
      ] as const) {
        const translated = bundle.predefined[group] as Record<
          string,
          string | undefined
        >;
        for (const [slug, english] of Object.entries(CANONICAL[group])) {
          expect(translated[slug], `${group}.${slug} is missing`).toBeTruthy();
          expect(
            translated[slug],
            `${group}.${slug} is still the English text`,
          ).not.toBe(english);
        }
        // And nothing extra, or the lookup would silently ignore it.
        expect(Object.keys(translated).sort()).toStrictEqual(
          Object.keys(CANONICAL[group]).sort(),
        );
      }
    },
  );
});
