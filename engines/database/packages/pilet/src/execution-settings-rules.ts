/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { TableProps } from '@cloudscape-design/components/table';
import type {
  IConfigureExecutionSettingsRow as SettingsRow,
  SourceEngine,
} from '@mat/engine-database-api';
import { ORACLE_EXECUTION_SETTINGS_RULES } from './oracle-execution-settings-rules';
import { SQLSERVER_EXECUTION_SETTINGS_RULES } from './sqlserver-execution-settings-rules';

/** A cause of a locked Hybrid data migration: the key of its wording under
 * configureExecutionSettings.recommendReason, with its count. */
export interface IHybridLockReason {
  key: string;
  count?: number;
}

/** A note on some of an engine's rows: the key of its wording, and the rows it is for. */
interface IRowsNote {
  readonly key: string;
  readonly appliesTo: (row: SettingsRow) => boolean;
}

/** The keys of an engine's wording of what an earlier run left on AWS. */
interface ILeftBehindWording {
  /** On the dialog excluding a database. */
  readonly excludeTargetLoaded: string;
  readonly excludeSyncRunning: string;
  /** Why a database whose sync still runs cannot move to another wave. */
  readonly moveSyncRunning: string;
  /** The warnings on a re-run, naming the databases. */
  readonly rerunTargetLoaded: string;
  readonly rerunSyncRunning: string;
}

/** What a strategy's settings columns are built from. */
export interface IStrategyColumnsProps {
  /** The table's rows: the columns show when one of them uses the settings. */
  readonly rows: SettingsRow[];
  readonly t: (key: string, options?: Record<string, unknown>) => string;
  readonly isCompleted: boolean;
  readonly updateRow: (
    dbIdentifier: string,
    patch: Partial<SettingsRow>,
  ) => void;
}

/**
 * What an engine decides on the Data Migration Settings page, as the engine's
 * own settings rules decide it on save and submit.
 */
export interface IExecutionSettingsRules {
  readonly sourceEngine: SourceEngine;
  /** The key of the wording of the row's migration path. */
  readonly pathLabelKey: (row: SettingsRow) => string;
  /** Why a locked row's Hybrid data migration is forced to No, one entry per cause. */
  readonly hybridLockReasons: (row: SettingsRow) => IHybridLockReason[];
  /** It needs the row's target account with Hybrid data migration No too. */
  readonly needsTargetAccountWhenManual?: (row: SettingsRow) => boolean;
  /** A value of the row's strategy settings the engine refuses to save. */
  readonly hasInvalidSettings?: (row: SettingsRow) => boolean;
  /** The columns of its strategies' settings. */
  readonly strategyColumns: (
    props: IStrategyColumnsProps,
  ) => TableProps.ColumnDefinition<SettingsRow>[];
  /** The row's strategy settings as a save sends them. */
  readonly strategySettingsToSave: (
    row: SettingsRow,
  ) => Pick<SettingsRow, 'cdcReadiness' | 'nativeBackup'>;
  /** A setting the engine needs before submit, for the rows that lack it. */
  readonly missingSettingsNote?: IRowsNote;
  /** Its workflow takes one branch per wave: the key of the note on its
   * databases of a wave mixing Hybrid data migration Yes and No, which the
   * engine refuses. */
  readonly mixedModesNote?: string;
  /** The keys of the warnings about its rows staying on the wave, which do
   * not stop the submit. */
  readonly waveWarnings?: (rows: SettingsRow[]) => string[];
  /** The note on its rows continued from the last run. */
  readonly continueNote?: IRowsNote;
  readonly leftBehindWording: ILeftBehindWording;
}

const EXECUTION_SETTINGS_RULES = {
  oracle: ORACLE_EXECUTION_SETTINGS_RULES,
  sqlserver: SQLSERVER_EXECUTION_SETTINGS_RULES,
} satisfies Record<SourceEngine, IExecutionSettingsRules>;

function isSourceEngine(engine: string | undefined): engine is SourceEngine {
  return (
    engine !== undefined && Object.hasOwn(EXECUTION_SETTINGS_RULES, engine)
  );
}

/** A row without an engine is Oracle's, as the inventory had no other. */
export function executionSettingsRulesOf(
  engine: string | undefined,
): IExecutionSettingsRules {
  return EXECUTION_SETTINGS_RULES[isSourceEngine(engine) ? engine : 'oracle'];
}

/** The rows grouped by their engine's rules, in the order their engines first appear. */
export function rowsByEngine(
  rows: SettingsRow[],
): Array<[IExecutionSettingsRules, SettingsRow[]]> {
  const engines = new Map<IExecutionSettingsRules, SettingsRow[]>();
  for (const row of rows) {
    const rules = executionSettingsRulesOf(row.sourceEngine);
    engines.set(rules, [...(engines.get(rules) ?? []), row]);
  }
  return [...engines];
}
