/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { RoleScope } from '../schema/permissions.js';
import {
  type PermissionKind,
  type PermissionSet,
  WILDCARD,
  permissionKind,
} from './grammar.js';
import { matches as matchesPermission } from './match.js';

/**
 * The code-owned catalogue: **the single place** every predefined permission is
 * declared, each with the description the role editor shows, plus the predefined
 * roles that are reconciled into the permission database on boot (R7, R8).
 *
 * A key is written exactly once — as a key of the two objects below — and
 * everything else is derived from them: the `GlobalPermissionKey` /
 * `MigrationPermissionKey` literal types, the key arrays, and the `PERMISSIONS`
 * list. Adding a permission is therefore a one-line change with nothing that can
 * fall out of step. `grammar.ts` deliberately knows nothing about this catalogue;
 * the dependency runs one way, catalogue → grammar.
 *
 * Predefined data lives in code for the same reason
 * `resource-registry/default-dashboards.ts` does: shipping a new permission or
 * adding one to a predefined role is then a code change that upgrades every
 * deployment in place, with no data migration to write.
 */

/**
 * Global permissions — assignable to **system roles only** (R4), keyed by the
 * permission string and valued by its description. Closed and code-owned: adding
 * a global action means adding a line here.
 */
const GLOBAL_PERMISSION_CATALOGUE = {
  // System settings
  'platform:system.settings.view':
    'View platform system settings, such as whether the Kiro API key is configured',
  'platform:system.settings.edit':
    'Change platform system settings, including the Kiro API key',
  'platform:system.settings.*': 'Full control of platform system settings',

  // Migration engines
  'platform:engine.view': 'View registered migration engines and their config',
  'platform:engine.register': 'Register a new migration engine',
  'platform:engine.start': 'Start a registered migration engine',
  'platform:engine.stop': 'Stop a running migration engine',
  'platform:engine.reload': 'Redeploy a migration engine from its image',
  'platform:engine.delete': 'Delete a registered migration engine',
  'platform:engine.changeVersion': "Change a migration engine's version",
  'platform:engine.config.edit': "Edit a migration engine's configuration",
  'platform:engine.*': 'Full control of migration engines',

  // Workflows
  'platform:workflow.choose':
    'List workflows and read one, to create a migration from it (no editing)',
  'platform:workflow.view': 'View workflows and their versions',
  'platform:workflow.create': 'Create a workflow',
  'platform:workflow.edit': 'Edit, clone or export a workflow version',
  'platform:workflow.delete': 'Delete a workflow or one of its versions',
  'platform:workflow.execute': 'Run a workflow',
  'platform:workflow.*': 'Full control of workflows',

  // Dashboards and metrics
  'platform:dashboard.view': 'View platform dashboards',
  'platform:dashboard.create': 'Create a platform dashboard',
  'platform:dashboard.edit': 'Edit a platform dashboard',
  'platform:dashboard.delete': 'Delete a platform dashboard',
  'platform:dashboard.*': 'Full control of platform dashboards',
  'platform:metric.view': 'Query aggregate platform metrics',

  // Migrations, as a platform-level collection
  'platform:migration.create': 'Create a migration',
  'platform:migration.delete': 'Delete a migration',
  'platform:migration.start': 'Start a migration',
  'platform:migration.cancel': 'Cancel a migration',
  'platform:migration.viewAll': 'See every migration, regardless of membership',
  'platform:migration.*': 'Full control of migrations at the platform level',

  // System roles
  'platform:role.manage': 'Create, edit and delete system roles',
  'platform:role.assign': 'Assign system roles to users',
  'platform:role.*': 'Full control of system roles and their assignment',

  // Migration role templates — the sets of roles a new migration is seeded with
  'platform:roleTemplate.view':
    'View the migration role templates and the roles they grant',
  'platform:roleTemplate.manage':
    'Create, rename, duplicate and delete migration role templates, edit the roles in them, and choose the default',
  'platform:roleTemplate.*': 'Full control of migration role templates',

  /** System Admin: every global action, and every migration action (R4). */
  'platform:*': 'Every action in MAT (System Admin)',
} as const;

/**
 * Migration-scoped permissions — assignable to **migration roles only** (R4).
 * Engine-task permissions are also migration-scoped but are not declared here:
 * they are discovered from the registered engines rather than owned by code (R5).
 */
const MIGRATION_PERMISSION_CATALOGUE = {
  'migration:details.view': 'View this migration and its execution state',
  'migration:details.edit': "Edit this migration's details",
  'migration:wave.plan': "Plan and draft this migration's waves",
  'migration:wave.start': 'Start a wave in this migration',
  'migration:note.view': "Read this migration's notes",
  'migration:note.write': "Write, edit and delete this migration's notes",
  'migration:resource.view': "View this migration's resources",
  'migration:resource.tag': "Tag and untag this migration's resources",
  'migration:dashboard.apply': 'Choose the dashboards shown on this migration',
  'migration:role.manage': 'Create, edit and delete roles in this migration',
  'migration:role.assign': "Assign this migration's roles to users",
  'migration:role.*': "Full control of this migration's roles",
  'migration:permission.manage':
    'Create, edit and delete custom permissions in this migration',

  /** Migration Admin: every action in this migration, engine tasks included. */
  'migration:*': 'Every action in this migration (Migration Admin)',
} as const;

/** A global permission key from the closed, code-owned set. */
export type GlobalPermissionKey = keyof typeof GLOBAL_PERMISSION_CATALOGUE;

/** A migration-scoped permission key from the closed, code-owned set. */
export type MigrationPermissionKey =
  keyof typeof MIGRATION_PERMISSION_CATALOGUE;

/**
 * A catalogued permission key — the closed set the policy table and the role
 * templates reference, so a typo is a compile error. Engine-task permissions are
 * *not* part of this type: they are open-ended strings validated at runtime by
 * `parsePermission`.
 */
export type PermissionKey = GlobalPermissionKey | MigrationPermissionKey;

/** The platform super-user key (System Admin, R4). */
export const PLATFORM_WILDCARD = 'platform:*' satisfies GlobalPermissionKey;

/**
 * The operator's "see every migration" key (O5). It elevates to
 * {@link MIGRATION_DETAILS_VIEW} in every migration — read access only.
 */
export const VIEW_ALL_MIGRATIONS =
  'platform:migration.viewAll' satisfies GlobalPermissionKey;

/** The permission that makes one migration and its execution state readable. */
export const MIGRATION_DETAILS_VIEW =
  'migration:details.view' satisfies MigrationPermissionKey;

/** The migration super-user key (Migration Admin, R3/R4). */
export const MIGRATION_WILDCARD =
  'migration:*' satisfies MigrationPermissionKey;

/**
 * What the local user holds (R2): local mode has no authentication and its single
 * user is the system-wide admin, so every check short-circuits to allow.
 */
export const ALL_PERMISSIONS: PermissionSet = new Set([
  PLATFORM_WILDCARD,
  MIGRATION_WILDCARD,
]);

/** The global permission keys, in declaration order. */
export const GLOBAL_PERMISSION_KEYS = Object.keys(
  GLOBAL_PERMISSION_CATALOGUE,
) as readonly GlobalPermissionKey[];

/** The migration-scoped permission keys, in declaration order. */
export const MIGRATION_PERMISSION_KEYS = Object.keys(
  MIGRATION_PERMISSION_CATALOGUE,
) as readonly MigrationPermissionKey[];

/** One predefined permission, as offered to a role editor. */
export interface PermissionDefinition {
  /** The permission string (`platform:engine.start`). */
  readonly key: PermissionKey;
  /** What it governs — derived from the key's namespace, never authored twice. */
  readonly kind: PermissionKind;
  /** One-line description, shown in the UI. */
  readonly description: string;
}

/**
 * Every predefined permission, in declaration order so the UI can render the
 * catalogue without re-sorting. Engine-task permissions are **not** here: they
 * are discovered from registered engines (R5).
 */
export const PERMISSIONS: readonly PermissionDefinition[] = [
  ...GLOBAL_PERMISSION_KEYS.map((key) =>
    define(key, GLOBAL_PERMISSION_CATALOGUE[key]),
  ),
  ...MIGRATION_PERMISSION_KEYS.map((key) =>
    define(key, MIGRATION_PERMISSION_CATALOGUE[key]),
  ),
];

/** The predefined permissions assignable to system roles (R4). */
export const GLOBAL_PERMISSIONS: readonly PermissionDefinition[] =
  PERMISSIONS.filter((permission) => permission.kind === 'global');

/** The predefined permissions assignable to migration roles (R4). */
export const MIGRATION_PERMISSIONS: readonly PermissionDefinition[] =
  PERMISSIONS.filter((permission) => permission.kind === 'migration');

/** Look up a predefined permission's definition. */
export function findPermission(key: string): PermissionDefinition | undefined {
  return PERMISSIONS.find((permission) => permission.key === key);
}

/**
 * A predefined role, as reconciled into the `roles` table on boot. `templateKey`
 * is the stable identity — the display name may be changed later without
 * breaking the reconciliation, and it is what `user_roles` rows are seeded
 * against.
 */
export interface RoleTemplate<Scope extends RoleScope = RoleScope> {
  readonly templateKey: string;
  readonly name: string;
  readonly description: string;
  readonly scope: Scope;
  readonly permissions: readonly PermissionKey[];
  /**
   * Held by every authenticated user without being assigned (the Users role).
   *
   * Nothing may be granted or revoked for such a role — membership is not a fact
   * anyone can change — and `permissionsForUser` unions it in rather than looking for
   * `user_roles` rows.
   */
  readonly universal?: boolean;
  /**
   * An operator may **add** permissions to this role.
   *
   * Every other predefined role is code-owned and reconciled by replacing its
   * permission set on each boot, so an edit would not survive. One that is editable is
   * reconciled by *union* instead: the template's keys are a floor that cannot be
   * removed, and whatever was added stays.
   */
  readonly permissionsEditable?: boolean;
}

/** The System Admin template key — the super user (R4, R8). */
export const SYSTEM_ADMIN_TEMPLATE_KEY = 'system-admin';

/** The Migration Admin template key — a migration's super user (R3, R4, R7). */
export const MIGRATION_ADMIN_TEMPLATE_KEY = 'migration-admin';

/**
 * The Users template key — the role **every authenticated user holds**, always.
 *
 * Not assigned: there are no `user_roles` rows for it and none are wanted, because a
 * row per user would have to be created on first sight and repaired forever after.
 * `permissionsForUser` unions it in for any Cognito identity instead, so "always has
 * this role" is a property of the resolver rather than of the data.
 */
export const USERS_TEMPLATE_KEY = 'users';

/**
 * Predefined system roles, populated when MAT is deployed (R8). Their permissions
 * are typed as global keys only, so a migration-scoped key in a system role is a
 * compile error rather than a review comment.
 */
export const SYSTEM_ROLE_TEMPLATES: readonly (RoleTemplate<'system'> & {
  readonly permissions: readonly GlobalPermissionKey[];
})[] = [
  {
    templateKey: USERS_TEMPLATE_KEY,
    name: 'Users',
    description:
      'Every signed-in user automatically gets assigned this role. This role defines the permissions across MAT, before any other role is granted.',
    scope: 'system',
    // Creating a migration, and the reads the create form needs to do it.
    //
    // Both creation paths are named because they are two endpoints: `migrations.create`
    // is the API/agent path and `migrations.start` is the one the console's form calls,
    // and that second one is the only endpoint `platform:migration.start` gates. The
    // creator becomes the owner, so everything *inside* their migration follows from
    // ownership (R3) rather than from anything here.
    //
    // Reading dashboards and metric dimensions is here because both are **global**
    // permissions on reads the console offers to everyone: `/dashboards` and
    // `/metrics` are unconditional nav links, and a migration's own dashboards tab
    // calls `resources.listDashboards` too. Without them in the floor the sharpest
    // case is a legitimate migration member opening their migration's dashboards
    // tab and being refused — no migration-scoped role can satisfy a global
    // permission (decide.ts only elevates for owners and `platform:*`), so it was
    // not a role anyone could have been granted. Viewing is the floor; *authoring*
    // dashboards stays with Report Manager (`platform:dashboard.*`).
    permissions: [
      'platform:migration.create',
      'platform:migration.start',
      'platform:workflow.choose',
      'platform:dashboard.view',
      'platform:metric.view',
    ],
    universal: true,
    permissionsEditable: true,
  },
  {
    templateKey: SYSTEM_ADMIN_TEMPLATE_KEY,
    name: 'System Admin',
    description:
      'Super user: every platform action, and full control of every migration.',
    scope: 'system',
    permissions: ['platform:*'],
  },
  {
    templateKey: 'workflow-manager',
    name: 'Workflow Manager',
    description: 'Create, edit, delete and run workflows.',
    scope: 'system',
    permissions: ['platform:workflow.*'],
  },
  {
    templateKey: 'migration-manager',
    name: 'Migration Manager',
    // Says "any migration" because that is what the permissions below actually
    // grant: `migrations.delete`/`start`/`cancel` are `kind: 'global'` in the policy
    // table, gated on the platform permission alone with no ownership or membership
    // check, and `platform:migration.viewAll` reaches every migration. Describing
    // this as limited to migrations the holder owns would understate the role to the
    // admin granting it.
    description:
      'Can create, start, cancel and delete any migration on the platform, and view them all.',
    scope: 'system',
    permissions: [
      'platform:migration.create',
      'platform:migration.start',
      'platform:migration.cancel',
      'platform:migration.delete',
      'platform:migration.viewAll',
      // Curating the role templates new migrations are seeded from: whoever is
      // responsible for how migrations start is responsible for the roles they
      // start with.
      'platform:roleTemplate.*',
    ],
  },
  {
    templateKey: 'report-manager',
    name: 'Report Manager',
    description:
      'Can create, edit and delete platform dashboards, and query aggregate metrics.',
    scope: 'system',
    permissions: ['platform:dashboard.*', 'platform:metric.view'],
  },
];

/**
 * Predefined roles created in every new migration (R7). Copied from the template
 * per migration (decision O3), so a Migration Admin editing one migration's roles
 * never affects another's.
 */
export const MIGRATION_ROLE_TEMPLATES: readonly (RoleTemplate<'migration'> & {
  readonly permissions: readonly MigrationPermissionKey[];
})[] = [
  {
    templateKey: MIGRATION_ADMIN_TEMPLATE_KEY,
    name: 'Migration Admin',
    description:
      'Super user for this migration. Can perform all actions, including managing its roles.',
    scope: 'migration',
    permissions: ['migration:*'],
  },
];

/**
 * Which of an engine's tasks a starter role should be given.
 *
 * Engine tasks are **discovered**, not catalogued (R5), so a starter template cannot
 * name them: which exist depends on which engines a deployment registers. It can only
 * describe them, and the seeder resolves the description against what is actually
 * discovered — an installation with no such engine simply gets the role without them.
 */
export interface StarterEngineTaskSelector {
  readonly engineName: string;
  /** Only tasks whose own name starts with this, case-insensitively. */
  readonly startingWith?: string;
  /** Everything except tasks whose own name starts with this. */
  readonly notStartingWith?: string;
}

interface StarterRoleTemplate {
  readonly name: string;
  readonly description: string;
  readonly roles: readonly {
    readonly name: string;
    readonly description: string;
    readonly permissions: readonly MigrationPermissionKey[];
    readonly engineTasks?: StarterEngineTaskSelector;
  }[];
}

/**
 * The starter migration role template, created once when an installation has none.
 *
 * Seeded rather than reconciled: from the moment it exists it is the operator's to
 * curate, and a boot that silently restored the shipped roles would undo their work.
 * That is the opposite of how the predefined *roles* above are treated, and
 * deliberately so — those are code-owned, this is a starting point.
 *
 * Only catalogued migration permissions, no engine tasks: this one is the
 * engine-agnostic starting point, and it is what every deployment gets regardless of
 * which engines it runs.
 */
export const STARTER_ROLE_TEMPLATE = {
  name: 'Standard',
  description:
    'Replicates a standard migration with work spread across defined roles. This template is copied into new migrations as a starting point, but you can edit this, or add templates of your own.',
  roles: [
    {
      name: 'Migration Operator',
      description:
        'Responsible for running the waves, recording actions, and keeping the resource list current.',
      permissions: [
        'migration:details.view',
        'migration:wave.plan',
        'migration:wave.start',
        'migration:note.view',
        'migration:note.write',
        'migration:resource.view',
        'migration:resource.tag',
      ],
    },
    {
      name: 'Reviewer',
      description: 'Can only review the migration and provide comments.',
      permissions: [
        'migration:details.view',
        'migration:note.view',
        'migration:note.write',
        'migration:resource.view',
      ],
    },
    {
      name: 'Read only',
      description:
        'Can only read migration and its progress, but cannot edit any tasks.',
      permissions: ['migration:details.view', 'migration:resource.view'],
    },
  ],
} as const satisfies StarterRoleTemplate;

/** The engine whose tasks the database starter template is built around. */
const DATABASE_ENGINE = 'mat-database';

/** The task-name prefix that marks the database engine's review steps. */
const REVIEW_TASK_PREFIX = 'review';

/**
 * A second starter template, for a deployment doing database migrations.
 *
 * Derived from {@link STARTER_ROLE_TEMPLATE} rather than written out again, so the two
 * cannot drift: it is the same set of roles with three changes —
 *
 * - **Migration Operator becomes DB Specialist** and also gets every `mat-database`
 *   task *except* the review steps: the person doing the work runs the migration, and
 *   the point of a review step is that somebody else looks at it.
 * - **Reviewer** gets exactly those review steps.
 * - **Read only is dropped**: a database migration wants a reviewer, and a role that
 *   can see everything and do nothing adds noise rather than separation.
 *
 * The task lists are resolved from the discovered tasks when the template is seeded
 * (see `ensureStarterRoleTemplates`), so a deployment with no database engine gets
 * these two roles with their catalogued permissions and nothing invented.
 */
export const DATABASE_STARTER_ROLE_TEMPLATE: StarterRoleTemplate = {
  name: 'DB Migration Roles',
  description:
    'Template for database migrations covering the specialist who runs the engine tasks, and the reviewer who signs off on the review steps.',
  roles: STARTER_ROLE_TEMPLATE.roles
    .filter((role) => role.name !== 'Read only')
    .map((role) =>
      role.name === 'Migration Operator'
        ? {
            name: 'DB Specialist',
            description:
              'Responsible for running the migration’s engine tasks, planning and starting waves, and maintaining migration records.',
            permissions: role.permissions,
            engineTasks: {
              engineName: DATABASE_ENGINE,
              notStartingWith: REVIEW_TASK_PREFIX,
            },
          }
        : {
            ...role,
            engineTasks: {
              engineName: DATABASE_ENGINE,
              startingWith: REVIEW_TASK_PREFIX,
            },
          },
    ),
};

/**
 * Every starter template, in the order they are created — the first is made the
 * default, so it is the one the create-migration form preselects.
 */
export const STARTER_ROLE_TEMPLATES: readonly StarterRoleTemplate[] = [
  STARTER_ROLE_TEMPLATE,
  DATABASE_STARTER_ROLE_TEMPLATE,
];

/** Every predefined role template, both scopes. */
export const ROLE_TEMPLATES: readonly RoleTemplate[] = [
  ...SYSTEM_ROLE_TEMPLATES,
  ...MIGRATION_ROLE_TEMPLATES,
];

/** Look up a predefined role template by its stable key. */
export function findRoleTemplate(
  templateKey: string,
): RoleTemplate | undefined {
  return ROLE_TEMPLATES.find(
    (template) => template.templateKey === templateKey,
  );
}

/**
 * The internal components that call the backend with the service token instead of
 * a Cognito identity (§8). `unknown-service` is the fallback for a caller that
 * presents a valid token but names a component this build does not know — it gets
 * nothing, so a rename cannot silently widen anyone's access.
 */
export const SERVICE_IDS = [
  'mcp-server',
  'chat-agent',
  'unknown-service',
] as const;
export type ServiceId = (typeof SERVICE_IDS)[number];

export function isServiceId(value: string | undefined): value is ServiceId {
  return (
    value !== undefined && (SERVICE_IDS as readonly string[]).includes(value)
  );
}

/**
 * What each internal component may do — deliberately the narrowest set that
 * covers what it actually calls, which is a large reduction from today's
 * effective "everything" (D2).
 *
 * These are *fixed* sets, not roles: they are not editable, do not appear in the
 * role editor, and are keyed by component rather than by user. A service call is
 * therefore never mistaken for the user who triggered it — the AI agent writing a
 * note is attributed to the agent, which is what `notes.ts`'s `author: 'ai'`
 * already assumed.
 *
 * Known limitation, recorded deliberately: the agent reads across migrations
 * because it has no end-user identity to scope to. That is narrower than today
 * (unlimited) but wider than a user; forwarding the caller's identity to the
 * agent is follow-up work, noted in design §8.
 */
export const SERVICE_PERMISSIONS: Record<ServiceId, PermissionSet> = {
  // Everything the MCP allowlist (`mcp-router.ts`) can reach.
  'mcp-server': new Set<PermissionKey>([
    'platform:engine.view',
    // Both workflow reads: `.choose` is what listing workflows and reading one needs
    // (the same pair the create-migration form uses), `.view` covers versions.
    'platform:workflow.choose',
    'platform:workflow.view',
    'platform:migration.viewAll',
    'migration:details.view',
    'migration:note.view',
    'migration:note.write',
    'migration:wave.plan',
  ]),
  // The chat agent itself only lists engines; its migration reads go through the
  // MCP server, which carries its own set above.
  'chat-agent': new Set<PermissionKey>(['platform:engine.view']),
  'unknown-service': new Set<PermissionKey>(),
};

/**
 * The Cognito group the infrastructure creates for administrators
 * (`packages/infra/src/auth.ts`), and which `jwt.ts` already reads to set
 * `User.isAdmin`.
 */
export const MAT_ADMINS_GROUP = 'mat-admins';

/**
 * Cognito group → system role, seeded so the deployment's admin user is a System
 * Admin on first login with no manual assignment step (R8). This is also the
 * lock-out escape hatch: adding a user to `mat-admins` in Cognito restores
 * access.
 */
export const GROUP_ROLE_MAPPINGS: readonly {
  readonly groupName: string;
  readonly templateKey: string;
}[] = [{ groupName: MAT_ADMINS_GROUP, templateKey: SYSTEM_ADMIN_TEMPLATE_KEY }];

function define(key: PermissionKey, description: string): PermissionDefinition {
  const kind = permissionKind(key);
  // Unreachable for catalogued keys: every one is a valid permission string in a
  // reserved namespace, which `catalogue.test.ts` asserts key by key.
  if (!kind) throw new Error(`Invalid permission key in catalogue: ${key}`);
  return { key, kind, description };
}

/**
 * The concrete global permissions a granted set amounts to, wildcards expanded
 * against the catalogue.
 *
 * This is what the UI is given (design §9). Expanding here rather than shipping
 * `platform:*` to the browser means the frontend needs no wildcard matcher of its
 * own — so there is exactly one implementation of the matching rule, and the UI can
 * never disagree with the backend about what a wildcard covers. Wildcards
 * themselves are left out: they are a *grant* shorthand, not something a caller
 * ever needs to test for.
 */
export function expandGlobalPermissions(granted: PermissionSet): string[] {
  return expandAgainst(GLOBAL_PERMISSION_KEYS, granted);
}

/**
 * The concrete permissions a granted set amounts to **inside one migration**: the
 * global keys plus the migration-scoped ones, wildcards expanded as above.
 *
 * Engine tasks (`<engine>:<task>`) are discovered rather than catalogued, so there
 * is nothing to expand them against; the granted engine-task keys are passed through
 * as they are. A caller who holds `migration:*` therefore shows no engine-task key
 * here even though they may run every task — enforcement knows that (R4/R5), and a
 * UI that needs the per-task answer must ask for it rather than infer it.
 */
export function expandMigrationPermissions(granted: PermissionSet): string[] {
  return [
    ...expandAgainst(GLOBAL_PERMISSION_KEYS, granted),
    ...expandAgainst(MIGRATION_PERMISSION_KEYS, granted),
    ...[...granted].filter((key) => permissionKind(key) === 'engineTask'),
  ];
}

function expandAgainst(
  keys: readonly string[],
  granted: PermissionSet,
): string[] {
  return keys.filter(
    (key) => !key.endsWith(WILDCARD) && matchesPermission(granted, key),
  );
}

/** The Users role template — the floor every authenticated user holds. */
export const USERS_ROLE_TEMPLATE = SYSTEM_ROLE_TEMPLATES.find(
  (template) => template.templateKey === USERS_TEMPLATE_KEY,
)!;

/** The permissions no operator may take off the Users role. */
export const USERS_BASELINE_PERMISSIONS: readonly GlobalPermissionKey[] =
  USERS_ROLE_TEMPLATE.permissions;

/** Whether a role row is one every authenticated user holds without assignment. */
export function isUniversalRole(role: {
  readonly template_key?: string | null;
}): boolean {
  const template = role.template_key
    ? findRoleTemplate(role.template_key)
    : undefined;
  return template?.universal === true;
}

/** Whether an operator may add permissions to this role (and which it must keep). */
export function editableRoleBaseline(role: {
  readonly template_key?: string | null;
  readonly source?: string;
}): readonly PermissionKey[] | undefined {
  if (role.source !== 'platform') return undefined;
  const template = role.template_key
    ? findRoleTemplate(role.template_key)
    : undefined;
  return template?.permissionsEditable ? template.permissions : undefined;
}
