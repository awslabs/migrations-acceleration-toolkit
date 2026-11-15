/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { PermissionKey } from './catalogue.js';

/**
 * The central policy table (R9): one entry per tRPC procedure, keyed exactly as
 * `opts.path` in middleware and as `appRouter._def.procedures`.
 *
 * This is the single place that says what a request needs, and it must stay
 * complete: `policy.test.ts` compares it against `appRouter._def.procedures` in
 * both directions, so **adding a procedure without an entry fails CI**, and so
 * does leaving an entry behind for a procedure that no longer exists. (The router
 * type exposes only its top-level keys, not dotted paths, so this cannot be a
 * compile-time check without a bespoke recursive type over tRPC internals — one
 * that would quietly degrade to a vacuous check on a tRPC upgrade. A runtime test
 * that names the missing paths is the more honest guarantee.)
 *
 * Only `global` entries are enforced in Stage 4. `migration`, `engineTask` and
 * `filtered` entries are declared here in full but are treated as
 * "authenticated-only" until Stages 5–7 implement their scoping; declaring them
 * now is what makes the table complete and reviewable up front.
 */

/** How a migration id is found in a request. */
export type MigrationLocator =
  /** `input[field]` is a migration id. */
  | {
      readonly from: 'input';
      readonly field: string;
      /**
       * What an id that no migration owns means for this procedure.
       *
       * Unlike `executionId` and `taskToken`, this locator takes the id straight
       * from the request, so on its own it cannot tell "you may not" from "there
       * is no such thing" — and the denial then logs as a permission problem
       * (`middleware/authz.ts`) when the truth is a missing migration.
       *
       * `'unattributable'` makes it say so: there are no migration permissions to
       * consult, the plugin lets the request through, and the procedure reports its
       * own resource as missing. **Only safe where the procedure rejects an unknown
       * migration itself** — in practice where its handler's first act is
       * `requireAccessibleMigration` (`services/migration-guard.ts`), which throws
       * `NOT_FOUND` before doing anything.
       *
       * Defaults to `'deny'`, which is the conservative reading: `notes.*` and
       * `tasks.subscribe` guard with `assertMigrationAccessIfKnown`, which returns
       * *silently* for a migration that does not exist — so for those, passing an
       * unknown id through would let a caller write a note against an id that
       * names nothing. A new entry that says nothing here costs a misleading log
       * line, not an unauthorized write.
       */
      readonly unknownId?: 'deny' | 'unattributable';
    }
  /** `input[field]` is an execution instance id; the migration owns it. */
  | { readonly from: 'executionId'; readonly field: string }
  /** `input[field]` is a task token; `TaskMetadata.migrationId` owns it. */
  | { readonly from: 'taskToken'; readonly field: string }
  /** `instanceId` + `itemId` identify a work item, and through it a migration. */
  | { readonly from: 'instanceItem' };

/** How an engine task (`<engine>:<task>`) is identified in a request. */
export type TaskLocator =
  /** `instanceId` + `itemId` → task token → engine and task name. */
  | { readonly from: 'instanceItem' }
  /** `input[field]` is already a fully-qualified `<engine>:<task>` name. */
  | { readonly from: 'taskName'; readonly field: string };

/** Which read filter a list procedure applies to its own results (R10). */
export type FilterKind =
  | 'migrations'
  | 'executions'
  | 'tasks'
  | 'taskDefinitions'
  | 'resources'
  | 'metrics';

export type PolicyEntry =
  /**
   * No authorization at all. Reserved for procedures that carry no privilege:
   * health checks, the caller's own identity and session, and the demo echo.
   */
  | { readonly kind: 'public'; readonly why: string }
  /** A global action; assignable to system roles only (R4). */
  | { readonly kind: 'global'; readonly permission: PermissionKey }
  /** Scoped to one migration; `migration` says how to find which one. */
  | {
      readonly kind: 'migration';
      readonly permission: PermissionKey;
      readonly migration: MigrationLocator;
    }
  /** Working on a task an engine exposes (R5); resolves `<engine>:<task>`. */
  | {
      readonly kind: 'engineTask';
      readonly task: TaskLocator;
      /** The coarse permission that also admits the caller, if any. */
      readonly permission?: PermissionKey;
    }
  /**
   * Authenticated, but row-level: the procedure returns only what the caller may
   * see rather than being denied outright (R10).
   */
  | {
      readonly kind: 'filtered';
      readonly permission: PermissionKey;
      readonly filter: FilterKind;
    }
  /**
   * Not user-facing: an engine or the orchestrator calling back. Authenticated by
   * the task token it carries — a secret UUID the task store issued — not by user
   * permissions. Declared explicitly so it is a decision rather than an oversight
   * (defect D4).
   */
  | { readonly kind: 'callback'; readonly why: string };

/** A tRPC procedure path, keyed exactly as `opts.path`. */
export type ProcedurePath = string;

export const POLICY: Record<ProcedurePath, PolicyEntry> = {
  // ---------------------------------------------------------------- public
  healthcheck: { kind: 'public', why: 'Liveness probe; carries no data.' },
  echo: {
    kind: 'public',
    why: 'Demo procedure; echoes its input back and touches nothing else.',
  },
  echoSubscription: {
    kind: 'public',
    why: 'Demo subscription; emits a counter and touches nothing else.',
  },
  'system.version': {
    kind: 'public',
    why: 'The build version, shown in the UI shell to every signed-in user.',
  },
  'users.getCurrentUser': {
    kind: 'public',
    why: "The caller's own identity and permissions.",
  },
  'users.logOut': {
    kind: 'public',
    why: "Ends the caller's own session.",
  },
  // Design §9.1: the UI shell's bootstrap, not engine administration. It names the
  // engines that are running and where their pilets live — which every signed-in
  // user learns from the first migration they open — and carries none of the
  // administrative payload `platform:engine.view` protects. Without a `public`
  // bootstrap read a user with no global permissions could not load the shell at
  // all, which under enforcement means no app rather than a smaller app.
  'engines.listPilets': {
    kind: 'public',
    why: 'The UI shell bootstrap: which engines are ready and where their pilets are served from.',
  },
  'resources.getRegistryStatus': {
    kind: 'public',
    why: 'Reports whether the resource registry is available, so the UI can explain missing data.',
  },
  // Gating this one would be self-defeating: an unreadable permission store is
  // exactly when every gated procedure refuses, and it is what the console needs to
  // read to say so (§7.4) instead of showing "you do not have access" everywhere.
  'permissions.getStoreStatus': {
    kind: 'public',
    why: 'Reports whether the permission store is readable, so the UI can explain a platform-wide refusal.',
  },
  // The shape of this table, not its subjects: which permission gates which endpoint.
  // The console reads it so a control can be gated on the permission its own call is
  // checked against instead of a hand-copied string, which is how gates drift.
  'system.actionPermissions': {
    kind: 'public',
    why: 'Describes which permission each endpoint requires, so the UI can gate controls without restating the policy.',
  },

  // --------------------------------------------------------------- engines
  'engines.listEngines': { kind: 'global', permission: 'platform:engine.view' },
  'engines.getEngine': { kind: 'global', permission: 'platform:engine.view' },
  'engines.getEngineConfig': {
    kind: 'global',
    permission: 'platform:engine.view',
  },
  'engines.listMcpTools': {
    kind: 'global',
    permission: 'platform:engine.view',
  },
  'engines.onEngineProgress': {
    kind: 'global',
    permission: 'platform:engine.view',
  },
  'engines.registerEngine': {
    kind: 'global',
    permission: 'platform:engine.register',
  },
  'engines.startEngine': {
    kind: 'global',
    permission: 'platform:engine.start',
  },
  'engines.stopEngine': { kind: 'global', permission: 'platform:engine.stop' },
  'engines.reloadEngine': {
    kind: 'global',
    permission: 'platform:engine.reload',
  },
  'engines.deleteEngine': {
    kind: 'global',
    permission: 'platform:engine.delete',
  },
  'engines.changeEngineVersion': {
    kind: 'global',
    permission: 'platform:engine.changeVersion',
  },
  'engines.updateEngineConfig': {
    kind: 'global',
    permission: 'platform:engine.config.edit',
  },
  'dockerImages.list': {
    kind: 'global',
    // The image list exists to register and version engines, so it follows the
    // engine read permission rather than having one of its own.
    permission: 'platform:engine.view',
  },

  // ------------------------------------------------------------- workflows
  // Listing workflows and reading one is what *creating a migration* needs, so these
  // two carry the narrow key the Users role holds — not `platform:workflow.view`,
  // which gates the Workflows administration page and its authoring reads. A holder of
  // `platform:workflow.*` has both.
  'workflows.list': { kind: 'global', permission: 'platform:workflow.choose' },
  'workflows.get': { kind: 'global', permission: 'platform:workflow.choose' },
  'workflows.listVersions': {
    kind: 'global',
    permission: 'platform:workflow.view',
  },
  'workflows.export': { kind: 'global', permission: 'platform:workflow.view' },
  'workflows.create': {
    kind: 'global',
    permission: 'platform:workflow.create',
  },
  'workflows.update': { kind: 'global', permission: 'platform:workflow.edit' },
  'workflows.clone': { kind: 'global', permission: 'platform:workflow.edit' },
  'workflows.delete': {
    kind: 'global',
    permission: 'platform:workflow.delete',
  },
  'workflows.deleteVersion': {
    kind: 'global',
    permission: 'platform:workflow.delete',
  },

  // ------------------------------------------------------------ migrations
  // Creating, deleting, starting and cancelling migrations are global actions
  // (R4): they are about the collection, not about one migration's membership.
  'migrations.create': {
    kind: 'global',
    permission: 'platform:migration.create',
  },
  'migrations.delete': {
    kind: 'global',
    permission: 'platform:migration.delete',
  },
  'migrations.start': {
    kind: 'global',
    permission: 'platform:migration.start',
  },

  'migrations.getMigration': {
    kind: 'migration',
    permission: 'migration:details.view',
    migration: {
      from: 'input',
      field: 'migrationId',
      unknownId: 'unattributable',
    },
  },
  // Cancelling is a status change made through `update`. Stage 5 additionally
  // requires `platform:migration.cancel` for that transition; the entry here is
  // the permission every other edit needs.
  'migrations.update': {
    kind: 'migration',
    permission: 'migration:details.edit',
    migration: {
      from: 'input',
      field: 'migrationId',
      unknownId: 'unattributable',
    },
  },
  'migrations.planWaves': {
    kind: 'migration',
    permission: 'migration:wave.plan',
    migration: {
      from: 'input',
      field: 'migrationId',
      unknownId: 'unattributable',
    },
  },
  'migrations.draftWavePlan': {
    kind: 'migration',
    permission: 'migration:wave.plan',
    migration: {
      from: 'input',
      field: 'migrationId',
      unknownId: 'unattributable',
    },
  },
  'migrations.clearDraftWavePlan': {
    kind: 'migration',
    permission: 'migration:wave.plan',
    migration: {
      from: 'input',
      field: 'migrationId',
      unknownId: 'unattributable',
    },
  },
  'migrations.startWave': {
    kind: 'migration',
    permission: 'migration:wave.start',
    migration: {
      from: 'input',
      field: 'migrationId',
      unknownId: 'unattributable',
    },
  },
  'migrations.get': {
    kind: 'migration',
    permission: 'migration:details.view',
    migration: { from: 'executionId', field: 'instanceId' },
  },
  'migrations.getEngines': {
    kind: 'migration',
    permission: 'migration:details.view',
    migration: { from: 'executionId', field: 'instanceId' },
  },
  'migrations.subscribeState': {
    kind: 'migration',
    permission: 'migration:details.view',
    migration: { from: 'executionId', field: 'instanceId' },
  },
  // The workflow a migration runs is part of *that migration* for a member: the task
  // board and phase diagram are drawn from it. `workflows.get` remains the authoring
  // read, gated globally.
  'migrations.getWorkflow': {
    kind: 'migration',
    permission: 'migration:details.view',
    migration: {
      from: 'input',
      field: 'migrationId',
      unknownId: 'unattributable',
    },
  },
  'migrations.listMigrations': {
    kind: 'filtered',
    permission: 'migration:details.view',
    filter: 'migrations',
  },
  'migrations.list': {
    kind: 'filtered',
    permission: 'migration:details.view',
    filter: 'executions',
  },
  // Working on a work item runs an engine task, so the permission is the task's
  // own `<engine>:<task>` name (R5), resolved from the item being invoked.
  'migrations.invoke': {
    kind: 'engineTask',
    task: { from: 'instanceItem' },
  },
  'migrations.asyncTaskCallback': {
    kind: 'callback',
    why: 'An engine completing an async task, authenticated by the task token it was issued.',
  },
  'migrations.userTaskCallback': {
    kind: 'callback',
    why: 'The orchestrator completing a user task, authenticated by the task token.',
  },

  // ----------------------------------------------------------------- tasks
  'tasks.list': {
    kind: 'filtered',
    permission: 'migration:details.view',
    filter: 'tasks',
  },
  'tasks.get': {
    kind: 'migration',
    permission: 'migration:details.view',
    migration: { from: 'taskToken', field: 'token' },
  },
  'tasks.subscribe': {
    kind: 'migration',
    permission: 'migration:details.view',
    migration: { from: 'input', field: 'migrationId' },
  },
  'taskDefinitions.list': {
    kind: 'filtered',
    // The definition catalogue describes what engines expose; Stage 7 narrows the
    // rows to the tasks the caller may actually run.
    permission: 'platform:engine.view',
    filter: 'taskDefinitions',
  },
  'taskDefinitions.get': {
    kind: 'engineTask',
    task: { from: 'taskName', field: 'name' },
    permission: 'platform:engine.view',
  },

  // ----------------------------------------------------------------- notes
  'notes.list': {
    kind: 'migration',
    permission: 'migration:note.view',
    migration: { from: 'input', field: 'migrationId' },
  },
  'notes.create': {
    kind: 'migration',
    permission: 'migration:note.write',
    migration: { from: 'input', field: 'migrationId' },
  },
  'notes.update': {
    kind: 'migration',
    permission: 'migration:note.write',
    migration: { from: 'input', field: 'migrationId' },
  },
  'notes.delete': {
    kind: 'migration',
    permission: 'migration:note.write',
    migration: { from: 'input', field: 'migrationId' },
  },

  // ------------------------------------------------------------- resources
  'resources.list': {
    kind: 'filtered',
    permission: 'migration:resource.view',
    filter: 'resources',
  },
  'resources.tagResource': {
    kind: 'migration',
    permission: 'migration:resource.tag',
    migration: { from: 'executionId', field: 'executionId' },
  },
  'resources.untagResource': {
    kind: 'migration',
    permission: 'migration:resource.tag',
    migration: { from: 'executionId', field: 'executionId' },
  },
  'resources.listDimensions': {
    kind: 'global',
    permission: 'platform:metric.view',
  },
  // Aggregates span executions, so they are scoped by pushing the caller's
  // visible executions into the query rather than by denying the call (§7.2).
  'resources.listDimensionValues': {
    kind: 'filtered',
    permission: 'platform:metric.view',
    filter: 'metrics',
  },
  'resources.getMetricData': {
    kind: 'filtered',
    permission: 'platform:metric.view',
    filter: 'metrics',
  },
  'resources.listDashboards': {
    kind: 'global',
    permission: 'platform:dashboard.view',
  },
  // A single upsert, so the path cannot distinguish create from edit; Stage 6
  // adds dashboard ownership on top of this.
  'resources.saveDashboard': {
    kind: 'global',
    permission: 'platform:dashboard.edit',
  },
  'resources.deleteDashboard': {
    kind: 'global',
    permission: 'platform:dashboard.delete',
  },

  // ----------------------------------------------------- role management
  // The caller's own permissions, like `users.getCurrentUser`: it reveals nothing
  // they do not already have, and the UI needs it to gate itself.
  'permissions.getEffective': {
    kind: 'public',
    why: "The caller's own effective permissions, for the UI to gate itself with.",
  },
  'permissions.listMigrationRoles': {
    kind: 'migration',
    permission: 'migration:role.manage',
    migration: {
      from: 'input',
      field: 'migrationId',
      unknownId: 'unattributable',
    },
  },
  'permissions.createMigrationRole': {
    kind: 'migration',
    permission: 'migration:role.manage',
    migration: {
      from: 'input',
      field: 'migrationId',
      unknownId: 'unattributable',
    },
  },
  'permissions.updateMigrationRole': {
    kind: 'migration',
    permission: 'migration:role.manage',
    migration: {
      from: 'input',
      field: 'migrationId',
      unknownId: 'unattributable',
    },
  },
  'permissions.setMigrationRolePermissions': {
    kind: 'migration',
    permission: 'migration:role.manage',
    migration: {
      from: 'input',
      field: 'migrationId',
      unknownId: 'unattributable',
    },
  },
  'permissions.deleteMigrationRole': {
    kind: 'migration',
    permission: 'migration:role.manage',
    migration: {
      from: 'input',
      field: 'migrationId',
      unknownId: 'unattributable',
    },
  },
  'permissions.assignMigrationRole': {
    kind: 'migration',
    permission: 'migration:role.assign',
    migration: {
      from: 'input',
      field: 'migrationId',
      unknownId: 'unattributable',
    },
  },
  'permissions.revokeMigrationRole': {
    kind: 'migration',
    permission: 'migration:role.assign',
    migration: {
      from: 'input',
      field: 'migrationId',
      unknownId: 'unattributable',
    },
  },
  'permissions.listMigrationMembers': {
    kind: 'migration',
    permission: 'migration:role.assign',
    migration: {
      from: 'input',
      field: 'migrationId',
      unknownId: 'unattributable',
    },
  },
  // Scoped to the migration the caller is assigning within, so a Migration Admin
  // — who holds no global permission — can still see who they may add.
  'permissions.listUsers': {
    kind: 'migration',
    permission: 'migration:role.assign',
    migration: {
      from: 'input',
      field: 'migrationId',
      unknownId: 'unattributable',
    },
  },
  'permissions.listPermissionChoices': {
    kind: 'migration',
    permission: 'migration:role.manage',
    migration: {
      from: 'input',
      field: 'migrationId',
      unknownId: 'unattributable',
    },
  },
  'permissions.createMigrationPermission': {
    kind: 'migration',
    permission: 'migration:permission.manage',
    migration: {
      from: 'input',
      field: 'migrationId',
      unknownId: 'unattributable',
    },
  },
  'permissions.deleteMigrationPermission': {
    kind: 'migration',
    permission: 'migration:permission.manage',
    migration: {
      from: 'input',
      field: 'migrationId',
      unknownId: 'unattributable',
    },
  },

  // Platform-wide roles (R8). Reading which roles exist and what they grant is
  // role *management*; changing who holds one is role *assignment* — the same
  // split the migration-scoped endpoints above use.
  'permissions.listSystemRoles': {
    kind: 'global',
    permission: 'platform:role.manage',
  },
  'permissions.listSystemRoleMembers': {
    kind: 'global',
    permission: 'platform:role.assign',
  },
  'permissions.listSystemUsers': {
    kind: 'global',
    permission: 'platform:role.assign',
  },
  'permissions.assignSystemRole': {
    kind: 'global',
    permission: 'platform:role.assign',
  },
  'permissions.revokeSystemRole': {
    kind: 'global',
    permission: 'platform:role.assign',
  },
  // Changing what a role grants is role *management*, the same split the
  // migration-scoped endpoints use.
  'permissions.setSystemRolePermissions': {
    kind: 'global',
    permission: 'platform:role.manage',
  },
  'permissions.listGlobalPermissionChoices': {
    kind: 'global',
    permission: 'platform:role.manage',
  },

  // Migration role templates: the sets of roles a new migration is seeded with.
  // Reading the templates and what they grant is administration; *choosing* one is
  // part of creating a migration, so the choices read is gated on that instead —
  // the same split as `engines.listPilets` (design §9.1).
  'roleTemplates.list': {
    kind: 'global',
    permission: 'platform:roleTemplate.view',
  },
  'roleTemplates.listPermissionChoices': {
    kind: 'global',
    permission: 'platform:roleTemplate.view',
  },
  'roleTemplates.listChoices': {
    kind: 'global',
    permission: 'platform:migration.create',
  },
  'roleTemplates.create': {
    kind: 'global',
    permission: 'platform:roleTemplate.manage',
  },
  'roleTemplates.rename': {
    kind: 'global',
    permission: 'platform:roleTemplate.manage',
  },
  'roleTemplates.duplicate': {
    kind: 'global',
    permission: 'platform:roleTemplate.manage',
  },
  'roleTemplates.delete': {
    kind: 'global',
    permission: 'platform:roleTemplate.manage',
  },
  'roleTemplates.setDefault': {
    kind: 'global',
    permission: 'platform:roleTemplate.manage',
  },
  'roleTemplates.createRole': {
    kind: 'global',
    permission: 'platform:roleTemplate.manage',
  },
  'roleTemplates.updateRole': {
    kind: 'global',
    permission: 'platform:roleTemplate.manage',
  },
  'roleTemplates.setRolePermissions': {
    kind: 'global',
    permission: 'platform:roleTemplate.manage',
  },
  'roleTemplates.deleteRole': {
    kind: 'global',
    permission: 'platform:roleTemplate.manage',
  },

  // ---------------------------------------------------------------- system
  'kiroCredentials.getStatus': {
    kind: 'global',
    permission: 'platform:system.settings.view',
  },
  'kiroCredentials.update': {
    kind: 'global',
    permission: 'platform:system.settings.edit',
  },
};

/**
 * Permissions that exist in the catalogue but gate no endpoint **yet**, each with
 * the reason. `policy.test.ts` asserts this list is exact, so a key that stops
 * being used shows up as a test failure rather than rotting silently.
 */
export const NOT_YET_ENFORCED: Readonly<Record<string, string>> = {
  'platform:workflow.execute':
    'Running a workflow happens through migrations.create / migrations.start, gated by platform:migration.create / .start. Kept for a future direct-execution endpoint.',
  'platform:dashboard.create':
    'resources.saveDashboard is a single upsert, so create and edit cannot be told apart from the path; it is gated by platform:dashboard.edit.',
  'platform:migration.cancel':
    'Cancelling is a status transition inside migrations.update, which is gated by migration:details.edit — so no endpoint consults this key. Whoever may edit a migration may cancel it. Kept for a dedicated cancel endpoint; the UI gates its Cancel control on migration:details.edit to match what is actually checked.',
  'platform:migration.viewAll':
    'Read filtering (Stage 6) is what consults it, rather than a single endpoint.',
  'migration:dashboard.apply':
    'Applying dashboards to a migration is a field of migrations.update, gated by migration:details.edit. Making this key live means splitting it into its own endpoint; until then granting it has no effect — and the role editor does still offer it, since it filters by scope rather than by whether a key is live.',
};

/** The policy entry for a path, or undefined when the path is unknown. */
export function policyFor(path: string): PolicyEntry | undefined {
  return POLICY[path];
}
