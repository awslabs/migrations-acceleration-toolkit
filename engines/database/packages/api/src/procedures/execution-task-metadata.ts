/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * The execution workflows' task names, Oracle's and SQL Server's. Consumed by
 * `routes/mat.ts` (`/.mat/tasks` metadata) and the structural BPMN test's
 * implementation↔task cross-check, so the BPMN
 * `implementation="mat-database:<name>"` strings and task descriptions cannot
 * drift apart.
 */

export interface ExecutionTaskMetadata {
  /** Matches the BPMN `implementation="mat-database:<name>"` attribute. */
  name: string;
  type: 'user' | 'async' | 'sync';
  description: string;
}

export const EXECUTION_TASK_METADATA: ExecutionTaskMetadata[] = [
  // Before each Oracle gateway that may skip a branch (R1 at the entry, R2 after A2)
  {
    name: 'waveRosterSummary',
    type: 'sync',
    description: 'MAT counts how many of the wave\'s databases still need each branch the workflow can skip (UB1, UA1, the CDC section).',
  },
  // Each Oracle method's first step: DataPump + DMS, then DataPump only, each when any database needs it
  {
    name: 'ua1DbaQuiesce',
    type: 'user',
    description: 'DBA quiesces the source application before DataPump export (DataPump only).',
  },
  {
    name: 'ub1SourceDdl',
    type: 'user',
    description: 'DBA executes source DDL (supplemental logging + DMS user) required for CDC (DataPump + DMS).',
  },
  // The initial load both methods share: export, upload, import
  {
    name: 'a1DataPumpExport',
    type: 'async',
    description: 'MAT runs DataPump Export against the source; with DataPump + DMS the Export is pinned to FLASHBACK_SCN for the CDC start point.',
  },
  {
    name: 'u2UploadDmp',
    type: 'user',
    description: 'DBA uploads the DataPump .dmp file(s) to S3.',
  },
  {
    name: 'a2ImportToRds',
    type: 'async',
    description: 'MAT imports the .dmp into the target RDS instance (S3 → RDS DATA_PUMP_DIR).',
  },
  // Path B after the Import: CDC, Q7 Readiness, F1 drain (§5.3 / §5.5)
  {
    name: 'ub2PauseTargetTriggers',
    type: 'user',
    description: 'DBA disables the migrated schemas\' triggers and scheduler jobs on the Target before CDC starts, so they do not fire on the rows CDC applies (DataPump + DMS). F2 re-enables them.',
  },
  {
    name: 'ab3StartDmsCdc',
    type: 'async',
    description: 'MAT starts the DMS CDC replication task at the exported SCN (DataPump + DMS).',
  },
  {
    name: 'aq7ReadinessEval',
    type: 'async',
    description: 'MAT evaluates cutover readiness (CDC lag, pending changes — advisory).',
  },
  {
    name: 'uq7CutoverApproval',
    type: 'user',
    description: 'DBA reviews the readiness report and approves proceeding to cutover.',
  },
  {
    name: 'uq7qQuiesceSource',
    type: 'user',
    description: 'DBA quiesces the source application ahead of the final cutover.',
  },
  {
    name: 'af1FinalCdcWait',
    type: 'async',
    description: 'MAT waits for the final CDC changes to apply, then stops the replication task.',
  },
  // Both methods' last steps: validate, decide, switch, release
  {
    name: 'uf2aReportSourceValidation',
    type: 'user',
    description: 'Where a failed af3DataValidation comes back: the operator fixes the cause and retries. MAT reads both databases itself, so nothing is entered here.',
  },
  {
    name: 'af3DataValidation',
    type: 'async',
    description: 'MAT validates the migrated data (row count / checksum / PK consistency).',
  },
  {
    name: 'ua3AppTesting',
    type: 'user',
    description: 'DBA reviews the AF3 validation report, optionally tests the application against the target, and decides whether to cut over or export again (both paths).',
  },
  {
    name: 'f2BringOnline',
    type: 'user',
    description: 'DBA switches traffic to the target database — the point of no return.',
  },
  {
    name: 'uf4Release',
    type: 'user',
    description: 'DBA switches the application connection string to complete the release.',
  },
  // SQL Server native backup and restore
  {
    name: 'sqlServerConnectToTarget',
    type: 'user',
    description: "DBA lets MAT reach each server's target VPC: a peering with MAT's VPC where MAT runs in AWS, the Client VPN where it runs on a laptop.",
  },
  {
    name: 'sqlServerSetUpServers',
    type: 'user',
    description: "DBA sets up each source server MAT migrates: MAT's login, the backup destination and the upload.",
  },
  {
    name: 'sqlServerCheckServers',
    type: 'async',
    description: 'MAT checks each source and its RDS target before anything is backed up.',
  },
  {
    name: 'sqlServerFullBackup',
    type: 'async',
    description: 'MAT starts its log backup job and takes a full backup of each migration database while the applications run.',
  },
  {
    name: 'sqlServerRestore',
    type: 'async',
    description: 'MAT restores each full backup into RDS and leaves the database restoring.',
  },
  {
    name: 'sqlServerRestoreLogs',
    type: 'async',
    description: 'MAT restores each new log backup into RDS until the cutover.',
  },
  {
    name: 'sqlServerReadyToCutOver',
    type: 'user',
    description: 'DBA starts the cutover once the restored databases have caught up.',
  },
  {
    name: 'sqlServerRetryStep',
    type: 'user',
    description: 'DBA fixes what a failed SQL Server step reported, then runs it again.',
  },
  {
    name: 'sqlServerManualFullBackup',
    type: 'user',
    description: 'DBA starts the log backup job and takes a full backup of each migration database while the applications run, for MAT to restore.',
  },
  {
    name: 'sqlServerMigrateToCutover',
    type: 'user',
    description: 'DBA brings the databases of the servers migrated by another strategy up to the cutover.',
  },
  {
    name: 'sqlServerPrepareRds',
    type: 'user',
    description: "DBA recreates on each server's database in AWS the logins, jobs, linked servers and Database Mail the applications need, before the downtime.",
  },
  {
    name: 'sqlServerStopApplications',
    type: 'user',
    description: 'DBA stops the applications writing to the SQL Server databases in the wave.',
  },
  {
    name: 'sqlServerFinalLogBackup',
    type: 'async',
    description: 'MAT removes its log backup job and takes the final log backup of each database.',
  },
  {
    name: 'sqlServerFinishRestore',
    type: 'async',
    description: 'MAT restores the remaining log backups up to the final one and brings each database online.',
  },
  {
    name: 'sqlServerManualFinalLogBackup',
    type: 'user',
    description: 'DBA removes the log backup job and takes the final log backup of each database, which MAT restores up to.',
  },
  {
    name: 'sqlServerFinishMigration',
    type: 'user',
    description: 'DBA copies the last changes of the servers migrated by another strategy and brings their databases online.',
  },
  {
    name: 'sqlServerSwitchApplications',
    type: 'user',
    description: 'DBA creates the application logins and points the applications at RDS.',
  },
  {
    name: 'sqlServerCleanUp',
    type: 'user',
    description: 'DBA removes what the migration left on the source servers.',
  },
];
