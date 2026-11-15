/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * The *purposes* of the predefined roles and the starter role templates, in the UI
 * language.
 *
 * Their **names** stay in English on purpose. The backend treats a role's name as the
 * key operators see and never overwrites it once created (`seed.ts` `reconcileRole`:
 * "the *name* is not overwritten: it is the unique key operators see"), so translating
 * it here would disagree with what the API, the audit trail and any renamed role say.
 * A purpose is explanatory prose with no such role, so it follows the locale.
 *
 * Two kinds of record, because they differ in who owns the text:
 *
 * - A **platform role** carries a stable `templateKey`, and its description is
 *   code-owned — `reconcileRole` writes the catalogue's English back on every boot.
 *   Whatever is stored is therefore always the canonical English, so a translation can
 *   simply win.
 * - A **starter template**, and the roles inside it, are seeded once (only when the
 *   store is empty) and then belong to the operator, who may rename them or rewrite
 *   their purpose. There is no key to match on, so these are matched by name, and the
 *   translation is used **only while the stored text is still the canonical English**.
 *   An operator's own wording always wins — otherwise switching language would appear
 *   to revert their edit.
 *
 * The canonical English lives in these same bundles (`t(key, { lng: 'en' })`), which is
 * what makes the "has it been edited?" test possible without the frontend importing
 * backend code. `en` is always loaded: `config.ts` bundles it statically and sets it as
 * `fallbackLng`.
 *
 * That duplication has one failure mode: reword a description in the backend and not
 * here (or the reverse) and the match silently stops firing, so every seeded template
 * and copied migration role falls back to English in every locale. It is pinned in
 * **`packages/backend/src/authz/catalogue.test.ts`** — on the backend side, because the
 * backend owns the catalogue and its `src/index.ts` deliberately exports only the router
 * and schema, so the frontend cannot import these constants. That test asserts every
 * `ROLE_TEMPLATES` / `STARTER_ROLE_TEMPLATES` description equals the `en` value here.
 */

/** The namespace the purposes live in; shared, so it is not any one page's. */
const NS = 'common';

/**
 * Minimal shape of i18next's `t`. Taken as a parameter rather than imported so these
 * stay pure functions a test can drive, and so each caller keeps its own namespace.
 */
export type Translate = (
  key: string,
  options?: Record<string, unknown>,
) => string;

/** The starter templates, by the name they are seeded with. */
const TEMPLATE_SLUGS: Readonly<Record<string, string>> = {
  Standard: 'standard',
  'DB Migration Roles': 'db-migration-roles',
};

/** The roles inside the starter templates, by the name they are seeded with. */
const TEMPLATE_ROLE_SLUGS: Readonly<Record<string, string>> = {
  'Migration Operator': 'migration-operator',
  Reviewer: 'reviewer',
  'Read only': 'read-only',
  'DB Specialist': 'db-specialist',
};

/** A translation, or null when the bundle has no such key. */
function lookup(t: Translate, key: string, lng?: string): string | null {
  const value = t(key, {
    ns: NS,
    defaultValue: '',
    ...(lng ? { lng } : {}),
  });
  return value === '' ? null : value;
}

/**
 * The purpose of a role the code owns, or its stored description when the role is the
 * operator's (no template key) or the bundle has no purpose for it.
 */
export function predefinedRolePurpose(
  t: Translate,
  role: {
    readonly templateKey?: string | null;
    readonly description?: string | null;
  },
): string | null {
  if (!role.templateKey) return role.description ?? null;
  return (
    lookup(t, `predefined.rolePurpose.${role.templateKey}`) ??
    role.description ??
    null
  );
}

/**
 * The purpose of a seeded starter template, or the stored description once the operator
 * has renamed the template or rewritten its purpose.
 */
export function starterTemplatePurpose(
  t: Translate,
  template: { readonly name: string; readonly description?: string | null },
): string | null {
  return seededPurpose(t, 'templatePurpose', TEMPLATE_SLUGS, template);
}

/**
 * The purpose of a role inside a seeded starter template, under the same
 * still-unedited rule as the template itself.
 */
export function starterTemplateRolePurpose(
  t: Translate,
  role: { readonly name: string; readonly description?: string | null },
): string | null {
  return seededPurpose(t, 'templateRolePurpose', TEMPLATE_ROLE_SLUGS, role);
}

/**
 * The purpose of a role **inside a migration**, which can be either kind.
 *
 * Migration Admin is code-owned and carries a template key (O3), so it takes the
 * platform-role path. The rest were copied out of a role template when the migration
 * was created and have no key, so they take the still-unedited path by name — which
 * also covers a role the operator created here, whose own wording is simply returned.
 */
export function migrationRolePurpose(
  t: Translate,
  role: {
    readonly name: string;
    readonly templateKey?: string | null;
    readonly description?: string | null;
  },
): string | null {
  return role.templateKey
    ? predefinedRolePurpose(t, role)
    : starterTemplateRolePurpose(t, role);
}

function seededPurpose(
  t: Translate,
  group: string,
  slugs: Readonly<Record<string, string>>,
  record: { readonly name: string; readonly description?: string | null },
): string | null {
  const stored = record.description ?? null;
  const slug = slugs[record.name];
  // Renamed, or the operator's own: nothing to match it to.
  if (!slug) return stored;

  const key = `predefined.${group}.${slug}`;
  const canonical = lookup(t, key, 'en');
  if (canonical === null) return stored;

  // Rewritten by the operator — their wording, in whatever language they chose, wins.
  if ((stored ?? '').trim() !== canonical.trim()) return stored;

  return lookup(t, key) ?? stored;
}
