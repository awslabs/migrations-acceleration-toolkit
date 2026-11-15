/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';
import type { PermissionKind } from '../authz/grammar.js';
import {
  type SchemaFailureReason,
  SchemaFailureReasonSchema,
  type VersionedDatabaseStatus,
  VersionedDatabaseStatusSchema,
} from './sqlite.js';

/**
 * Row and wire shapes for the permission database (`permissions.db`, R6).
 *
 * Following the resource-registry convention: **row** types mirror the SQLite
 * columns and stay `snake_case`; request/response types the API exposes are
 * `camelCase`, and the procedure bridges the two so a client can never author a
 * server-owned field. Timestamps are ISO-8601 `TEXT`.
 */

/** Where a role lives: platform-wide, or inside one migration (R4). */
export const RoleScopeSchema = z.enum(['system', 'migration']);
export type RoleScope = z.infer<typeof RoleScopeSchema>;

/**
 * Who owns a role: `platform` roles come from the code-owned templates and are
 * reconciled on every boot (decision O1), so an edit to one is overwritten;
 * `custom` roles were created by a Migration Admin (R4) and are never touched by
 * the reconciliation.
 */
export const RoleSourceSchema = z.enum(['platform', 'custom']);
export type RoleSource = z.infer<typeof RoleSourceSchema>;

/**
 * What a custom permission governs. A migration can only ever declare
 * migration-scoped or engine-task permissions — global ones are code-owned — so
 * this is a subset of the grammar's `PermissionKind`, asserted below.
 */
export const CustomPermissionKindSchema = z.enum(['migration', 'engineTask']);
export type CustomPermissionKind = z.infer<typeof CustomPermissionKindSchema>;

// Compile-time guard: the column's vocabulary must stay a subset of the
// grammar's, so `parsePermission(key).kind` can be compared with it directly.
type AssertCustomKindIsPermissionKind =
  CustomPermissionKind extends PermissionKind ? true : never;
const _assertCustomKindIsPermissionKind: AssertCustomKindIsPermissionKind = true;
void _assertCustomKindIsPermissionKind;

/** A row of `roles`. */
export const RoleRowSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  scope: RoleScopeSchema,
  /** NULL iff `scope` is `system`. */
  migration_id: z.string().nullable(),
  source: RoleSourceSchema,
  /** The predefined template this role was created from; NULL for custom roles. */
  template_key: z.string().nullable(),
  created_by: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type RoleRow = z.infer<typeof RoleRowSchema>;

/** A row of `role_permissions`. */
export const RolePermissionRowSchema = z.object({
  role_id: z.string(),
  permission_key: z.string(),
  granted_by: z.string().nullable(),
  granted_at: z.string(),
});
export type RolePermissionRow = z.infer<typeof RolePermissionRowSchema>;

/** A row of `user_roles`. */
export const UserRoleRowSchema = z.object({
  user_id: z.string(),
  role_id: z.string(),
  /** Denormalised from `roles`, so scoped lookups are one indexed read. */
  migration_id: z.string().nullable(),
  assigned_by: z.string().nullable(),
  assigned_at: z.string(),
});
export type UserRoleRow = z.infer<typeof UserRoleRowSchema>;

/** A row of `users` — the cached user directory (decision O2). */
export const UserRowSchema = z.object({
  /** The Cognito `username` claim; the same value `Migration.createdBy` holds. */
  user_id: z.string(),
  email: z.string().nullable(),
  /** Immutable Cognito subject, recorded for a future re-key. */
  sub: z.string().nullable(),
  last_seen_at: z.string(),
});
export type UserRow = z.infer<typeof UserRowSchema>;

/** A row of `custom_permissions`. */
export const CustomPermissionRowSchema = z.object({
  key: z.string(),
  migration_id: z.string(),
  kind: CustomPermissionKindSchema,
  description: z.string().nullable(),
  created_by: z.string().nullable(),
  created_at: z.string(),
});
export type CustomPermissionRow = z.infer<typeof CustomPermissionRowSchema>;

/** A row of `group_role_mappings` — Cognito group → system role (R8). */
export const GroupRoleMappingRowSchema = z.object({
  group_name: z.string(),
  role_id: z.string(),
});
export type GroupRoleMappingRow = z.infer<typeof GroupRoleMappingRowSchema>;

/** A role with the permission keys it grants, as the role editor needs it. */
export const RoleWithPermissionsSchema = RoleRowSchema.extend({
  permissions: z.array(z.string()),
});
export type RoleWithPermissions = z.infer<typeof RoleWithPermissionsSchema>;

// The permission store's names for the shared versioned-database vocabulary
// (`schema/sqlite.ts`).
export const PermissionStoreFailureReasonSchema = SchemaFailureReasonSchema;
export type PermissionStoreFailureReason = SchemaFailureReason;

/**
 * Reported rather than thrown, so the UI can explain why role management is
 * unavailable and name the file to remove — mirroring `RegistryStatus`. Unlike
 * the registry, an unavailable permission store must **fail closed** in deployed
 * mode (design §7.4); that decision is enforced in the authz plugin, not here.
 */
export const PermissionStoreStatusSchema = VersionedDatabaseStatusSchema;
export type PermissionStoreStatus = VersionedDatabaseStatus;
