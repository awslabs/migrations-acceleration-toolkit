/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type {
  IConfigureExecutionSettingsOutput,
  IConfigureExecutionSettingsRow,
} from '../schema/configure-execution-settings.js';
import { isAwsDeployment } from '../dbc-calculator/config.js';
import type { IDatabaseExecutionSettings } from '../schema/execution-settings.js';
import type { IInventoryRecord } from '../schema/inventory.js';
import type { IRosterEntity } from '../schema/wave-roster.js';
import {
  SourceEngineSchema,
  type SourceEngine,
} from '../schema/source-engine.js';
import { ORACLE_EXECUTION_SETTINGS_RULES } from './oracle-execution-settings-rules.js';
import { SQLSERVER_EXECUTION_SETTINGS_RULES } from './sqlserver-execution-settings-rules.js';

/** The blocks of a database's settings that only some migration strategies use. */
type IStrategySettings = Pick<
  IDatabaseExecutionSettings,
  'cdcReadiness' | 'nativeBackup'
>;

/** One of them, kept by the engine whose strategies use it. */
type IStrategySettingsBlock = {
  readonly [K in keyof IStrategySettings]-?: {
    readonly key: K;
    /** How a refusal names it. */
    readonly name: string;
    readonly usedBy: (record: IInventoryRecord) => boolean;
    /** Its values for a database that uses it: the saved ones, else the defaults. */
    readonly withDefaults: (
      values: IDatabaseExecutionSettings,
    ) => NonNullable<IStrategySettings[K]>;
  };
}[keyof IStrategySettings];

/** A rule an engine's databases keep, and the refusal that lists the ones breaking it. */
export interface ISettingsCheck<T> {
  readonly refusal: string;
  readonly breaks: (entry: T) => boolean;
}

/** The part of the submit output the engines add. */
type IEngineSubmitOutput = Omit<
  IConfigureExecutionSettingsOutput,
  'databaseCount' | 'manual' | 'excludedEntities' | 'movedEntities'
>;

/** A database a submit starts over, with what its last run recorded. */
export interface IDatabaseStartingOver {
  readonly record: IInventoryRecord;
  readonly entity: IRosterEntity;
}

/** A database staying on the wave, as a submit gives it. */
export interface IDatabaseOnWave {
  readonly record: IInventoryRecord;
  readonly row: IConfigureExecutionSettingsRow;
}

/** A database's settings as a save gives them. */
export interface IDatabaseSettingsUpdate {
  readonly record: IInventoryRecord;
  readonly values: IDatabaseExecutionSettings;
}

/**
 * What an engine decides in Data Migration Settings, which every engine's
 * waves share: the settings its strategies use, and what its databases need
 * before the wave runs.
 */
export interface IExecutionSettingsRules<
  TSubmitOutput extends Partial<IEngineSubmitOutput> =
    Partial<IEngineSubmitOutput>,
> {
  /** The blocks of settings its strategies use. */
  readonly strategySettings: readonly IStrategySettingsBlock[];
  /** Why Hybrid data migration is forced to No for the database, worded to
   * follow its name, if it is. */
  readonly hybridLockReason: (record: IInventoryRecord) => string | undefined;
  /** It needs its target account with Hybrid data migration No too. */
  readonly needsTargetAccountWhenManual?: (record: {
    recMigrationStrategy?: string;
  }) => boolean;
  /** MAT on a laptop reaches the database through the VPN its IaC creates in
   * its VPC. */
  readonly reachedThroughClientVpn?: (record: {
    recMigrationStrategy?: string;
  }) => boolean;
  /** MAT in AWS restores to it over a peering with MAT's VPC, which its pages set up and remove. */
  readonly restoresOverPeering?: (record: {
    recMigrationStrategy?: string;
  }) => boolean;
  /** MAT in AWS restores to it, on RDS, over a peering with MAT's VPC that its pages give the commands for. */
  readonly restoresToRdsOverPeering?: (record: {
    recMigrationStrategy?: string;
    recTargetPlatform?: string;
  }) => boolean;
  /** Its inventory does not rule out backing up straight to S3. */
  readonly canBackUpToS3?: (record: IInventoryRecord) => boolean;
  /** Its workflow takes one branch per wave: the refusal of a submit whose
   * databases of this engine mix Hybrid data migration Yes and No. */
  readonly mixedModesRefusal?: string;
  /** Checked of its databases' settings on save. */
  readonly saveChecks?: readonly ISettingsCheck<IDatabaseSettingsUpdate>[];
  /** Checked of its databases staying on the wave, before their target account. */
  readonly submitChecks?: readonly ISettingsCheck<IDatabaseOnWave>[];
  /** Asked last of a submit, of its databases started over; throwing
   * refuses the submit. */
  readonly checkStartOver?: (
    migrationId: string,
    startingOver: readonly IDatabaseStartingOver[],
  ) => Promise<void>;
  /** What it adds to the submit output, from its databases staying on the wave. */
  readonly submitOutput: (
    rows: readonly IConfigureExecutionSettingsRow[],
  ) => TSubmitOutput;
}

const EXECUTION_SETTINGS_RULES = {
  oracle: ORACLE_EXECUTION_SETTINGS_RULES,
  sqlserver: SQLSERVER_EXECUTION_SETTINGS_RULES,
} satisfies Record<SourceEngine, IExecutionSettingsRules>;

const RULES_OF_EVERY_ENGINE: readonly IExecutionSettingsRules[] = Object.values(
  EXECUTION_SETTINGS_RULES,
);

/**
 * The rules of a database's engine. A database without an engine is Oracle's,
 * as the inventory had no other.
 */
export function executionSettingsRulesOf(
  engine: string | undefined,
): IExecutionSettingsRules {
  const known = SourceEngineSchema.safeParse(engine);
  return EXECUTION_SETTINGS_RULES[known.success ? known.data : 'oracle'];
}

/** MAT runs on this computer, and reaches the database through the VPN its IaC
 * creates in its VPC. */
export function reachedThroughClientVpn(record: {
  sourceEngine?: string;
  recMigrationStrategy?: string;
}): boolean {
  return (
    !isAwsDeployment() &&
    (executionSettingsRulesOf(record.sourceEngine).reachedThroughClientVpn?.(
      record,
    ) ??
      false)
  );
}

/** MAT in AWS restores to the database over a peering its pages set up and remove, with commands or by hand. */
export function restoresOverPeering(record: {
  sourceEngine?: string;
  recMigrationStrategy?: string;
}): boolean {
  return (
    executionSettingsRulesOf(record.sourceEngine).restoresOverPeering?.(
      record,
    ) ?? false
  );
}

/** MAT in AWS restores to the database, on RDS, over a peering its pages give the commands for. */
export function restoresToRdsOverPeering(record: {
  sourceEngine?: string;
  recMigrationStrategy?: string;
  recTargetPlatform?: string;
}): boolean {
  return (
    executionSettingsRulesOf(record.sourceEngine).restoresToRdsOverPeering?.(
      record,
    ) ?? false
  );
}

/** Of the entries, those of the engine these rules are. */
function entriesOf<T>(
  rules: IExecutionSettingsRules,
  entries: readonly T[],
  engineOf: (entry: T) => string | undefined,
): T[] {
  return entries.filter(
    (entry) => executionSettingsRulesOf(engineOf(entry)) === rules,
  );
}

/** Every engine's rules with its entries, an engine without any included. */
export function everyEngineWithEntries<T>(
  entries: readonly T[],
  engineOf: (entry: T) => string | undefined,
): Array<[IExecutionSettingsRules, T[]]> {
  return RULES_OF_EVERY_ENGINE.map((rules) => [
    rules,
    entriesOf(rules, entries, engineOf),
  ]);
}

function strategySettingsUsedBy(
  record: IInventoryRecord,
): IStrategySettingsBlock[] {
  return executionSettingsRulesOf(record.sourceEngine).strategySettings.filter(
    (block) => block.usedBy(record),
  );
}

/** The blocks the database's strategy uses, from its saved values or else the defaults. */
export function strategySettingsOf(
  record: IInventoryRecord,
  values: IDatabaseExecutionSettings,
): IStrategySettings {
  const settings: IStrategySettings = {};
  for (const block of strategySettingsUsedBy(record)) {
    Object.assign(settings, { [block.key]: block.withDefaults(values) });
  }
  return settings;
}

/** The names of the blocks given that the database's strategy does not use. */
export function unusedStrategySettings(
  record: IInventoryRecord,
  values: IStrategySettings,
): string[] {
  const used = strategySettingsUsedBy(record);
  return RULES_OF_EVERY_ENGINE.flatMap((rules) => rules.strategySettings)
    .filter((block) => values[block.key] && !used.includes(block))
    .map((block) => block.name);
}

/** What the engines add to the submit output, each from its databases staying on the wave. */
export function engineSubmitOutput(
  rows: readonly IConfigureExecutionSettingsRow[],
): IEngineSubmitOutput {
  const submitOutputOf = <T extends Partial<IEngineSubmitOutput>>(
    rules: IExecutionSettingsRules<T>,
  ) => rules.submitOutput(entriesOf(rules, rows, (row) => row.sourceEngine));
  return {
    ...submitOutputOf(ORACLE_EXECUTION_SETTINGS_RULES),
    ...submitOutputOf(SQLSERVER_EXECUTION_SETTINGS_RULES),
  };
}
