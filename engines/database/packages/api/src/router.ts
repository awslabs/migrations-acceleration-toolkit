/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  discovery,
  getDiscoveryState,
  uploadInventoryCsv,
  getInventory,
  updateInventoryRecord,
  submitInventory,
  listTargetRegions,
  getInventoryTemplate,
  getInventoryTemplateDescription,
  getInventoryFieldDocs,
} from './procedures/discovery.js';
import {
  reviewInventory,
  getReviewInventoryState,
  getReviewInventory,
  getInventoryByRevision,
  submitReviewInventory,
} from './procedures/review-inventory.js';
import {
  assessment,
  getAssessmentState,
  assessmentProgress,
} from './procedures/assessment.js';
import {
  reviewAssessment,
  getReviewAssessmentState,
  getReviewAssessmentInventory,
  getReviewAssessmentReport,
  updateReviewAssessmentRecord,
  resetReviewAssessmentInventory,
  submitReviewAssessment,
  reviewAssessmentProgress,
  getPricingCalculatorEstimate,
} from './procedures/review-assessment.js';
import {
  reviewAssessmentIssues,
  getReviewAssessmentIssuesState,
  getReviewAssessmentIssuesInventory,
  updateReviewAssessmentIssuesRecord,
  submitReviewAssessmentIssues,
} from './procedures/review-assessment-issues.js';
import {
  configureExecutionSettings,
  getConfigureExecutionSettingsState,
  getConfigureExecutionSettingsDatabases,
  getConfigureExecutionSettingsWaveModes,
  updateConfigureExecutionSettings,
  submitConfigureExecutionSettings,
} from './procedures/configure-execution-settings.js';
import { getRevisionHistory } from './procedures/revision-history.js';
import {
  generateIac,
  getGenerateIacState,
  generateIacProgress,
  getGenerateIacFiles,
  getGenerateIacFileContent,
  updateGenerateIacFile,
  getGenerateIacDownload,
} from './procedures/generate-iac.js';
import {
  reviewRefineIac,
  getReviewRefineIacState,
  getReviewRefineIacFiles,
  getReviewRefineIacFileContent,
  updateReviewRefineIacFile,
  resetReviewRefineIac,
  getReviewRefineIacDownload,
  submitReviewRefineIac,
  agentRefineIac,
  getAgentRefineIacStatus,
  agentRefineIacProgress,
} from './procedures/review-refine-iac.js';
import {
  deployInfrastructure,
  getDeployInfrastructureState,
  getDeployInfrastructureDatabases,
  getDeployInfrastructureGuidance,
  proceedDeployInfrastructure,
} from './procedures/deploy-infrastructure.js';
import {
  dataMigration,
  getDataMigrationState,
  getDataMigrationGuidance,
  proceedDataMigration,
} from './procedures/data-migration.js';
import {
  testValidate,
  getTestValidateState,
  getTestValidateGuidance,
  proceedTestValidate,
} from './procedures/test-validate.js';
import {
  ua1DbaQuiesce,
  ub1SourceDdl,
  a1DataPumpExport,
  u2UploadDmp,
  a2ImportToRds,
  ub2PauseTargetTriggers,
  ab3StartDmsCdc,
  aq7ReadinessEval,
  uq7CutoverApproval,
  uq7qQuiesceSource,
  af1FinalCdcWait,
  uf2aReportSourceValidation,
  af3DataValidation,
  ua3AppTesting,
  f2BringOnline,
  uf4Release,
} from './procedures/oracle-execution-tasks.js';
import {
  sqlServerConnectToTarget,
  sqlServerSetUpServers,
  sqlServerCheckServers,
  sqlServerFullBackup,
  sqlServerRestore,
  sqlServerRestoreLogs,
  sqlServerReadyToCutOver,
  sqlServerRetryStep,
  sqlServerManualFullBackup,
  sqlServerMigrateToCutover,
  sqlServerPrepareRds,
  sqlServerStopApplications,
  sqlServerFinalLogBackup,
  sqlServerFinishRestore,
  sqlServerManualFinalLogBackup,
  sqlServerFinishMigration,
  sqlServerSwitchApplications,
  sqlServerCleanUp,
} from './procedures/sqlserver-execution-tasks.js';
import { getLatestInventory } from './procedures/migration-state.js';
import { getConfig, onConfigChange } from './procedures/config.js';
import {
  listConnections,
  getConnectionProcedure,
  createConnectionProcedure,
  updateConnectionProcedure,
  deleteConnectionProcedure,
  testConnection,
  generateUserScript,
  provisionUserProcedure,
  checkPermissionsProcedure,
  startCollectionProcedure,
  getCollectionState,
  collectionProgress,
} from './procedures/oracle-collector.js';
import {
  listConnections as listSqlServerConnections,
  getConnectionProcedure as getSqlServerConnectionProcedure,
  createConnectionProcedure as createSqlServerConnectionProcedure,
  updateConnectionProcedure as updateSqlServerConnectionProcedure,
  deleteConnectionProcedure as deleteSqlServerConnectionProcedure,
  testConnection as testSqlServerConnection,
  generateUserScript as generateSqlServerUserScript,
  provisionUserProcedure as provisionSqlServerUserProcedure,
  checkPermissionsProcedure as checkSqlServerPermissionsProcedure,
  startCollectionProcedure as startSqlServerCollectionProcedure,
  getCollectionState as getSqlServerCollectionState,
  collectionProgress as sqlServerCollectionProgress,
} from './procedures/sqlserver-collector.js';
import { t } from './init.js';
import { waveRosterSummary } from './procedures/oracle-wave-roster-summary.js';

export const router = t.router;

export const appRouter = router({
  // Discovery task subrouter
  discovery: router({
    init: discovery,
    getState: getDiscoveryState,
    uploadCsv: uploadInventoryCsv,
    getInventory,
    updateRecord: updateInventoryRecord,
    submit: submitInventory,
    listTargetRegions,
    getRevisionHistory,
    getTemplate: getInventoryTemplate,
    getTemplateDescription: getInventoryTemplateDescription,
    getFieldDocs: getInventoryFieldDocs,
  }),

  // Review Inventory task subrouter
  reviewInventory: router({
    init: reviewInventory,
    getState: getReviewInventoryState,
    getInventory: getReviewInventory,
    getInventoryByRevision,
    submit: submitReviewInventory,
  }),

  // Assessment task subrouter
  assessment: router({
    init: assessment,
    getState: getAssessmentState,
    progress: assessmentProgress,
  }),

  // Review Assessment task subrouter (review recommendations after successful assessment)
  reviewAssessment: router({
    init: reviewAssessment,
    getState: getReviewAssessmentState,
    getInventory: getReviewAssessmentInventory,
    getReport: getReviewAssessmentReport,
    updateRecord: updateReviewAssessmentRecord,
    resetInventory: resetReviewAssessmentInventory,
    submit: submitReviewAssessment,
    progress: reviewAssessmentProgress,
    getPricingCalculatorEstimate,
  }),

  // Review Assessment Issues task subrouter (review/fix failed assessment records)
  reviewAssessmentIssues: router({
    init: reviewAssessmentIssues,
    getState: getReviewAssessmentIssuesState,
    getInventory: getReviewAssessmentIssuesInventory,
    updateRecord: updateReviewAssessmentIssuesRecord,
    submit: submitReviewAssessmentIssues,
  }),

  // Configure Execution Settings task subrouter (per-database execution
  // mode, cutover readiness thresholds and Target AWS account, after Review
  // recommended migration)
  configureExecutionSettings: router({
    init: configureExecutionSettings,
    getState: getConfigureExecutionSettingsState,
    getDatabases: getConfigureExecutionSettingsDatabases,
    getWaveModes: getConfigureExecutionSettingsWaveModes,
    update: updateConfigureExecutionSettings,
    submit: submitConfigureExecutionSettings,
  }),

  // Generate IaC task subrouter
  generateIac: router({
    init: generateIac,
    getState: getGenerateIacState,
    progress: generateIacProgress,
    getFiles: getGenerateIacFiles,
    getFileContent: getGenerateIacFileContent,
    updateFile: updateGenerateIacFile,
    getDownload: getGenerateIacDownload,
  }),

  // Review & Refine IaC task subrouter
  reviewRefineIac: router({
    init: reviewRefineIac,
    getState: getReviewRefineIacState,
    getFiles: getReviewRefineIacFiles,
    getFileContent: getReviewRefineIacFileContent,
    updateFile: updateReviewRefineIacFile,
    reset: resetReviewRefineIac,
    getDownload: getReviewRefineIacDownload,
    submit: submitReviewRefineIac,
    agentRefine: agentRefineIac,
    getAgentRefineStatus: getAgentRefineIacStatus,
    agentRefineProgress: agentRefineIacProgress,
  }),

  // Deploy Infrastructure task subrouter
  deployInfrastructure: router({
    init: deployInfrastructure,
    getState: getDeployInfrastructureState,
    getGuidance: getDeployInfrastructureGuidance,
    getDatabases: getDeployInfrastructureDatabases,
    proceed: proceedDeployInfrastructure,
  }),

  // Data Migration task subrouter: the Migrate data step of an Oracle wave
  // the DBA migrates by hand, and of the mixed Oracle and SQL Server workflow.
  dataMigration: router({
    init: dataMigration,
    getState: getDataMigrationState,
    getGuidance: getDataMigrationGuidance,
    proceed: proceedDataMigration,
  }),

  // Test & Validate task subrouter: the step after Migrate data, in the same
  // workflows.
  testValidate: router({
    init: testValidate,
    getState: getTestValidateState,
    getGuidance: getTestValidateGuidance,
    proceed: proceedTestValidate,
  }),

  // The execution workflows' tasks: Oracle's Hybrid waves, then SQL Server's.
  execution: router({
    // Counts behind the Oracle gateways that may skip a branch (R1, R2)
    waveRosterSummary: router({ init: waveRosterSummary }),
    // Each Oracle method's first step: DataPump + DMS, then DataPump only
    ua1DbaQuiesce: router(ua1DbaQuiesce),
    ub1SourceDdl: router(ub1SourceDdl),
    // The initial load both methods share: export, upload, import
    a1DataPumpExport: router(a1DataPumpExport),
    u2UploadDmp: router(u2UploadDmp),
    a2ImportToRds: router(a2ImportToRds),
    ub2PauseTargetTriggers: router(ub2PauseTargetTriggers),
    // DataPump + DMS after the import: CDC, cutover readiness, final CDC wait
    ab3StartDmsCdc: router(ab3StartDmsCdc),
    aq7ReadinessEval: router(aq7ReadinessEval),
    uq7CutoverApproval: router(uq7CutoverApproval),
    uq7qQuiesceSource: router(uq7qQuiesceSource),
    af1FinalCdcWait: router(af1FinalCdcWait),
    // Both methods' last steps: validate, decide, switch, release. A failed
    // data validation goes to uf2aReportSourceValidation.
    uf2aReportSourceValidation: router(uf2aReportSourceValidation),
    af3DataValidation: router(af3DataValidation),
    ua3AppTesting: router(ua3AppTesting),
    f2BringOnline: router(f2BringOnline),
    uf4Release: router(uf4Release),
    sqlServerConnectToTarget: router(sqlServerConnectToTarget),
    sqlServerSetUpServers: router(sqlServerSetUpServers),
    sqlServerCheckServers: router(sqlServerCheckServers),
    sqlServerFullBackup: router(sqlServerFullBackup),
    sqlServerRestore: router(sqlServerRestore),
    sqlServerRestoreLogs: router(sqlServerRestoreLogs),
    sqlServerReadyToCutOver: router(sqlServerReadyToCutOver),
    sqlServerRetryStep: router(sqlServerRetryStep),
    sqlServerManualFullBackup: router(sqlServerManualFullBackup),
    sqlServerMigrateToCutover: router(sqlServerMigrateToCutover),
    sqlServerPrepareRds: router(sqlServerPrepareRds),
    sqlServerStopApplications: router(sqlServerStopApplications),
    sqlServerFinalLogBackup: router(sqlServerFinalLogBackup),
    sqlServerFinishRestore: router(sqlServerFinishRestore),
    sqlServerManualFinalLogBackup: router(sqlServerManualFinalLogBackup),
    sqlServerFinishMigration: router(sqlServerFinishMigration),
    sqlServerSwitchApplications: router(sqlServerSwitchApplications),
    sqlServerCleanUp: router(sqlServerCleanUp),
  }),

  // Migration-level queries (no task token required)
  migration: router({
    getLatestInventory,
  }),

  // Engine configuration exposed to the pilet (values + live change signal).
  config: router({
    get: getConfig,
    onChange: onConfigChange,
  }),

  // Database Collector subrouter
  collector: router({
    oracle: router({
      listConnections,
      getConnection: getConnectionProcedure,
      createConnection: createConnectionProcedure,
      updateConnection: updateConnectionProcedure,
      deleteConnection: deleteConnectionProcedure,
      testConnection,
      generateUserScript,
      provisionUser: provisionUserProcedure,
      checkPermissions: checkPermissionsProcedure,
      startCollection: startCollectionProcedure,
      getCollectionState,
      collectionProgress,
    }),
    sqlServer: router({
      listConnections: listSqlServerConnections,
      getConnection: getSqlServerConnectionProcedure,
      createConnection: createSqlServerConnectionProcedure,
      updateConnection: updateSqlServerConnectionProcedure,
      deleteConnection: deleteSqlServerConnectionProcedure,
      testConnection: testSqlServerConnection,
      generateUserScript: generateSqlServerUserScript,
      provisionUser: provisionSqlServerUserProcedure,
      checkPermissions: checkSqlServerPermissionsProcedure,
      startCollection: startSqlServerCollectionProcedure,
      getCollectionState: getSqlServerCollectionState,
      collectionProgress: sqlServerCollectionProgress,
    }),
  }),
});

export type AppRouter = typeof appRouter;
