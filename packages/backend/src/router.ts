/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  asyncTaskCallback,
  clearDraftWavePlan,
  createMigration,
  deleteMigration,
  draftWavePlan,
  getExecutionEngines,
  getExecutionInstance,
  getMigration,
  getMigrationWorkflow,
  invokeExecutionInstanceItem,
  listExecutionInstances,
  listMigrations,
  planWaves,
  startExecutionInstance,
  startWave,
  subscribeExecutionState,
  updateMigration,
  userTaskCallback,
} from './procedures/migrations/index.js';
import {
  changeEngineVersion,
  deleteEngine,
  getEngine,
  getEngineConfig,
  listEnginePilets,
  listEngines,
  listMcpTools,
  onEngineProgress,
  registerEngine,
  reloadEngine,
  startEngine,
  stopEngine,
  updateEngineConfig,
} from './procedures/engines.js';
import {
  cloneWorkflowVersion,
  createWorkflow,
  deleteWorkflow,
  deleteWorkflowVersion,
  exportWorkflowVersion,
  getWorkflow,
  listWorkflowVersions,
  listWorkflows,
  updateWorkflow,
} from './procedures/workflows/index.js';
import {
  createNote,
  deleteNote,
  listNotes,
  updateNote,
} from './procedures/notes/index.js';
import {
  deleteDashboard,
  getMetricData,
  listDashboards,
  listDimensionValues,
  getRegistryStatus,
  listDimensions,
  listResources,
  saveDashboard,
  tagResource,
  untagResource,
} from './procedures/resources/index.js';
import { getCurrentUser, logOut } from './procedures/users/users.js';
import {
  assignMigrationRole,
  assignSystemRole,
  createMigrationPermission,
  createMigrationRole,
  deleteMigrationPermission,
  deleteMigrationRole,
  getEffectivePermissions,
  getStoreStatus as getPermissionStoreStatus,
  listDirectoryUsersProcedure,
  listGlobalPermissionChoices,
  listMigrationMembers,
  listMigrationRoles,
  listPermissionChoices,
  listSystemRoleMembers,
  listSystemRoles,
  listSystemUsers,
  revokeMigrationRole,
  revokeSystemRole,
  setMigrationRolePermissions,
  setSystemRolePermissions,
  updateMigrationRole,
} from './procedures/permissions/index.js';
import {
  createRoleTemplate,
  createTemplateRole,
  deleteRoleTemplate,
  deleteTemplateRole,
  duplicateRoleTemplate,
  listRoleTemplateChoices,
  listRoleTemplates,
  listTemplatePermissionChoices,
  renameRoleTemplate,
  setDefaultRoleTemplate,
  setTemplateRolePermissions,
  updateTemplateRole,
} from './procedures/permissions/role-templates.js';
import {
  getKiroApiKeyStatus,
  updateKiroApiKey,
} from './procedures/kiro-credentials.js';
import {
  getTask,
  listTasks,
  subscribeTasks,
} from './procedures/tasks/index.js';
import {
  getTask as getTaskDefinition,
  listTasks as listTaskDefinitions,
} from './procedures/task-definitions/index.js';

import { echo } from './procedures/echo.js';
import { echoSubscription } from './procedures/echo-subscription.js';
import { getActionPermissions, getVersion } from './procedures/system.js';
import { healthcheck } from './procedures/healthcheck.js';
import { listDockerImages } from './procedures/docker-images.js';
import { t } from './init.js';

export const router = t.router;

export const appRouter = router({
  echo,
  echoSubscription,
  healthcheck,
  system: router({
    version: getVersion,
    // What each call requires, so a UI control can be gated on the permission its own
    // call is checked against rather than on a hand-copied string.
    actionPermissions: getActionPermissions,
  }),
  dockerImages: router({
    list: listDockerImages,
  }),
  engines: router({
    listPilets: listEnginePilets,
    listEngines,
    getEngine,
    registerEngine,
    stopEngine,
    startEngine,
    reloadEngine,
    changeEngineVersion,
    deleteEngine,
    listMcpTools,
    onEngineProgress,
    getEngineConfig,
    updateEngineConfig,
  }),
  workflows: router({
    create: createWorkflow,
    update: updateWorkflow,
    get: getWorkflow,
    list: listWorkflows,
    listVersions: listWorkflowVersions,
    delete: deleteWorkflow,
    deleteVersion: deleteWorkflowVersion,
    clone: cloneWorkflowVersion,
    export: exportWorkflowVersion,
  }),
  migrations: router({
    create: createMigration,
    update: updateMigration,
    delete: deleteMigration,
    getMigration,
    // The workflow this migration runs, for its own pages (design §9.1's reasoning,
    // applied to workflows): members hold no global workflow permission.
    getWorkflow: getMigrationWorkflow,
    listMigrations,
    planWaves,
    draftWavePlan,
    clearDraftWavePlan,
    startWave,
    start: startExecutionInstance,
    get: getExecutionInstance,
    getEngines: getExecutionEngines,
    list: listExecutionInstances,
    invoke: invokeExecutionInstanceItem,
    asyncTaskCallback,
    userTaskCallback,
    subscribeState: subscribeExecutionState,
  }),
  taskDefinitions: router({
    list: listTaskDefinitions,
    get: getTaskDefinition,
  }),
  tasks: router({
    list: listTasks,
    get: getTask,
    subscribe: subscribeTasks,
  }),
  notes: router({
    create: createNote,
    list: listNotes,
    update: updateNote,
    delete: deleteNote,
  }),
  resources: router({
    list: listResources,
    getRegistryStatus,
    listDimensions,
    listDimensionValues,
    listDashboards,
    saveDashboard,
    deleteDashboard,
    getMetricData,
    tagResource,
    untagResource,
  }),
  kiroCredentials: router({
    update: updateKiroApiKey,
    getStatus: getKiroApiKeyStatus,
  }),
  users: router({
    getCurrentUser: getCurrentUser,
    logOut: logOut,
  }),
  permissions: router({
    getEffective: getEffectivePermissions,
    getStoreStatus: getPermissionStoreStatus,
    listMigrationRoles,
    createMigrationRole,
    updateMigrationRole,
    setMigrationRolePermissions,
    deleteMigrationRole,
    assignMigrationRole,
    revokeMigrationRole,
    listMigrationMembers,
    listUsers: listDirectoryUsersProcedure,
    listPermissionChoices,
    createMigrationPermission,
    deleteMigrationPermission,
    // Platform-wide roles (R8): who holds them, and granting or revoking that.
    listSystemRoles,
    listSystemRoleMembers,
    listSystemUsers,
    assignSystemRole,
    revokeSystemRole,
    setSystemRolePermissions,
    listGlobalPermissionChoices,
  }),
  // The sets of roles a new migration is seeded with. Curated by whoever
  // administers migrations; *chosen* by whoever creates one — which is why the
  // choices read sits beside the administrative one rather than behind it.
  roleTemplates: router({
    list: listRoleTemplates,
    listChoices: listRoleTemplateChoices,
    listPermissionChoices: listTemplatePermissionChoices,
    create: createRoleTemplate,
    rename: renameRoleTemplate,
    duplicate: duplicateRoleTemplate,
    delete: deleteRoleTemplate,
    setDefault: setDefaultRoleTemplate,
    createRole: createTemplateRole,
    updateRole: updateTemplateRole,
    setRolePermissions: setTemplateRolePermissions,
    deleteRole: deleteTemplateRole,
  }),
});

export type AppRouter = typeof appRouter;
