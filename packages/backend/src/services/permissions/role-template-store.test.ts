/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DefaultTemplateDeletionError,
  TemplateNameConflictError,
  TemplateRoleNameConflictError,
} from './role-template-store.js';
import { type TestPermissionStore, createTestStore } from './test-support.js';

/**
 * The storage behind migration role templates.
 *
 * Two invariants carry the feature and both are enforced by the schema rather than
 * by callers remembering: a template name is unique (it is what the create-migration
 * dropdown shows), and **at most one** template is the default (a partial unique
 * index, so a second one cannot be written even by a buggy caller).
 */

let harness: TestPermissionStore;

beforeEach(() => {
  harness = createTestStore();
});

afterEach(() => {
  harness.close();
});

describe('templates', () => {
  it('creates one and reads it back with no roles', () => {
    const created = harness.templates.createTemplate({
      name: 'Standard',
      description: 'The usual split of work',
      createdBy: 'alice',
    });

    const read = harness.templates.getTemplateWithRoles(created.id);
    expect(read).toMatchObject({
      name: 'Standard',
      description: 'The usual split of work',
      is_default: 0,
      created_by: 'alice',
      roles: [],
    });
  });

  it('refuses a duplicate name', () => {
    harness.templates.createTemplate({ name: 'Standard' });

    expect(() =>
      harness.templates.createTemplate({ name: 'Standard' }),
    ).toThrow(TemplateNameConflictError);
  });

  it('renames one, and refuses a rename onto a name in use', () => {
    const a = harness.templates.createTemplate({ name: 'Standard' });
    harness.templates.createTemplate({ name: 'Lean' });

    expect(harness.templates.updateTemplate(a.id, { name: 'Baseline' })).toBe(
      true,
    );
    expect(harness.templates.getTemplate(a.id)?.name).toBe('Baseline');
    expect(() =>
      harness.templates.updateTemplate(a.id, { name: 'Lean' }),
    ).toThrow(TemplateNameConflictError);
  });

  it('keeps at most one default, moving it on request', () => {
    const first = harness.templates.createTemplate({
      name: 'Standard',
      isDefault: true,
    });
    const second = harness.templates.createTemplate({ name: 'Lean' });

    expect(harness.templates.defaultTemplate()?.id).toBe(first.id);

    expect(harness.templates.setDefaultTemplate(second.id)).toBe(true);
    expect(harness.templates.defaultTemplate()?.id).toBe(second.id);
    expect(harness.templates.getTemplate(first.id)?.is_default).toBe(0);
    expect(harness.count('migration_role_templates')).toBe(2);
  });

  it('reports no change when the default is already the default', () => {
    const only = harness.templates.createTemplate({
      name: 'Standard',
      isDefault: true,
    });

    expect(harness.templates.setDefaultTemplate(only.id)).toBe(false);
  });

  it('cannot be tricked into two defaults by creating another default', () => {
    // The index would reject the write; the store clears the incumbent first, so
    // the caller does not have to know that.
    harness.templates.createTemplate({ name: 'Standard', isDefault: true });
    const second = harness.templates.createTemplate({
      name: 'Lean',
      isDefault: true,
    });

    expect(harness.templates.defaultTemplate()?.id).toBe(second.id);
    expect(
      harness.templates.listTemplates().filter((t) => t.is_default === 1),
    ).toHaveLength(1);
  });

  it('deletes the last template even though it is the default', () => {
    // How an operator clears the space: the starter templates are seeded again on the
    // next read, so there is a way back from a set they no longer want.
    const only = harness.templates.createTemplate({
      name: 'Standard',
      isDefault: true,
    });

    expect(harness.templates.deleteTemplate(only.id)).toBe(true);
    expect(harness.templates.countTemplates()).toBe(0);
  });

  it('refuses to delete the default, and deletes any other', () => {
    const def = harness.templates.createTemplate({
      name: 'Standard',
      isDefault: true,
    });
    const other = harness.templates.createTemplate({ name: 'Lean' });

    expect(() => harness.templates.deleteTemplate(def.id)).toThrow(
      DefaultTemplateDeletionError,
    );
    expect(harness.templates.deleteTemplate(other.id)).toBe(true);
    expect(harness.templates.deleteTemplate(other.id)).toBe(false);
  });

  it('takes its roles and their permissions with it when deleted', () => {
    const template = harness.templates.createTemplate({ name: 'Standard' });
    harness.templates.createRole({
      templateId: template.id,
      name: 'Reviewer',
      permissions: ['migration:details.view', 'migration:note.view'],
    });

    expect(harness.count('migration_role_template_permissions')).toBe(2);
    harness.templates.deleteTemplate(template.id);

    expect(harness.count('migration_role_template_roles')).toBe(0);
    expect(harness.count('migration_role_template_permissions')).toBe(0);
  });

  it('lists the default first, then by name, case-insensitively', () => {
    harness.templates.createTemplate({ name: 'zebra' });
    harness.templates.createTemplate({ name: 'Apple' });
    harness.templates.createTemplate({ name: 'Default one', isDefault: true });

    expect(harness.templates.listTemplates().map((t) => t.name)).toEqual([
      'Default one',
      'Apple',
      'zebra',
    ]);
  });
});

describe('roles inside a template', () => {
  it('creates a role with permissions and lists it', () => {
    const template = harness.templates.createTemplate({ name: 'Standard' });

    harness.templates.createRole({
      templateId: template.id,
      name: 'Operator',
      description: 'Runs the work',
      permissions: ['migration:details.view', 'mat-database:discovery'],
    });

    expect(harness.templates.listRoles(template.id)).toMatchObject([
      {
        name: 'Operator',
        description: 'Runs the work',
        // Sorted, so a template reads the same on every visit.
        permissions: ['mat-database:discovery', 'migration:details.view'],
      },
    ]);
  });

  it('refuses two roles with the same name in one template, but not across two', () => {
    const a = harness.templates.createTemplate({ name: 'Standard' });
    const b = harness.templates.createTemplate({ name: 'Lean' });

    harness.templates.createRole({ templateId: a.id, name: 'Reviewer' });

    expect(() =>
      harness.templates.createRole({ templateId: a.id, name: 'Reviewer' }),
    ).toThrow(TemplateRoleNameConflictError);
    expect(() =>
      harness.templates.createRole({ templateId: b.id, name: 'Reviewer' }),
    ).not.toThrow();
  });

  it('replaces a permission set, and reports when nothing changed', () => {
    const template = harness.templates.createTemplate({ name: 'Standard' });
    const role = harness.templates.createRole({
      templateId: template.id,
      name: 'Reviewer',
      permissions: ['migration:details.view'],
    });

    expect(
      harness.templates.setRolePermissions(role.id, [
        'migration:details.view',
        'migration:note.view',
      ]),
    ).toBe(true);
    expect(harness.templates.permissionsOfRole(role.id)).toEqual([
      'migration:details.view',
      'migration:note.view',
    ]);

    // Same set, different order and with a duplicate: not a change.
    expect(
      harness.templates.setRolePermissions(role.id, [
        'migration:note.view',
        'migration:details.view',
        'migration:note.view',
      ]),
    ).toBe(false);
  });

  it('deletes a role and its permissions, leaving the rest of the template', () => {
    const template = harness.templates.createTemplate({ name: 'Standard' });
    const reviewer = harness.templates.createRole({
      templateId: template.id,
      name: 'Reviewer',
      permissions: ['migration:details.view'],
    });
    harness.templates.createRole({
      templateId: template.id,
      name: 'Operator',
      permissions: ['migration:wave.start'],
    });

    expect(harness.templates.deleteRole(reviewer.id)).toBe(true);
    expect(harness.templates.listRoles(template.id).map((r) => r.name)).toEqual(
      ['Operator'],
    );
    expect(harness.count('migration_role_template_permissions')).toBe(1);
  });

  it('renames a role', () => {
    const template = harness.templates.createTemplate({ name: 'Standard' });
    const role = harness.templates.createRole({
      templateId: template.id,
      name: 'Reviewer',
    });

    expect(harness.templates.updateRole(role.id, { name: 'Inspector' })).toBe(
      true,
    );
    expect(harness.templates.getRole(role.id)?.name).toBe('Inspector');
  });

  it('reports false for a role that does not exist rather than throwing', () => {
    expect(harness.templates.updateRole('nope', { name: 'x' })).toBe(false);
    expect(harness.templates.setRolePermissions('nope', [])).toBe(false);
    expect(harness.templates.deleteRole('nope')).toBe(false);
  });
});

describe('duplicating', () => {
  it('copies the roles and their permissions under the new name', () => {
    const source = harness.templates.createTemplate({
      name: 'Standard',
      description: 'The usual split',
      isDefault: true,
    });
    harness.templates.createRole({
      templateId: source.id,
      name: 'Reviewer',
      permissions: ['migration:details.view', 'migration:note.view'],
    });
    harness.templates.createRole({
      templateId: source.id,
      name: 'Operator',
      permissions: ['migration:wave.start'],
    });

    const copy = harness.templates.duplicateTemplate({
      id: source.id,
      name: 'Standard (copy)',
      createdBy: 'bob',
    });

    expect(copy).toMatchObject({
      name: 'Standard (copy)',
      description: 'The usual split',
      created_by: 'bob',
    });
    expect(copy?.roles.map((r) => ({ n: r.name, p: r.permissions }))).toEqual([
      { n: 'Operator', p: ['migration:wave.start'] },
      {
        n: 'Reviewer',
        p: ['migration:details.view', 'migration:note.view'],
      },
    ]);
  });

  it('never inherits the default flag', () => {
    // A duplicate is a draft; a draft silently becoming the default for every new
    // migration would be a nasty surprise.
    const source = harness.templates.createTemplate({
      name: 'Standard',
      isDefault: true,
    });

    const copy = harness.templates.duplicateTemplate({
      id: source.id,
      name: 'Draft',
    });

    expect(copy?.is_default).toBe(0);
    expect(harness.templates.defaultTemplate()?.id).toBe(source.id);
  });

  it('leaves the original untouched when the new name is taken', () => {
    const source = harness.templates.createTemplate({ name: 'Standard' });
    harness.templates.createRole({ templateId: source.id, name: 'Reviewer' });
    harness.templates.createTemplate({ name: 'Taken' });

    expect(() =>
      harness.templates.duplicateTemplate({ id: source.id, name: 'Taken' }),
    ).toThrow(TemplateNameConflictError);
    expect(harness.templates.countTemplates()).toBe(2);
    expect(harness.templates.listRoles(source.id)).toHaveLength(1);
  });

  it('returns undefined for a template that does not exist', () => {
    expect(
      harness.templates.duplicateTemplate({ id: 'nope', name: 'x' }),
    ).toBeUndefined();
  });
});
