/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { TRPCError } from '@trpc/server';
import { publicProcedure } from '../init.js';
import {
  ConfigureExecutionSettingsInputSchema,
  ConfigureExecutionSettingsTaskStateSchema,
  ConfigureExecutionSettingsDatabasesOutputSchema,
  UpdateConfigureExecutionSettingsInputSchema,
  SubmitConfigureExecutionSettingsInputSchema,
  SubmitConfigureExecutionSettingsOutputSchema,
  GetWaveModesInputSchema,
  GetWaveModesOutputSchema,
  type IConfigureExecutionSettingsOutput,
  type IConfigureExecutionSettingsRow,
  type IConfigureExecutionSettingsTaskState,
  type IPreviousRun,
  type IRerunChoice,
} from '../schema/configure-execution-settings.js';
import type { IRosterEntity, IWaveRoster } from '../schema/wave-roster.js';
import type { IExecutionRoute } from '../execution-runtime/execution-route.js';
import { excludedEntitiesOf } from '../execution-runtime/execution-route.js';
import { executionRouteOf } from '../execution-runtime/execution-routes.js';
import {
  newRosterEntity,
  newWaveRoster,
  readWaveRoster,
  updateWaveRoster,
} from '../execution-runtime/wave-roster-store.js';
import {
  DatabaseExecutionSettingsSchema,
  MigrationExecutionSettingsSchema,
  type IDatabaseExecutionSettings,
  type IMigrationExecutionSettings,
} from '../schema/execution-settings.js';
import type { IInventoryRecord } from '../schema/inventory.js';
import { TaskTokenInputSchema } from '../schema/task.js';
import {
  deriveInventoryScope,
  findLatestRevisionIdInScope,
  findRecordsAcrossScopes,
  loadAllSavedTargetVpcCidrs,
  loadExecutionSettings,
  loadRevision,
  updateExecutionSettings,
} from './inventory-io.js';
import { sanitizeProjectName } from './generate-iac.js';
import {
  engineSubmitOutput,
  everyEngineWithEntries,
  executionSettingsRulesOf,
  strategySettingsOf,
  targetConnectionOf,
  unusedStrategySettings,
  type IExecutionSettingsRules,
  type ISettingsCheck,
} from './execution-settings-rules.js';
import {
  scopedDmsUnsupportedTypeTableCount,
  scopedTablesWithoutPk,
} from './oracle-dms-scope.js';
import { createTaskStateStore } from './task-state-store.js';
import {
  freeClientVpnCidr,
  matVpcCidr,
  suggestTargetVpcCidr,
  targetVpcCidrConflicts,
  type IDatabaseVpcCidr,
} from './target-vpc.js';

/** MAT assumes a role in the account to migrate. */
function needsTargetAccount(
  executionMode: IDatabaseExecutionSettings['executionMode'],
  record: { sourceEngine?: string; recMigrationStrategy?: string },
): boolean {
  const { needsTargetAccountWhenManual } = executionSettingsRulesOf(
    record.sourceEngine,
  );
  return executionMode === 'hybrid' || !!needsTargetAccountWhenManual?.(record);
}

const { ensureTasksDir, readTaskState, writeTaskState } =
  createTaskStateStore<IConfigureExecutionSettingsTaskState>(
    'configure-execution-settings',
  );

async function readTaskStateOrThrow(
  token: string,
): Promise<IConfigureExecutionSettingsTaskState> {
  try {
    return await readTaskState(token);
  } catch {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: `Configure execution settings task not found for token: ${token}`,
    });
  }
}

/**
 * The databases this task decides settings for: the wave's databases that
 * Generate IaC builds projects for (assessed successfully and still included),
 * looked up the same way Generate IaC does.
 */
async function loadTaskDatabases(
  taskState: IConfigureExecutionSettingsTaskState,
): Promise<IInventoryRecord[]> {
  let records: IInventoryRecord[];
  if (taskState.entityIds && taskState.entityIds.length > 0) {
    ({ records } = await findRecordsAcrossScopes(
      taskState.migrationId,
      taskState.entityIds,
    ));
  } else {
    if (!taskState.currentRevisionId) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: 'No inventory data available yet',
      });
    }
    ({ records } = await loadRevision(
      taskState.migrationId,
      taskState.currentRevisionId,
    ));
  }
  return records.filter(
    (r) => r.assessmentStatus === 'success' && r.included !== false,
  );
}

async function loadSettingsOrDefaults(
  migrationId: string,
): Promise<IMigrationExecutionSettings> {
  return (
    (await loadExecutionSettings(migrationId)) ??
    MigrationExecutionSettingsSchema.parse({ migrationId })
  );
}

/**
 * A database's current settings: its saved per-database entry, else the
 * migration-wide values (settings saved before this task existed).
 */
function resolveDatabaseSettings(
  settings: IMigrationExecutionSettings,
  dbIdentifier: string,
): IDatabaseExecutionSettings {
  return DatabaseExecutionSettingsSchema.parse(
    settings.databases?.[dbIdentifier] ?? settings,
  );
}

/**
 * What an earlier run of the wave left on its roster for one database, or
 * undefined when it left nothing to decide on: no entry, or one no task has
 * acted on yet. The roster survives a re-run (06 D-3 (1)), so this is how the
 * first task of the re-run shows where each database stopped.
 */
function previousRun(
  entity: IRosterEntity | undefined,
  record: IInventoryRecord,
  route: IExecutionRoute,
): IPreviousRun | undefined {
  if (!entity) return undefined;
  const steps = Object.entries(entity.steps);
  if (entity.state === 'active' && steps.length === 0) return undefined;
  const when = (s: (typeof steps)[number][1]) =>
    s.completedAt ?? s.startedAt ?? '';
  const last = steps.reduce<(typeof steps)[number] | undefined>(
    (latest, entry) =>
      !latest || when(entry[1]) > when(latest[1]) ? entry : latest,
    undefined,
  );
  return {
    state: entity.state,
    ...(route.pathOf(record, entity.mode) === entity.path
      ? { continueMode: entity.mode }
      : {}),
    ...(entity.excludedBy ? { excludedBy: entity.excludedBy } : {}),
    ...(entity.excludedReason ? { excludedReason: entity.excludedReason } : {}),
    ...(entity.movedOut ? { movedOut: true } : {}),
    ...(last
      ? {
          lastStep: {
            step: last[0],
            status: last[1].status,
            ...(last[1].message ? { message: last[1].message } : {}),
          },
        }
      : {}),
    ...(route.finished?.(entity) ? { finished: true } : {}),
    ...(route.targetLoaded(entity) ? { targetLoaded: true } : {}),
    ...(route.syncRunning(entity) ? { syncRunning: true } : {}),
    defaultChoice: entity.state === 'excluded' ? 'exclude' : 'continue',
  };
}

async function readTaskRoster(
  taskState: IConfigureExecutionSettingsTaskState,
): Promise<IWaveRoster | null> {
  return readWaveRoster(taskState.migrationId, taskState.waveId);
}

function toRow(
  record: IInventoryRecord,
  settings: IMigrationExecutionSettings,
  roster: IWaveRoster | null = null,
): IConfigureExecutionSettingsRow {
  const previous = previousRun(
    roster?.entities[record.dbIdentifier],
    record,
    executionRouteOf(record.sourceEngine),
  );
  const rules = executionSettingsRulesOf(record.sourceEngine);
  const hybridLocked = isHybridLocked(record);
  const values = resolveDatabaseSettings(settings, record.dbIdentifier);
  const executionMode = hybridLocked ? 'dba' : values.executionMode;
  return {
    dbIdentifier: record.dbIdentifier,
    sourceEngine: record.sourceEngine,
    dbEngineVersion: record.dbEngineVersion,
    recMigrationStrategy: record.recMigrationStrategy,
    recTargetPlatform: record.recTargetPlatform,
    targetAWSRegion: record.targetAWSRegion,
    executionMode,
    targetAwsAccountId: needsTargetAccount(executionMode, record)
      ? values.targetAwsAccountId
      : undefined,
    targetVpcCidr: values.targetVpcCidr,
    ...strategySettingsOf(record, values),
    // The counts the Hybrid lock decides on: those in the migration schemas.
    tablesWithoutPk: scopedTablesWithoutPk(record),
    dmsUnsupportedTypeTableCount:
      scopedDmsUnsupportedTypeTableCount(record) ?? null,
    canBackUpToS3: rules.canBackUpToS3?.(record) ?? false,
    hybridLocked,
    ...(previous ? { previous } : {}),
  };
}

/**
 * A database with no target VPC range saved in this migration keeps the one
 * its target was given last, which its deployed VPC has, else takes the one
 * its inventory record names, or else is shown the first one free of the
 * others. Any of them is saved with its other settings.
 */
function toRows(
  records: IInventoryRecord[],
  settings: IMigrationExecutionSettings,
  saved: IDatabaseVpcCidr[],
  roster: IWaveRoster | null = null,
): IConfigureExecutionSettingsRow[] {
  const rows = records.map((record) => {
    const row = toRow(record, settings, roster);
    return {
      ...row,
      targetVpcCidr:
        row.targetVpcCidr ??
        saved.find((range) => sameTarget(row, range))?.targetVpcCidr ??
        (record.targetVpcCidr?.trim() || undefined),
    };
  });
  const mat = matVpcCidr();
  const taken = [
    ...[...otherTargetVpcCidrs(rows, saved), ...rows].flatMap(
      ({ targetVpcCidr }) => targetVpcCidr ?? [],
    ),
    ...(mat ? [mat] : []),
  ];
  return rows.map((row) => {
    if (row.targetVpcCidr) return row;
    const targetVpcCidr = suggestTargetVpcCidr(taken);
    if (targetVpcCidr) taken.push(targetVpcCidr);
    return { ...row, targetVpcCidr };
  });
}

type TargetIdentity = Pick<
  IDatabaseVpcCidr,
  'dbIdentifier' | 'targetAwsAccountId'
>;

/**
 * Of every migration, since MAT's VPC is peered with the targets of all of
 * them, the latest first and only the latest of each target, with the laptop
 * VPN range saved last for it with that VPC range, which its deployed VPN
 * has. Those of other migrations name theirs.
 */
async function loadSavedTargetVpcCidrs(
  migrationId: string,
): Promise<IDatabaseVpcCidr[]> {
  const latest = new Map<string, IDatabaseVpcCidr>();
  for (const {
    migrationId: savedIn,
    ...range
  } of await loadAllSavedTargetVpcCidrs()) {
    const target = `${range.targetAwsAccountId ?? ''}/${sanitizeProjectName(range.dbIdentifier)}`;
    const newer = latest.get(target);
    if (!newer) {
      latest.set(target, {
        ...range,
        ...(savedIn === migrationId ? {} : { migrationId: savedIn }),
      });
    } else if (
      !newer.clientVpnCidr &&
      range.clientVpnCidr &&
      range.targetVpcCidr === newer.targetVpcCidr
    ) {
      latest.set(target, { ...newer, clientVpnCidr: range.clientVpnCidr });
    }
  }
  return [...latest.values()];
}

/**
 * Whether both are the one network stack its project name gives it in its
 * target account. Without an account, it could be in any, so same-named
 * databases share a range; MAT peers only with targets that have one.
 */
function sameTarget(a: TargetIdentity, b: TargetIdentity): boolean {
  return (
    sanitizeProjectName(a.dbIdentifier) ===
      sanitizeProjectName(b.dbIdentifier) &&
    (!a.targetAwsAccountId ||
      !b.targetAwsAccountId ||
      a.targetAwsAccountId === b.targetAwsAccountId)
  );
}

/**
 * Leaves out each row's own target, whose earlier ranges are its VPC's, and
 * this migration's ranges for the rows, which the rows hold.
 */
function otherTargetVpcCidrs(
  rows: TargetIdentity[],
  saved: IDatabaseVpcCidr[],
): IDatabaseVpcCidr[] {
  const ids = new Set(rows.map((row) => row.dbIdentifier));
  return saved.filter(
    (range) =>
      !(range.migrationId === undefined && ids.has(range.dbIdentifier)) &&
      !rows.some((row) => sameTarget(row, range)),
  );
}

/**
 * The laptop VPN range of each row MAT reaches through one: the one saved for
 * it or for its target, which its deployed VPN already has, else the first one
 * clear of every target VPC and VPN range MAT knows of.
 */
function clientVpnCidrsFor(
  rows: IConfigureExecutionSettingsRow[],
  saved: IDatabaseVpcCidr[],
  settings: IMigrationExecutionSettings,
): Map<string, string> {
  const reached = rows.filter(
    (row) => targetConnectionOf(row) === 'client-vpn',
  );
  const chosen = new Map<string, string>();
  for (const row of reached) {
    const kept =
      settings.databases?.[row.dbIdentifier]?.clientVpnCidr ??
      saved.find((range) => sameTarget(row, range))?.clientVpnCidr;
    if (kept) chosen.set(row.dbIdentifier, kept);
  }
  const taken = [
    ...[...rows, ...saved].flatMap(({ targetVpcCidr }) => targetVpcCidr ?? []),
    ...saved.flatMap(({ clientVpnCidr }) => clientVpnCidr ?? []),
    ...chosen.values(),
  ];
  for (const row of reached) {
    if (chosen.has(row.dbIdentifier)) continue;
    const cidr = freeClientVpnCidr(taken);
    chosen.set(row.dbIdentifier, cidr);
    taken.push(cidr);
  }
  return chosen;
}

/**
 * Saves the target VPC range a submit through the API took as suggested, and
 * each laptop VPN range chosen for the first time.
 */
async function saveChosenRanges(
  migrationId: string,
  settings: IMigrationExecutionSettings,
  rows: IConfigureExecutionSettingsRow[],
  clientVpnCidrs: Map<string, string>,
): Promise<void> {
  const unsaved = rows.filter(({ dbIdentifier }) => {
    const database = settings.databases?.[dbIdentifier];
    return (
      !database?.targetVpcCidr ||
      (clientVpnCidrs.has(dbIdentifier) && !database.clientVpnCidr)
    );
  });
  if (unsaved.length === 0) return;
  await updateExecutionSettings(migrationId, (current) => {
    const latest = current ?? settings;
    const databases = { ...latest.databases };
    for (const { dbIdentifier, targetVpcCidr } of unsaved) {
      const clientVpnCidr = clientVpnCidrs.get(dbIdentifier);
      databases[dbIdentifier] = {
        ...databases[dbIdentifier],
        targetVpcCidr,
        ...(clientVpnCidr ? { clientVpnCidr } : {}),
      };
    }
    return { ...latest, databases };
  });
}

/** Why Hybrid data migration is forced to No, if it is, as its engine decides. */
function hybridLockReason(record: IInventoryRecord): string | undefined {
  return executionSettingsRulesOf(record.sourceEngine).hybridLockReason(record);
}

export function isHybridLocked(record: IInventoryRecord): boolean {
  return hybridLockReason(record) !== undefined;
}

function lockedHybridError(records: IInventoryRecord[]): TRPCError {
  return new TRPCError({
    code: 'BAD_REQUEST',
    message: `Hybrid data migration must be No for ${records
      .map((record) => `${record.dbIdentifier}, ${hybridLockReason(record)}`)
      .join('; ')}`,
  });
}

/** Refuses the first check of an engine its databases break, naming them. */
function refuseBroken<T>(
  entries: readonly T[],
  identify: (entry: T) => { dbIdentifier: string; sourceEngine?: string },
  checksOf: (
    rules: IExecutionSettingsRules,
  ) => readonly ISettingsCheck<T>[] | undefined,
): void {
  for (const [rules, own] of everyEngineWithEntries(
    entries,
    (entry) => identify(entry).sourceEngine,
  )) {
    for (const { refusal, breaks } of checksOf(rules) ?? []) {
      const broken = own
        .filter(breaks)
        .map((entry) => identify(entry).dbIdentifier);
      if (broken.length > 0) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `${refusal}: ${broken.join(', ')}.`,
        });
      }
    }
  }
}

async function completeTask(
  token: string,
  taskState: IConfigureExecutionSettingsTaskState,
  output: IConfigureExecutionSettingsOutput,
): Promise<void> {
  taskState.status = 'completed';
  taskState.submittedAt = new Date().toISOString();
  await writeTaskState(token, taskState);

  try {
    const response = await fetch(taskState.callback, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, status: 'success', output }),
    });
    if (!response.ok) {
      console.error(
        `[ConfigureExecutionSettings] Callback failed for token ${token}: ${response.status} ${response.statusText}`,
      );
    } else {
      console.log(
        `[ConfigureExecutionSettings] Callback successful for token ${token}`,
      );
    }
  } catch (error) {
    console.error(
      `[ConfigureExecutionSettings] Callback error for token ${token}:`,
      error,
    );
  }
}

/**
 * configureExecutionSettings - User task initiator. Records the wave's
 * databases (or, without them, pins the inventory revision) and returns
 * immediately.
 */
export const configureExecutionSettings = publicProcedure
  .input(ConfigureExecutionSettingsInputSchema)
  .mutation(async (opts) => {
    const { token, callback, migrationId, activityId, waveId } = opts.input;
    const entityIds = opts.input.input.entityIds;

    await ensureTasksDir();

    const scope = deriveInventoryScope(activityId);
    const latestRevisionId = await findLatestRevisionIdInScope(
      migrationId,
      scope,
    );

    const taskState: IConfigureExecutionSettingsTaskState = {
      migrationId,
      ...(waveId ? { waveId } : {}),
      activityId,
      callback,
      createdAt: new Date().toISOString(),
      status: 'pending',
      ...(entityIds ? { entityIds } : {}),
      currentRevisionId: latestRevisionId,
    };

    await writeTaskState(token, taskState);

    console.log(
      `[ConfigureExecutionSettings] Created task ${token} for migration ${migrationId}${waveId ? ` wave ${waveId}` : ''}, activity ${activityId}, scope ${scope ?? '(root)'}, entityIds=${entityIds ? `[${entityIds.length}]` : '(none)'}`,
    );

    return {};
  });

/**
 * Get the current state of a configureExecutionSettings task.
 */
export const getConfigureExecutionSettingsState = publicProcedure
  .meta({
    mcp: {
      enabled: true,
      name: 'get_configure_execution_settings_state',
      description:
        'Get the current state of a configure-execution-settings task by its token.',
    },
  })
  .input(TaskTokenInputSchema)
  .output(ConfigureExecutionSettingsTaskStateSchema)
  .query(async (opts) => readTaskStateOrThrow(opts.input.token));

/**
 * One row per database with its current execution settings.
 */
export const getConfigureExecutionSettingsDatabases = publicProcedure
  .meta({
    mcp: {
      enabled: true,
      name: 'get_configure_execution_settings_databases',
      description:
        'List the databases of a configure-execution-settings task with their execution mode, Target AWS account ID and the settings their migration strategy uses.',
    },
  })
  .input(TaskTokenInputSchema)
  .output(ConfigureExecutionSettingsDatabasesOutputSchema)
  .query(async (opts) => {
    const taskState = await readTaskStateOrThrow(opts.input.token);
    const records = await loadTaskDatabases(taskState);
    const settings = await loadSettingsOrDefaults(taskState.migrationId);
    const roster = await readTaskRoster(taskState);
    const saved = await loadSavedTargetVpcCidrs(taskState.migrationId);
    return { rows: toRows(records, settings, saved, roster) };
  });

/**
 * Save the settings of the given databases. Databases not in the request keep
 * what they had, and the migration-wide values are left as they are.
 */
export const updateConfigureExecutionSettings = publicProcedure
  .input(UpdateConfigureExecutionSettingsInputSchema)
  .output(ConfigureExecutionSettingsDatabasesOutputSchema)
  .mutation(async (opts) => {
    const { token, databases } = opts.input;
    const taskState = await readTaskStateOrThrow(token);
    if (taskState.status !== 'pending') {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'Task has already been completed',
      });
    }

    const records = await loadTaskDatabases(taskState);
    const known = new Set(records.map((r) => r.dbIdentifier));
    const unknown = databases
      .map((d) => d.dbIdentifier)
      .filter((id) => !known.has(id));
    if (unknown.length > 0) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `Not a database of this task: ${unknown.join(', ')}`,
      });
    }
    const byId = new Map(records.map((r) => [r.dbIdentifier, r]));
    const lockedHybrid = databases
      .filter((d) => d.executionMode === 'hybrid')
      .flatMap((d) => byId.get(d.dbIdentifier) ?? [])
      .filter(isHybridLocked);
    if (lockedHybrid.length > 0) {
      throw lockedHybridError(lockedHybrid);
    }

    const updates = databases.flatMap(({ dbIdentifier, ...values }) => {
      const record = byId.get(dbIdentifier);
      return record ? [{ record, values }] : [];
    });
    const unused = updates.flatMap(({ record, values }) =>
      unusedStrategySettings(record, values).map(
        (name) => `${record.dbIdentifier} (${name})`,
      ),
    );
    if (unused.length > 0) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `Settings the database's migration strategy does not use: ${unused.join(', ')}`,
      });
    }
    refuseBroken(
      updates,
      ({ record }) => record,
      (rules) => rules.saveChecks,
    );

    const updated = await updateExecutionSettings(
      taskState.migrationId,
      (current) => {
        const settings =
          current ??
          MigrationExecutionSettingsSchema.parse({
            migrationId: taskState.migrationId,
          });
        const next: IMigrationExecutionSettings = {
          ...settings,
          databases: { ...settings.databases },
        };
        for (const { dbIdentifier, ...values } of databases) {
          const chosen = needsTargetAccount(
            values.executionMode,
            byId.get(dbIdentifier)!,
          )
            ? values
            : { ...values, targetAwsAccountId: undefined };
          const saved = settings.databases?.[dbIdentifier];
          // MAT chose it for the VPC of that range.
          const clientVpnCidr =
            values.targetVpcCidr === saved?.targetVpcCidr
              ? saved?.clientVpnCidr
              : undefined;
          next.databases![dbIdentifier] = DatabaseExecutionSettingsSchema.parse(
            { ...chosen, ...(clientVpnCidr ? { clientVpnCidr } : {}) },
          );
        }
        return next;
      },
    );

    console.log(
      `[ConfigureExecutionSettings] Saved settings for ${databases.length} database(s) of migration ${taskState.migrationId}`,
    );

    const roster = await readTaskRoster(taskState);
    const saved = await loadSavedTargetVpcCidrs(taskState.migrationId);
    return { rows: toRows(records, updated, saved, roster) };
  });

/**
 * Per wave the page offers as a destination, how many of its databases of an
 * engine that takes one branch per wave are set to Hybrid data migration Yes,
 * No, or not set yet. Settings are kept per database for the whole migration,
 * so a database's saved value is the one it will have in that wave too; one
 * whose Hybrid is locked counts as No.
 */
export const getConfigureExecutionSettingsWaveModes = publicProcedure
  .input(GetWaveModesInputSchema)
  .output(GetWaveModesOutputSchema)
  .query(async (opts) => {
    const taskState = await readTaskStateOrThrow(opts.input.token);
    const settings = await loadSettingsOrDefaults(taskState.migrationId);
    const ids = [...new Set(opts.input.waves.flatMap((w) => w.entityIds))];
    const { records } = await findRecordsAcrossScopes(
      taskState.migrationId,
      ids,
    );
    const byId = new Map(
      records
        .filter(
          (r) =>
            executionSettingsRulesOf(r.sourceEngine).mixedModesRefusal !==
            undefined,
        )
        .map((r) => [r.dbIdentifier, r]),
    );
    return {
      waves: opts.input.waves.map(({ id, entityIds }) => {
        const counts = { id, hybrid: 0, manual: 0, unset: 0 };
        for (const entityId of entityIds) {
          const record = byId.get(entityId);
          if (!record) continue;
          if (isHybridLocked(record)) counts.manual++;
          else if (!settings.databases?.[entityId]) counts.unset++;
          else if (
            resolveDatabaseSettings(settings, entityId).executionMode ===
            'hybrid'
          )
            counts.hybrid++;
          else counts.manual++;
        }
        return counts;
      }),
    };
  });

/**
 * Submit - completes the user task. Every database must have a saved entry.
 * A Hybrid database also needs a Target AWS account ID: MAT assumes the
 * executor role in that account from its first Target-side step, so a missing
 * one would otherwise surface only once the source is already quiesced. An
 * engine whose workflow takes one branch per wave needs its databases either
 * all Hybrid or all manual.
 *
 * On a re-run, `rerun` says per database with a previous run whether it
 * continues where it stopped, starts over, or is excluded, and the checks
 * above apply only to the databases that stay on the wave.
 *
 * `moves` takes databases out of the wave into another one: each is excluded
 * on the roster, marked moved, and reported to the Platform in
 * `movedEntities`, which adds it to the wave it goes to. At least one
 * database stays, and one whose change sync still runs cannot be moved.
 */
export const submitConfigureExecutionSettings = publicProcedure
  .input(SubmitConfigureExecutionSettingsInputSchema)
  .output(SubmitConfigureExecutionSettingsOutputSchema)
  .mutation(async (opts) => {
    const { token, rerun, moves = {} } = opts.input;
    const taskState = await readTaskStateOrThrow(token);
    if (taskState.status !== 'pending') {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `Task already completed with status: ${taskState.status}`,
      });
    }

    const allRecords = await loadTaskDatabases(taskState);
    const settings = await loadSettingsOrDefaults(taskState.migrationId);
    const roster = await readTaskRoster(taskState);
    const choices = new Map<string, IRerunChoice>();
    for (const record of allRecords) {
      const previous = previousRun(
        roster?.entities[record.dbIdentifier],
        record,
        executionRouteOf(record.sourceEngine),
      );
      if (previous) {
        choices.set(
          record.dbIdentifier,
          rerun?.[record.dbIdentifier] ?? previous.defaultChoice,
        );
      }
    }
    const notRerun = Object.keys(rerun ?? {}).filter((id) => !choices.has(id));
    if (notRerun.length > 0) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `No earlier run of this wave to continue or restart for: ${notRerun.join(', ')}`,
      });
    }
    // A database moved to another wave leaves this one whatever its re-run
    // choice says; its settings go with it.
    const movedIds = new Set(Object.keys(moves));
    const notOnWave = [...movedIds].filter(
      (id) => !allRecords.some((r) => r.dbIdentifier === id),
    );
    if (notOnWave.length > 0) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `Not a database of this wave, so it cannot be moved: ${notOnWave.join(', ')}`,
      });
    }
    // Its change sync, one per database, would keep running into the other
    // wave.
    const routeOf = (id: string) =>
      executionRouteOf(
        allRecords.find((r) => r.dbIdentifier === id)?.sourceEngine,
      );
    const movedSyncRunning = [...movedIds].filter((id) => {
      const entity = roster?.entities[id];
      return !!entity && routeOf(id).syncRunning(entity);
    });
    if (movedSyncRunning.length > 0) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `Changes from the last run are still being synced, by a DMS replication task or MAT's log backup job, for: ${movedSyncRunning.join(', ')}. Choose Start over or Exclude for them here instead of moving them.`,
      });
    }
    for (const id of movedIds) choices.delete(id);
    const records = allRecords.filter(
      (r) =>
        choices.get(r.dbIdentifier) !== 'exclude' &&
        !movedIds.has(r.dbIdentifier),
    );
    if (records.length === 0 && allRecords.length > 0) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message:
          'Keep at least one database on the wave. With every database excluded there is nothing to run.',
      });
    }
    // Continuing keeps the steps already done, which ran in the mode and on
    // the path the roster copied; finishing another way would split one
    // database's migration between the two, or skip it at every step.
    const pathChanged = records
      .filter((r) => choices.get(r.dbIdentifier) === 'continue')
      .filter((r) => {
        const row = toRow(r, settings, roster);
        return row.previous?.continueMode !== row.executionMode;
      })
      .map((r) => r.dbIdentifier);
    if (pathChanged.length > 0) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `The migration path changed since the last run, with the migration strategy or Hybrid data migration, for: ${pathChanged.join(', ')}. Choose Start over for them, or change it back to continue where they stopped.`,
      });
    }
    const unsaved = records
      .map((r) => r.dbIdentifier)
      .filter((id) => !settings.databases?.[id]);
    if (unsaved.length > 0) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `Save the settings of every database before submitting. Not saved: ${unsaved.join(', ')}`,
      });
    }
    // Read the saved value: toRow already shows a locked database as No, so
    // checking the rows would never catch one saved as Hybrid.
    const lockedHybrid = records
      .filter(isHybridLocked)
      .filter(
        ({ dbIdentifier }) =>
          resolveDatabaseSettings(settings, dbIdentifier).executionMode ===
          'hybrid',
      );
    if (lockedHybrid.length > 0) {
      throw lockedHybridError(lockedHybrid);
    }
    const saved = await loadSavedTargetVpcCidrs(taskState.migrationId);
    const rows = toRows(records, settings, saved);
    const isHybrid = (row: IConfigureExecutionSettingsRow) =>
      row.executionMode === 'hybrid';
    const hybridRows = rows.filter(isHybrid);
    const [mixedModesRefusal] = everyEngineWithEntries(
      rows,
      (row) => row.sourceEngine,
    )
      .filter(([, own]) => own.some(isHybrid) && !own.every(isHybrid))
      .flatMap(([rules]) => rules.mixedModesRefusal ?? []);
    if (mixedModesRefusal) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: mixedModesRefusal });
    }
    refuseBroken(
      records.map((record, i) => ({ record, row: rows[i] })),
      ({ record }) => record,
      (rules) => rules.submitChecks,
    );
    const missingAccount = rows
      .filter(
        (row) =>
          needsTargetAccount(row.executionMode, row) && !row.targetAwsAccountId,
      )
      .map((row) => row.dbIdentifier);
    if (missingAccount.length > 0) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `Target AWS account ID is required for: ${missingAccount.join(', ')}`,
      });
    }
    const missingVpcCidr = rows
      .filter((row) => !row.targetVpcCidr)
      .map((row) => row.dbIdentifier);
    if (missingVpcCidr.length > 0) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `Target VPC range is required for: ${missingVpcCidr.join(', ')}`,
      });
    }
    const others = otherTargetVpcCidrs(rows, saved);
    const vpcConflicts = targetVpcCidrConflicts(rows, others, matVpcCidr());
    if (vpcConflicts.length > 0) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `VPC peering needs ranges that do not overlap. ${vpcConflicts.join('; ')}.`,
      });
    }
    await saveChosenRanges(
      taskState.migrationId,
      settings,
      rows,
      clientVpnCidrsFor(rows, saved, settings),
    );
    const manual = rows.length > 0 && hybridRows.length === 0;

    // Last: an engine's check may call AWS, which a submit refused for another
    // reason should not.
    const startingOver = records.flatMap((record) => {
      const entity = roster?.entities[record.dbIdentifier];
      return choices.get(record.dbIdentifier) === 'restart' && entity
        ? [{ record, entity }]
        : [];
    });
    for (const [rules, own] of everyEngineWithEntries(
      startingOver,
      ({ record }) => record.sourceEngine,
    )) {
      if (own.length > 0) {
        await rules.checkStartOver?.(taskState.migrationId, own);
      }
    }

    let rosterAfter = roster;
    if (choices.size > 0 || movedIds.size > 0) {
      const now = new Date().toISOString();
      rosterAfter = await updateWaveRoster(
        taskState.migrationId,
        taskState.waveId,
        (existing) => {
          // A first run has no roster yet (R1 makes it); a move needs one
          // now, so R1 finds the moved database already excluded.
          if (!existing && movedIds.size === 0) return null;
          const current =
            existing ?? newWaveRoster(taskState.migrationId, taskState.waveId);
          for (const record of allRecords) {
            const id = record.dbIdentifier;
            if (!movedIds.has(id)) continue;
            const entity =
              current.entities[id] ??
              newRosterEntity(
                record,
                resolveDatabaseSettings(settings, id).executionMode,
                executionRouteOf(record.sourceEngine).pathOf,
              );
            entity.state = 'excluded';
            entity.excludedAt = now;
            entity.excludedBy = 'configure-execution-settings';
            entity.excludedReason = 'Moved to another wave';
            entity.movedOut = true;
            current.entities[id] = entity;
          }
          for (const [id, choice] of choices) {
            const entity = current.entities[id];
            if (!entity) continue;
            if (choice === 'restart') {
              // R1 makes it again from the current settings and inventory,
              // the way a database new to the wave gets one.
              delete current.entities[id];
            } else if (choice === 'exclude') {
              if (entity.state !== 'excluded') {
                entity.state = 'excluded';
                entity.excludedAt = now;
                entity.excludedBy = 'configure-execution-settings';
              }
            } else {
              entity.state = 'active';
              delete entity.excludedAt;
              delete entity.excludedBy;
              delete entity.excludedReason;
              // The Async Tasks done stay done; what a person confirmed in the
              // last run (the application stopped, the Source quiesced) is
              // asked again in this one.
              const route = routeOf(id);
              const redone = route.redoneOnContinue?.(entity) ?? [];
              for (const step of Object.keys(entity.steps)) {
                if (step in route.userSteps || redone.includes(step)) {
                  delete entity.steps[step];
                }
              }
            }
          }
          return current;
        },
      );
    }

    console.log(
      `[ConfigureExecutionSettings] Submitted settings for ${records.length} database(s) of migration ${taskState.migrationId}${manual ? ' (manual)' : ''}${movedIds.size > 0 ? `, moved ${[...movedIds].map((id) => `${id} → ${moves[id]}`).join(', ')}` : ''}`,
    );
    await completeTask(token, taskState, {
      databaseCount: records.length,
      manual,
      // A re-run's choices may have brought excluded databases back: the
      // Platform is told the wave's excluded set as it now stands.
      excludedEntities: rosterAfter ? excludedEntitiesOf(rosterAfter) : {},
      ...(movedIds.size > 0 ? { movedEntities: moves } : {}),
      ...engineSubmitOutput(rows),
    });

    return {
      status: 'completed' as const,
      databaseCount: records.length,
      manual,
    };
  });
