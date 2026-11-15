/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';
import { CustomPermissionKindSchema } from './permissions.js';

/**
 * The API surface for role management (R4): `camelCase` request/response shapes
 * the procedures bridge to the store's `snake_case` rows, so a client can never
 * author a server-owned column (`source`, `template_key`, `created_by`, …).
 */

/** A role as the role editor sees it. */
export const RoleSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  /** `platform` roles come from the code-owned templates and cannot be edited. */
  source: z.enum(['platform', 'custom']),
  /** The predefined template this role came from, if any. */
  templateKey: z.string().nullable(),
  permissions: z.array(z.string()),
  /**
   * Held by every authenticated user without being assigned (the Users role). Nothing
   * can be granted or revoked for such a role, so the console shows who holds it as
   * "everyone" rather than as a count.
   */
  universal: z.boolean().optional(),
  /**
   * The permissions this role must keep, when an operator may add to it. Absent for a
   * role whose permission set is wholly code-owned, which is every other predefined one.
   */
  baselinePermissions: z.array(z.string()).optional(),
});
export type RoleSummary = z.infer<typeof RoleSummarySchema>;

/** One permission the role editor can offer, with its description. */
export const PermissionChoiceSchema = z.object({
  key: z.string(),
  kind: z.enum(['global', 'migration', 'engineTask']),
  description: z.string(),
  /** True for keys a migration declared itself rather than code-owned ones. */
  custom: z.boolean(),
});
export type PermissionChoice = z.infer<typeof PermissionChoiceSchema>;

/** A user who could hold a role, from the Cognito directory or the local cache. */
export const DirectoryUserSchema = z.object({
  userId: z.string(),
  email: z.string().nullable(),
  /** Whether this user has ever signed in to MAT. */
  seen: z.boolean(),
  lastSeenAt: z.string().nullable(),
});
export type DirectoryUser = z.infer<typeof DirectoryUserSchema>;

/** A member of a migration: a user and the roles they hold in it. */
export const MigrationMemberSchema = z.object({
  userId: z.string(),
  email: z.string().nullable(),
  /** True for the migration's owner, who always has full permissions (R3). */
  owner: z.boolean(),
  roles: z.array(z.object({ id: z.string(), name: z.string() })),
});
export type MigrationMember = z.infer<typeof MigrationMemberSchema>;

/**
 * A holder of a system role: platform-wide, so there is no owner notion here (R3's
 * ownership is a property of a migration).
 */
export const SystemRoleMemberSchema = z.object({
  userId: z.string(),
  email: z.string().nullable(),
  roles: z.array(z.object({ id: z.string(), name: z.string() })),
});
export type SystemRoleMember = z.infer<typeof SystemRoleMemberSchema>;

export const ListSystemRolesOutputSchema = z.object({
  roles: z.array(RoleSummarySchema),
});

export const ListSystemRoleMembersOutputSchema = z.object({
  members: z.array(SystemRoleMemberSchema),
  /**
   * Roles conferred by membership of a Cognito group (R8), reported alongside the
   * assignments rather than folded into them.
   *
   * Who is in a Cognito group is not known here — the directory read lists users,
   * not their groups — so claiming a per-user answer would be a guess. These are
   * stated as the rule they are, and they are not revocable from the console: the
   * group is where they come from, so deleting an assignment row would change
   * nothing.
   */
  groupMappings: z.array(
    z.object({
      groupName: z.string(),
      roleId: z.string(),
      roleName: z.string(),
    }),
  ),
});

export const AssignSystemRoleInputSchema = z.object({
  roleId: z.string().min(1),
  userId: z.string().min(1),
});

const MigrationIdInput = z.object({ migrationId: z.string().min(1) });

export const ListMigrationRolesInputSchema = MigrationIdInput;
export const ListMigrationRolesOutputSchema = z.object({
  roles: z.array(RoleSummarySchema),
});

export const CreateMigrationRoleInputSchema = MigrationIdInput.extend({
  name: z.string().min(1).max(120),
  description: z.string().max(500).optional(),
  permissions: z.array(z.string()).default([]),
});
export const CreateMigrationRoleOutputSchema = z.object({
  role: RoleSummarySchema,
});

export const UpdateMigrationRoleInputSchema = MigrationIdInput.extend({
  roleId: z.string().min(1),
  name: z.string().min(1).max(120).optional(),
  description: z.string().max(500).nullable().optional(),
});

export const SetMigrationRolePermissionsInputSchema = MigrationIdInput.extend({
  roleId: z.string().min(1),
  permissions: z.array(z.string()),
});

export const DeleteMigrationRoleInputSchema = MigrationIdInput.extend({
  roleId: z.string().min(1),
});

export const AssignMigrationRoleInputSchema = MigrationIdInput.extend({
  roleId: z.string().min(1),
  userId: z.string().min(1),
});

export const ListMigrationMembersInputSchema = MigrationIdInput;
export const ListMigrationMembersOutputSchema = z.object({
  members: z.array(MigrationMemberSchema),
});

export const ListDirectoryUsersInputSchema = MigrationIdInput;
export const ListDirectoryUsersOutputSchema = z.object({
  users: z.array(DirectoryUserSchema),
  /** False when the Cognito directory could not be read and only the cache is shown. */
  complete: z.boolean(),
});

export const ListPermissionChoicesInputSchema = MigrationIdInput;
export const ListPermissionChoicesOutputSchema = z.object({
  permissions: z.array(PermissionChoiceSchema),
});

export const CreateMigrationPermissionInputSchema = MigrationIdInput.extend({
  key: z.string().min(3).max(200),
  kind: CustomPermissionKindSchema,
  description: z.string().max(500).optional(),
});

export const DeleteMigrationPermissionInputSchema = MigrationIdInput.extend({
  key: z.string().min(3).max(200),
});

export const GetEffectivePermissionsInputSchema = z.object({
  migrationId: z.string().min(1).optional(),
});
export const GetEffectivePermissionsOutputSchema = z.object({
  permissions: z.array(z.string()),
});

/** `true` when the mutation changed something; a no-op is not an error. */
export const ChangedOutputSchema = z.object({ changed: z.boolean() });

// ------------------------------------------------- migration role templates

/**
 * A role inside a template. No `source` or `templateKey`: everything in a template
 * is the operator's, and nothing in it is code-owned — which is the whole
 * difference between a template role and the `platform` roles a migration is
 * seeded with.
 */
export const TemplateRoleSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  permissions: z.array(z.string()),
});
export type TemplateRole = z.infer<typeof TemplateRoleSchema>;

/** A template as the editor sees it: its identity plus the roles it would create. */
export const RoleTemplateSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  /** Exactly one template carries this; it is what the create form preselects. */
  isDefault: z.boolean(),
  roles: z.array(TemplateRoleSchema),
  updatedAt: z.string(),
});
export type RoleTemplate = z.infer<typeof RoleTemplateSchema>;

/**
 * What the create-migration dropdown needs: a name to show and which one is
 * preselected. Deliberately *not* what each template grants — choosing a template
 * is not administering one, so this read is open to whoever may create a migration
 * (the same split as `engines.listPilets` and the engines administration read).
 */
export const RoleTemplateChoiceSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  isDefault: z.boolean(),
  /** How many roles it would create, so the form can say what it is offering. */
  roleCount: z.number().int().nonnegative(),
});
export type RoleTemplateChoice = z.infer<typeof RoleTemplateChoiceSchema>;

export const ListRoleTemplatesOutputSchema = z.object({
  templates: z.array(RoleTemplateSchema),
});

export const ListRoleTemplateChoicesOutputSchema = z.object({
  templates: z.array(RoleTemplateChoiceSchema),
});

const TemplateIdInput = z.object({ templateId: z.string().min(1) });

export const CreateRoleTemplateInputSchema = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(500).optional(),
});
export const CreateRoleTemplateOutputSchema = z.object({
  template: RoleTemplateSchema,
});

export const RenameRoleTemplateInputSchema = TemplateIdInput.extend({
  name: z.string().min(1).max(120).optional(),
  description: z.string().max(500).nullable().optional(),
});

export const DuplicateRoleTemplateInputSchema = TemplateIdInput.extend({
  name: z.string().min(1).max(120),
});

export const DeleteRoleTemplateInputSchema = TemplateIdInput;
export const SetDefaultRoleTemplateInputSchema = TemplateIdInput;

export const CreateTemplateRoleInputSchema = TemplateIdInput.extend({
  name: z.string().min(1).max(120),
  description: z.string().max(500).optional(),
  permissions: z.array(z.string()).default([]),
});
export const CreateTemplateRoleOutputSchema = z.object({
  role: TemplateRoleSchema,
});

export const UpdateTemplateRoleInputSchema = TemplateIdInput.extend({
  roleId: z.string().min(1),
  name: z.string().min(1).max(120).optional(),
  description: z.string().max(500).nullable().optional(),
});

export const SetTemplateRolePermissionsInputSchema = TemplateIdInput.extend({
  roleId: z.string().min(1),
  permissions: z.array(z.string()),
});

export const DeleteTemplateRoleInputSchema = TemplateIdInput.extend({
  roleId: z.string().min(1),
});

/**
 * The permissions a template role may be given: the catalogued migration
 * permissions and the engine tasks discovered from registered engines. A
 * migration's *custom* permissions are absent by nature — a template belongs to no
 * migration, so there is none to read them from.
 */
export const ListTemplatePermissionChoicesOutputSchema = z.object({
  permissions: z.array(PermissionChoiceSchema),
});

/**
 * Replacing a system role's permissions. Only a role that declares a baseline accepts
 * this, and the baseline must be included — see `editableRoleBaseline`.
 */
export const SetSystemRolePermissionsInputSchema = z.object({
  roleId: z.string().min(1),
  permissions: z.array(z.string()),
});
