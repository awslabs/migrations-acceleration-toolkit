/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { TRPCError } from '@trpc/server';
import { publicProcedure } from '../../init.js';
import {
  ChangedOutputSchema,
  CreateRoleTemplateInputSchema,
  CreateRoleTemplateOutputSchema,
  CreateTemplateRoleInputSchema,
  CreateTemplateRoleOutputSchema,
  DeleteRoleTemplateInputSchema,
  DeleteTemplateRoleInputSchema,
  DuplicateRoleTemplateInputSchema,
  ListRoleTemplateChoicesOutputSchema,
  ListRoleTemplatesOutputSchema,
  ListTemplatePermissionChoicesOutputSchema,
  type PermissionChoice,
  RenameRoleTemplateInputSchema,
  type RoleTemplate,
  SetDefaultRoleTemplateInputSchema,
  SetTemplateRolePermissionsInputSchema,
  UpdateTemplateRoleInputSchema,
} from '../../schema/permission-api.js';
import {
  DefaultTemplateDeletionError,
  type RoleTemplateStore,
  TemplateNameConflictError,
  TemplateRoleNameConflictError,
  type TemplateWithRoles,
  getRoleTemplateStore,
} from '../../services/permissions/role-template-store.js';
import { MIGRATION_PERMISSIONS } from '../../authz/catalogue.js';
import { ensureStarterRoleTemplates } from '../../authz/seed.js';
import { engineTaskChoices } from '../../authz/engine-tasks.js';
import { taskManager } from '../task-definitions/task-definitions.js';

/**
 * Migration role templates: the sets of roles a new migration is seeded with.
 *
 * Two audiences, and the split between them is the point:
 *
 * - **Curators** (`platform:roleTemplate.view` / `.manage`, held by System Admin and
 *   Migration Manager) read and edit the templates.
 * - **Whoever creates a migration** needs only to *choose* one, so `listChoices` is
 *   gated on `platform:migration.create` and returns names and the default flag
 *   without what any template grants. Same shape as the engines pages: an
 *   administrative read and a bootstrap read, rather than one read that has to be
 *   granted to everybody.
 *
 * Gating is in the central policy table, as everywhere else; what these resolvers
 * add is the shape rules — a template with no roles is legitimate, a duplicate name
 * is a `CONFLICT`, and deleting the default is refused with a message that says how
 * to proceed.
 */

const store = (): RoleTemplateStore => getRoleTemplateStore();

function toApi(template: TemplateWithRoles): RoleTemplate {
  return {
    id: template.id,
    name: template.name,
    description: template.description,
    isDefault: template.is_default === 1,
    updatedAt: template.updated_at,
    roles: template.roles.map((role) => ({
      id: role.id,
      name: role.name,
      description: role.description,
      permissions: role.permissions,
    })),
  };
}

/** The template, or `NOT_FOUND`. */
function requireTemplate(templateId: string): TemplateWithRoles {
  const template = store().getTemplateWithRoles(templateId);
  if (!template) {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: `Migration role template ${templateId} not found`,
    });
  }
  return template;
}

/** The role, or `NOT_FOUND` when it belongs to another template. */
function requireTemplateRole(templateId: string, roleId: string) {
  const role = store().getRole(roleId);
  if (!role || role.template_id !== templateId) {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: `Role ${roleId} not found in migration role template ${templateId}`,
    });
  }
  return role;
}

function asTrpcError(err: unknown): TRPCError {
  if (err instanceof TRPCError) return err;
  if (
    err instanceof TemplateNameConflictError ||
    err instanceof TemplateRoleNameConflictError
  ) {
    return new TRPCError({ code: 'CONFLICT', message: err.message });
  }
  if (err instanceof DefaultTemplateDeletionError) {
    return new TRPCError({ code: 'BAD_REQUEST', message: err.message });
  }
  if (err instanceof Error) {
    return new TRPCError({ code: 'BAD_REQUEST', message: err.message });
  }
  return new TRPCError({
    code: 'INTERNAL_SERVER_ERROR',
    message: 'Migration role template update failed',
  });
}

// ------------------------------------------------------------------- reads

export const listRoleTemplates = publicProcedure
  .output(ListRoleTemplatesOutputSchema)
  .query(async () => {
    // An installation with no templates gets the starter ones here, so the page is
    // never empty on a deployment whose engines came up after the backend did.
    await ensureStarterRoleTemplates({
      listTaskDefinitions: () => taskManager.listTasks(),
    });
    return { templates: store().listTemplates().map(toApi) };
  });

export const listRoleTemplateChoices = publicProcedure
  .output(ListRoleTemplateChoicesOutputSchema)
  .query(async () => {
    await ensureStarterRoleTemplates({
      listTaskDefinitions: () => taskManager.listTasks(),
    });
    return {
      templates: store()
        .listTemplates()
        .map((template) => ({
          id: template.id,
          name: template.name,
          description: template.description,
          isDefault: template.is_default === 1,
          roleCount: template.roles.length,
        })),
    };
  });

/**
 * What a template role may be granted: the catalogued migration permissions and the
 * engine tasks discovered from registered engines (R5).
 *
 * No migration's custom permissions, because a template belongs to no migration —
 * stated in the response's own schema so a client is not left wondering why a key it
 * saw on a migration's Access page is missing here.
 */
export const listTemplatePermissionChoices = publicProcedure
  .output(ListTemplatePermissionChoicesOutputSchema)
  .query(async () => {
    const catalogued: PermissionChoice[] = MIGRATION_PERMISSIONS.map(
      (permission) => ({
        key: permission.key,
        kind: permission.kind,
        description: permission.description,
        custom: false,
      }),
    );

    const engineTasks = await engineTaskChoices({
      listTaskDefinitions: () => taskManager.listTasks(),
    }).catch(() => [] as PermissionChoice[]);

    return { permissions: [...catalogued, ...engineTasks] };
  });

// --------------------------------------------------------------- templates

export const createRoleTemplate = publicProcedure
  .input(CreateRoleTemplateInputSchema)
  .output(CreateRoleTemplateOutputSchema)
  .mutation(async ({ input, ctx }) => {
    try {
      const created = store().createTemplate({
        name: input.name,
        description: input.description,
        // The first template on an installation is the default by necessity:
        // otherwise the create-migration form would have a list and no selection.
        isDefault: store().countTemplates() === 0,
        createdBy: ctx.authenticatedUser?.username,
      });
      return { template: toApi({ ...created, roles: [] }) };
    } catch (err) {
      throw asTrpcError(err);
    }
  });

export const renameRoleTemplate = publicProcedure
  .input(RenameRoleTemplateInputSchema)
  .output(ChangedOutputSchema)
  .mutation(async ({ input }) => {
    requireTemplate(input.templateId);
    try {
      return {
        changed: store().updateTemplate(input.templateId, {
          name: input.name,
          description: input.description,
        }),
      };
    } catch (err) {
      throw asTrpcError(err);
    }
  });

export const duplicateRoleTemplate = publicProcedure
  .input(DuplicateRoleTemplateInputSchema)
  .output(CreateRoleTemplateOutputSchema)
  .mutation(async ({ input, ctx }) => {
    requireTemplate(input.templateId);
    try {
      const copy = store().duplicateTemplate({
        id: input.templateId,
        name: input.name,
        createdBy: ctx.authenticatedUser?.username,
      });
      if (!copy) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: `Migration role template ${input.templateId} not found`,
        });
      }
      return { template: toApi(copy) };
    } catch (err) {
      throw asTrpcError(err);
    }
  });

export const deleteRoleTemplate = publicProcedure
  .input(DeleteRoleTemplateInputSchema)
  .output(ChangedOutputSchema)
  .mutation(async ({ input }) => {
    requireTemplate(input.templateId);
    try {
      return { changed: store().deleteTemplate(input.templateId) };
    } catch (err) {
      throw asTrpcError(err);
    }
  });

export const setDefaultRoleTemplate = publicProcedure
  .input(SetDefaultRoleTemplateInputSchema)
  .output(ChangedOutputSchema)
  .mutation(async ({ input }) => {
    requireTemplate(input.templateId);
    return { changed: store().setDefaultTemplate(input.templateId) };
  });

// ------------------------------------------------------- roles in a template

export const createTemplateRole = publicProcedure
  .input(CreateTemplateRoleInputSchema)
  .output(CreateTemplateRoleOutputSchema)
  .mutation(async ({ input }) => {
    requireTemplate(input.templateId);
    try {
      const role = store().createRole({
        templateId: input.templateId,
        name: input.name,
        description: input.description,
        permissions: input.permissions,
      });
      return {
        role: {
          id: role.id,
          name: role.name,
          description: role.description,
          permissions: role.permissions,
        },
      };
    } catch (err) {
      throw asTrpcError(err);
    }
  });

export const updateTemplateRole = publicProcedure
  .input(UpdateTemplateRoleInputSchema)
  .output(ChangedOutputSchema)
  .mutation(async ({ input }) => {
    requireTemplateRole(input.templateId, input.roleId);
    try {
      return {
        changed: store().updateRole(input.roleId, {
          name: input.name,
          description: input.description,
        }),
      };
    } catch (err) {
      throw asTrpcError(err);
    }
  });

export const setTemplateRolePermissions = publicProcedure
  .input(SetTemplateRolePermissionsInputSchema)
  .output(ChangedOutputSchema)
  .mutation(async ({ input }) => {
    requireTemplateRole(input.templateId, input.roleId);
    try {
      return {
        changed: store().setRolePermissions(input.roleId, input.permissions),
      };
    } catch (err) {
      throw asTrpcError(err);
    }
  });

export const deleteTemplateRole = publicProcedure
  .input(DeleteTemplateRoleInputSchema)
  .output(ChangedOutputSchema)
  .mutation(async ({ input }) => {
    requireTemplateRole(input.templateId, input.roleId);
    return { changed: store().deleteRole(input.roleId) };
  });
