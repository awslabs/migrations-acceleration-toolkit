/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { TRPCError } from '@trpc/server';
import { publicProcedure } from '../../init.js';
import {
  AssignMigrationRoleInputSchema,
  AssignSystemRoleInputSchema,
  ChangedOutputSchema,
  CreateMigrationPermissionInputSchema,
  CreateMigrationRoleInputSchema,
  CreateMigrationRoleOutputSchema,
  DeleteMigrationPermissionInputSchema,
  DeleteMigrationRoleInputSchema,
  GetEffectivePermissionsInputSchema,
  GetEffectivePermissionsOutputSchema,
  ListDirectoryUsersInputSchema,
  ListDirectoryUsersOutputSchema,
  ListMigrationMembersInputSchema,
  ListMigrationMembersOutputSchema,
  ListMigrationRolesInputSchema,
  ListMigrationRolesOutputSchema,
  ListPermissionChoicesInputSchema,
  ListPermissionChoicesOutputSchema,
  ListSystemRoleMembersOutputSchema,
  ListSystemRolesOutputSchema,
  type PermissionChoice,
  type RoleSummary,
  SetMigrationRolePermissionsInputSchema,
  SetSystemRolePermissionsInputSchema,
  UpdateMigrationRoleInputSchema,
} from '../../schema/permission-api.js';
import {
  PermissionStoreStatusSchema,
  type RoleWithPermissions,
} from '../../schema/permissions.js';
import {
  RoleNameConflictError,
  getPermissionStore,
} from '../../services/permissions/permission-store.js';
import { permissionStoreStatus } from '../../services/permissions/db.js';
import { listDirectoryUsers } from '../../services/permissions/user-directory.js';
import { requireAccessibleMigration } from '../../services/migration-guard.js';
import { ensureMigrationRoles } from '../../authz/seed.js';
import { effectivePermissions, resolvePrincipal } from '../../authz/decide.js';
import {
  GLOBAL_PERMISSIONS,
  MIGRATION_PERMISSIONS,
  editableRoleBaseline,
  expandMigrationPermissions,
  isUniversalRole,
} from '../../authz/catalogue.js';
import { engineTaskChoices } from '../../authz/engine-tasks.js';
import { taskManager } from '../task-definitions/task-definitions.js';

/**
 * Role management inside a migration (R4): its roles, what they grant, who holds
 * them, and the custom permissions it declares.
 *
 * Every procedure here is gated by the central policy table — `migration:role.manage`,
 * `migration:role.assign` or `migration:permission.manage`, resolved against the
 * `migrationId` in the input — so the checks are not restated in the resolvers.
 * What the resolvers do add is the *shape* rules the model cannot express as a
 * permission:
 *
 * - a role's `source`, `template_key` and `created_by` are server-owned, so the
 *   API never accepts them;
 * - a `platform` role (one copied from a code-owned template, e.g. Migration
 *   Admin) may not be renamed, re-permissioned or deleted, because the boot
 *   reconciliation would overwrite the change anyway;
 * - a role belonging to another migration is invisible here, so a role id from
 *   one migration cannot be operated on through another's endpoint.
 */

const store = () => getPermissionStore();

function toSummary(role: RoleWithPermissions): RoleSummary {
  const baseline = editableRoleBaseline(role);
  return {
    id: role.id,
    name: role.name,
    description: role.description,
    source: role.source,
    templateKey: role.template_key,
    permissions: role.permissions,
    // Both derived from the role's template rather than stored, so a release that makes
    // a role universal or editable needs no data migration.
    ...(isUniversalRole(role) ? { universal: true } : {}),
    ...(baseline ? { baselinePermissions: [...baseline] } : {}),
  };
}

/**
 * The role, or `NOT_FOUND` when it does not belong to this migration. Prevents a
 * role id from one migration being edited through another migration's endpoint,
 * which the permission check alone would allow for someone who administers both.
 */
function requireMigrationRole(
  migrationId: string,
  roleId: string,
): RoleWithPermissions {
  const role = store().getRole(roleId);
  if (
    !role ||
    role.scope !== 'migration' ||
    role.migration_id !== migrationId
  ) {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: `Role ${roleId} not found in migration ${migrationId}`,
    });
  }
  return role;
}

/**
 * The system role, or `NOT_FOUND`. Stops a migration role's id being assigned
 * through the platform-wide endpoint, which would grant it to a user in a migration
 * the caller may know nothing about.
 */
function requireSystemRole(roleId: string): RoleWithPermissions {
  const role = store().getRole(roleId);
  if (!role || role.scope !== 'system') {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: `System role ${roleId} not found`,
    });
  }
  return role;
}

function assertEditable(role: RoleWithPermissions): void {
  if (role.source !== 'platform') return;
  throw new TRPCError({
    code: 'BAD_REQUEST',
    message:
      `"${role.name}" is a predefined role; its permissions are defined in code ` +
      `and are reconciled on every boot. Create a custom role instead.`,
  });
}

/**
 * Whether the permission store is readable, so the console can say *why* it is
 * refusing rather than leaving a user to read "you do not have access" as the
 * answer (design §7.4).
 *
 * Never fails, and deliberately `public`: an unreadable store makes every gated
 * procedure refuse, so a gated status read would be unanswerable exactly when it
 * matters. It reports availability, the failure reason and the database path —
 * nothing about who holds what.
 */
export const getStoreStatus = publicProcedure
  .output(PermissionStoreStatusSchema)
  .query(() => permissionStoreStatus());

/**
 * The predefined system roles and what they grant (R8).
 *
 * Read-only on purpose: these four are code-owned templates reconciled on every
 * boot (O1), so an edit here would be overwritten. What the console *can* change is
 * who holds them — `assignSystemRole` / `revokeSystemRole` below.
 */
export const listSystemRoles = publicProcedure
  .output(ListSystemRolesOutputSchema)
  .query(() => ({
    roles: store().listRoles({ scope: 'system' }).map(toSummary),
  }));

/** Who holds a system role, plus the group mappings that also confer one. */
export const listSystemRoleMembers = publicProcedure
  .output(ListSystemRoleMembersOutputSchema)
  .query(() => {
    const roleNames = new Map(
      store()
        .listRoles({ scope: 'system' })
        .map((role) => [role.id, role.name] as const),
    );
    const emails = new Map(
      store()
        .listUsers()
        .map((user) => [user.user_id, user.email] as const),
    );

    const byUser = new Map<string, { id: string; name: string }[]>();
    // `migrationId: null` is the system scope, so migration assignments — which
    // belong to that migration's own members list — are not mixed in here.
    for (const assignment of store().listAssignments({ migrationId: null })) {
      const name = roleNames.get(assignment.role_id);
      if (!name) continue;
      const roles = byUser.get(assignment.user_id) ?? [];
      roles.push({ id: assignment.role_id, name });
      byUser.set(assignment.user_id, roles);
    }

    return {
      members: [...byUser.entries()]
        .map(([userId, roles]) => ({
          userId,
          email: emails.get(userId) ?? null,
          roles,
        }))
        .sort((a, b) => a.userId.localeCompare(b.userId)),
      groupMappings: store()
        .listGroupRoleMappings()
        .flatMap((mapping) => {
          const roleName = roleNames.get(mapping.role_id);
          return roleName
            ? [
                {
                  groupName: mapping.group_name,
                  roleId: mapping.role_id,
                  roleName,
                },
              ]
            : [];
        }),
    };
  });

/** Users a system role could be granted to. */
export const listSystemUsers = publicProcedure
  .output(ListDirectoryUsersOutputSchema)
  .query(() => listDirectoryUsers());

/**
 * A role everyone already holds cannot be granted or revoked: membership is not a fact
 * anyone can change. Refused rather than silently ignored, so a caller is not left
 * believing they removed someone's access.
 */
function assertAssignable(role: RoleWithPermissions): void {
  if (!isUniversalRole(role)) return;
  throw new TRPCError({
    code: 'BAD_REQUEST',
    message:
      `"${role.name}" is held by every signed-in user, so it cannot be granted or ` +
      `revoked. Change what it grants instead.`,
  });
}

export const assignSystemRole = publicProcedure
  .input(AssignSystemRoleInputSchema)
  .output(ChangedOutputSchema)
  .mutation(({ input, ctx }) => {
    const role = requireSystemRole(input.roleId);
    assertAssignable(role);

    // The directory is where a user id comes from, so record them as seen: the
    // members list can then show an email for someone who has never signed in.
    return {
      changed: store().assignUserRole({
        userId: input.userId,
        roleId: role.id,
        assignedBy: ctx.authenticatedUser?.username,
      }),
    };
  });

export const revokeSystemRole = publicProcedure
  .input(AssignSystemRoleInputSchema)
  .output(ChangedOutputSchema)
  .mutation(({ input }) => {
    const role = requireSystemRole(input.roleId);
    assertAssignable(role);

    return {
      changed: store().revokeUserRole({
        userId: input.userId,
        roleId: role.id,
      }),
    };
  });

/**
 * Replace what a system role grants.
 *
 * Only roles that declare a baseline accept this — in practice the Users role, which is
 * a floor an operator may build on. Every other predefined role has its permission set
 * replaced from code on each boot, so an edit would be undone by the next deployment;
 * saying so is better than accepting a change that quietly disappears.
 *
 * The baseline itself cannot be dropped. Refused with the missing keys named, rather
 * than silently re-added, so the caller knows what happened.
 */
export const setSystemRolePermissions = publicProcedure
  .input(SetSystemRolePermissionsInputSchema)
  .output(ChangedOutputSchema)
  .mutation(({ input, ctx }) => {
    const role = requireSystemRole(input.roleId);
    const baseline = editableRoleBaseline(role);

    if (!baseline) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message:
          `"${role.name}" is a predefined role; its permissions are defined in code ` +
          `and are reconciled on every boot. Create a custom role instead.`,
      });
    }

    const requested = new Set(input.permissions);
    const dropped = baseline.filter((key) => !requested.has(key));
    if (dropped.length > 0) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message:
          `"${role.name}" must keep ${dropped.join(', ')} — these are what every ` +
          `signed-in user needs. Add permissions to it, or remove the ones you added.`,
      });
    }

    try {
      return {
        changed: store().setRolePermissions(
          role.id,
          [...requested],
          ctx.authenticatedUser?.username,
        ),
      };
    } catch (err) {
      throw asTrpcError(err);
    }
  });

/** The caller's own effective permissions, for the UI to gate itself with. */
export const getEffectivePermissions = publicProcedure
  .input(GetEffectivePermissionsInputSchema)
  .output(GetEffectivePermissionsOutputSchema)
  .query(async ({ input, ctx }) => {
    const principal = resolvePrincipal(ctx);
    const permissions = await effectivePermissions(
      principal,
      input.migrationId,
    );
    // Concrete keys, like users.getCurrentUser: the caller tests membership and
    // the wildcard rule stays implemented once, on this side.
    return { permissions: expandMigrationPermissions(permissions) };
  });

export const listMigrationRoles = publicProcedure
  .input(ListMigrationRolesInputSchema)
  .output(ListMigrationRolesOutputSchema)
  .query(async ({ input, ctx }) => {
    // A migration created before this stage — or one whose seeding failed — gets
    // its predefined roles here, so the editor is never empty for a real migration.
    const migration = await requireAccessibleMigration(
      input.migrationId,
      ctx.authenticatedUser,
      ctx,
    );
    ensureMigrationRoles(migration.id, migration.createdBy);

    return {
      roles: store()
        .listRoles({ scope: 'migration', migrationId: input.migrationId })
        .map(toSummary),
    };
  });

export const createMigrationRole = publicProcedure
  .input(CreateMigrationRoleInputSchema)
  .output(CreateMigrationRoleOutputSchema)
  .mutation(async ({ input, ctx }) => {
    await requireAccessibleMigration(
      input.migrationId,
      ctx.authenticatedUser,
      ctx,
    );

    try {
      const role = store().createRole({
        name: input.name,
        description: input.description,
        scope: 'migration',
        migrationId: input.migrationId,
        // Server-owned: a role created through the API is always custom.
        source: 'custom',
        permissions: input.permissions,
        createdBy: ctx.authenticatedUser?.username,
      });
      return {
        role: toSummary({ ...role, permissions: [...input.permissions] }),
      };
    } catch (err) {
      throw asTrpcError(err);
    }
  });

export const updateMigrationRole = publicProcedure
  .input(UpdateMigrationRoleInputSchema)
  .output(ChangedOutputSchema)
  .mutation(async ({ input, ctx }) => {
    await requireAccessibleMigration(
      input.migrationId,
      ctx.authenticatedUser,
      ctx,
    );
    const role = requireMigrationRole(input.migrationId, input.roleId);
    assertEditable(role);

    try {
      return {
        changed: store().updateRole(role.id, {
          name: input.name,
          description: input.description,
        }),
      };
    } catch (err) {
      throw asTrpcError(err);
    }
  });

export const setMigrationRolePermissions = publicProcedure
  .input(SetMigrationRolePermissionsInputSchema)
  .output(ChangedOutputSchema)
  .mutation(async ({ input, ctx }) => {
    await requireAccessibleMigration(
      input.migrationId,
      ctx.authenticatedUser,
      ctx,
    );
    const role = requireMigrationRole(input.migrationId, input.roleId);
    assertEditable(role);

    try {
      return {
        changed: store().setRolePermissions(
          role.id,
          input.permissions,
          ctx.authenticatedUser?.username,
        ),
      };
    } catch (err) {
      throw asTrpcError(err);
    }
  });

export const deleteMigrationRole = publicProcedure
  .input(DeleteMigrationRoleInputSchema)
  .output(ChangedOutputSchema)
  .mutation(async ({ input, ctx }) => {
    await requireAccessibleMigration(
      input.migrationId,
      ctx.authenticatedUser,
      ctx,
    );
    const role = requireMigrationRole(input.migrationId, input.roleId);
    assertEditable(role);

    // Assignments and grants go with it via ON DELETE CASCADE.
    return { changed: store().deleteRole(role.id) };
  });

export const assignMigrationRole = publicProcedure
  .input(AssignMigrationRoleInputSchema)
  .output(ChangedOutputSchema)
  .mutation(async ({ input, ctx }) => {
    await requireAccessibleMigration(
      input.migrationId,
      ctx.authenticatedUser,
      ctx,
    );
    const role = requireMigrationRole(input.migrationId, input.roleId);

    return {
      changed: store().assignUserRole({
        userId: input.userId,
        roleId: role.id,
        assignedBy: ctx.authenticatedUser?.username,
      }),
    };
  });

export const revokeMigrationRole = publicProcedure
  .input(AssignMigrationRoleInputSchema)
  .output(ChangedOutputSchema)
  .mutation(async ({ input, ctx }) => {
    await requireAccessibleMigration(
      input.migrationId,
      ctx.authenticatedUser,
      ctx,
    );
    const role = requireMigrationRole(input.migrationId, input.roleId);

    return {
      changed: store().revokeUserRole({
        userId: input.userId,
        roleId: role.id,
      }),
    };
  });

export const listMigrationMembers = publicProcedure
  .input(ListMigrationMembersInputSchema)
  .output(ListMigrationMembersOutputSchema)
  .query(async ({ input, ctx }) => {
    const migration = await requireAccessibleMigration(
      input.migrationId,
      ctx.authenticatedUser,
      ctx,
    );

    const roleNames = new Map(
      store()
        .listRoles({ scope: 'migration', migrationId: input.migrationId })
        .map((role) => [role.id, role.name] as const),
    );
    const emails = new Map(
      store()
        .listUsers()
        .map((user) => [user.user_id, user.email] as const),
    );

    const byUser = new Map<string, { id: string; name: string }[]>();
    for (const assignment of store().listAssignments({
      migrationId: input.migrationId,
    })) {
      const name = roleNames.get(assignment.role_id);
      if (!name) continue;
      const roles = byUser.get(assignment.user_id) ?? [];
      roles.push({ id: assignment.role_id, name });
      byUser.set(assignment.user_id, roles);
    }

    // The owner is a member even with no role rows: ownership is what grants their
    // permissions (R3), so a members list that omitted them would be misleading.
    if (migration.createdBy && !byUser.has(migration.createdBy)) {
      byUser.set(migration.createdBy, []);
    }

    return {
      members: [...byUser.entries()]
        .map(([userId, roles]) => ({
          userId,
          email: emails.get(userId) ?? null,
          owner: migration.createdBy === userId,
          roles,
        }))
        .sort((a, b) => a.userId.localeCompare(b.userId)),
    };
  });

/** Users a role could be granted to: the Cognito directory ∪ those seen before. */
export const listDirectoryUsersProcedure = publicProcedure
  .input(ListDirectoryUsersInputSchema)
  .output(ListDirectoryUsersOutputSchema)
  .query(async ({ input, ctx }) => {
    await requireAccessibleMigration(
      input.migrationId,
      ctx.authenticatedUser,
      ctx,
    );
    return listDirectoryUsers();
  });

/** The permissions a migration role may be given: catalogued ∪ this migration's own. */
/**
 * The permissions a **system** role may be given: the global half of the catalogue.
 *
 * Separate from the per-migration choices read, which also offers engine tasks and a
 * migration's own custom permissions — neither of which a system role may hold (R4).
 */
export const listGlobalPermissionChoices = publicProcedure
  .output(ListPermissionChoicesOutputSchema)
  .query(() => ({
    permissions: GLOBAL_PERMISSIONS.map((permission) => ({
      key: permission.key,
      kind: permission.kind,
      description: permission.description,
      custom: false,
    })),
  }));

export const listPermissionChoices = publicProcedure
  .input(ListPermissionChoicesInputSchema)
  .output(ListPermissionChoicesOutputSchema)
  .query(async ({ input, ctx }) => {
    await requireAccessibleMigration(
      input.migrationId,
      ctx.authenticatedUser,
      ctx,
    );

    const catalogued: PermissionChoice[] = MIGRATION_PERMISSIONS.map(
      (permission) => ({
        key: permission.key,
        kind: permission.kind,
        description: permission.description,
        custom: false,
      }),
    );
    // R5: engine tasks are discovered, not catalogued, so the editor offers the
    // real `<engine>:<task>` names the engines registered — the same strings
    // enforcement checks — plus an `<engine>:*` per engine.
    const engineTasks = await engineTaskChoices({
      listTaskDefinitions: () => taskManager.listTasks(),
    });

    const custom: PermissionChoice[] = store()
      .listCustomPermissions(input.migrationId)
      .map((permission) => ({
        key: permission.key,
        kind: permission.kind,
        description: permission.description ?? '',
        custom: true,
      }));

    // A migration that declared a key the engines also expose should appear once;
    // the declaration wins, because its description is the one someone wrote here.
    const customKeys = new Set(custom.map((choice) => choice.key));
    return {
      permissions: [
        ...catalogued,
        ...engineTasks.filter((choice) => !customKeys.has(choice.key)),
        ...custom,
      ],
    };
  });

export const createMigrationPermission = publicProcedure
  .input(CreateMigrationPermissionInputSchema)
  .output(ChangedOutputSchema)
  .mutation(async ({ input, ctx }) => {
    await requireAccessibleMigration(
      input.migrationId,
      ctx.authenticatedUser,
      ctx,
    );

    try {
      return {
        changed: store().createCustomPermission({
          key: input.key,
          migrationId: input.migrationId,
          kind: input.kind,
          description: input.description,
          createdBy: ctx.authenticatedUser?.username,
        }),
      };
    } catch (err) {
      throw asTrpcError(err);
    }
  });

export const deleteMigrationPermission = publicProcedure
  .input(DeleteMigrationPermissionInputSchema)
  .output(ChangedOutputSchema)
  .mutation(async ({ input, ctx }) => {
    await requireAccessibleMigration(
      input.migrationId,
      ctx.authenticatedUser,
      ctx,
    );
    return {
      changed: store().deleteCustomPermission({
        key: input.key,
        migrationId: input.migrationId,
      }),
    };
  });

/**
 * The store's rules — a duplicate role name, a permission of the wrong scope, a
 * malformed key — are user errors, not server faults.
 */
function asTrpcError(err: unknown): TRPCError {
  if (err instanceof TRPCError) return err;
  if (err instanceof RoleNameConflictError) {
    return new TRPCError({ code: 'CONFLICT', message: err.message });
  }
  if (err instanceof Error) {
    return new TRPCError({ code: 'BAD_REQUEST', message: err.message });
  }
  return new TRPCError({
    code: 'INTERNAL_SERVER_ERROR',
    message: 'Role update failed',
  });
}
