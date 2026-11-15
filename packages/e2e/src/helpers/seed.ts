/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { MatApi } from './api';
import { CAST, OPERATOR_ROLE, READER_ROLE, type SystemRole } from './cast';

/**
 * The state every spec runs against, written once by global-setup.
 *
 * Two migrations, because a single one cannot show isolation: `shared` is the one the cast
 * collaborates on, and `other` exists only so the specs can prove that membership of one
 * migration grants nothing in another.
 */
export interface SeededWorld {
  /** The migration the owner created and the operator/reader were added to. */
  shared: { id: string; name: string };
  /** A second migration, owned by the sysadmin, that the cast is NOT a member of. */
  other: { id: string; name: string };
  /** Role ids in `shared`, so specs can assign/revoke without looking them up. */
  sharedRoles: { operator: string; reader: string };
}

/** The workflow the fixture migrations run — the same one the engine suite uses. */
const WORKFLOW_ID = 'mat-database:sqlserver-db-migration';

/**
 * Give a user a system role by name.
 *
 * Idempotent: assigning twice is a no-op server-side (`changed: false`), which matters
 * because these users persist between runs.
 */
async function assignSystemRole(
  admin: MatApi,
  username: string,
  roleName: SystemRole,
): Promise<void> {
  const roles = await admin.query<{
    roles: { id: string; name: string }[];
  }>('permissions.listSystemRoles');
  const role = roles.data?.roles.find((r) => r.name === roleName);
  if (!role) {
    throw new Error(
      `System role "${roleName}" not found on the target instance. The predefined roles ` +
        `are seeded on boot (R8) — is this a MAT build with access control?`,
    );
  }
  const result = await admin.mutate('permissions.assignSystemRole', {
    roleId: role.id,
    userId: username,
  });
  if (result.error) {
    throw new Error(
      `Could not assign ${roleName} to ${username}: ${result.error}`,
    );
  }
}

/**
 * The concrete latest version of the fixture workflow.
 *
 * `migrations.create` wants a real version rather than the alias "latest", and the
 * available version depends on which engine build the target instance runs — so it is
 * looked up rather than hardcoded. Reading it needs `platform:workflow.view`, which both
 * the admin and Migration Manager hold (the latter because a migration is created *from* a
 * workflow).
 */
async function latestWorkflowVersion(api: MatApi): Promise<string> {
  const result = await api.query<{
    workflows: {
      workflowId: string;
      version?: string;
      latestVersion?: string;
    }[];
  }>('workflows.list', {});
  const workflow = result.data?.workflows?.find(
    (candidate) => candidate.workflowId === WORKFLOW_ID,
  );
  const version = workflow?.version ?? workflow?.latestVersion;
  if (!version) {
    throw new Error(
      `Workflow ${WORKFLOW_ID} is not on the target instance (or has no version). ` +
        `The database engine must be registered and ready before this suite runs: ` +
        `${result.error ?? `${result.status}`}`,
    );
  }
  return version;
}

/** Create a migration as the given user, returning its id. */
async function createMigration(
  api: MatApi,
  name: string,
  version: string,
): Promise<{ id: string; name: string }> {
  const result = await api.mutate<{ migration: { id: string } }>(
    'migrations.create',
    {
      name,
      workflowId: WORKFLOW_ID,
      version,
    },
  );
  if (!result.data?.migration?.id) {
    throw new Error(
      `Could not create the fixture migration "${name}": ${result.error ?? result.status}`,
    );
  }
  return { id: result.data.migration.id, name };
}

/**
 * Build the world the specs assert against: two migrations, a custom role each for the
 * operator and the reader, and the cast's system roles.
 *
 * Runs as a fresh set every time, with unique names, rather than reusing yesterday's
 * migrations: a spec that starts a task changes a migration's state, so sharing them
 * between runs would make failures depend on run order.
 */
export async function seedWorld(opts: {
  baseUrl: string;
  authPath: (key: string) => string;
  stamp: string;
}): Promise<SeededWorld> {
  const admin = await MatApi.forUser(opts.baseUrl, opts.authPath('sysadmin'));

  // System roles first: the owner needs platform:migration.create before it can create
  // anything, and the manager's role is what the visibility specs contrast against.
  for (const member of Object.values(CAST)) {
    for (const roleName of member.systemRoles) {
      await assignSystemRole(admin, member.username, roleName);
    }
  }

  const ownerApi = await MatApi.forUser(opts.baseUrl, opts.authPath('owner'));
  const version = await latestWorkflowVersion(admin);
  const shared = await createMigration(
    ownerApi,
    `rbac-e2e-shared-${opts.stamp}`,
    version,
  );
  const other = await createMigration(
    admin,
    `rbac-e2e-other-${opts.stamp}`,
    version,
  );

  // The two custom roles in `shared`, created by its owner — which is itself the thing
  // acceptance criterion 2 claims an owner can do.
  const sharedRoles = {
    operator: await createRole(ownerApi, shared.id, OPERATOR_ROLE),
    reader: await createRole(ownerApi, shared.id, READER_ROLE),
  };

  await assignMigrationRole(
    ownerApi,
    shared.id,
    sharedRoles.operator,
    CAST.operator.username,
  );
  await assignMigrationRole(
    ownerApi,
    shared.id,
    sharedRoles.reader,
    CAST.reader.username,
  );

  await ownerApi.dispose();
  await admin.dispose();

  return { shared, other, sharedRoles };
}

async function createRole(
  api: MatApi,
  migrationId: string,
  role: { name: string; permissions: readonly string[] },
): Promise<string> {
  const result = await api.mutate<{ role: { id: string } }>(
    'permissions.createMigrationRole',
    {
      migrationId,
      name: role.name,
      permissions: [...role.permissions],
    },
  );
  if (!result.data?.role?.id) {
    throw new Error(
      `Could not create role "${role.name}" in ${migrationId}: ${result.error ?? result.status}`,
    );
  }
  return result.data.role.id;
}

async function assignMigrationRole(
  api: MatApi,
  migrationId: string,
  roleId: string,
  userId: string,
): Promise<void> {
  const result = await api.mutate('permissions.assignMigrationRole', {
    migrationId,
    roleId,
    userId,
  });
  if (result.error) {
    throw new Error(
      `Could not assign role ${roleId} to ${userId} in ${migrationId}: ${result.error}`,
    );
  }
}

/** Where the seeded world is published for the specs to read. */
export function worldPath(authDir: string): string {
  return `${authDir}/world.json`;
}
