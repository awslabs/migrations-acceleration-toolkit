/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { TRPCError } from '@trpc/server';
import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import { join } from 'path';
import type { IInventoryRecord } from '../schema/inventory.js';
import type { IInventoryData } from '../schema/discovery.js';
import type { IRevisionMetadata } from '../schema/revision-history.js';
import { SOURCE_ENGINES, type SourceEngine } from '../schema/source-engine.js';
import type { IMigrationExecutionSettings } from '../schema/execution-settings.js';
import { appendRevisionMetadata as appendRevisionMetadataRaw } from './revision-history-io.js';
import { readJsonFile, writeJsonFile } from '../execution-runtime/json-file.js';
import { errorMessage } from '../utils/errors.js';
import { oneAtATimePerKey } from '../utils/concurrency.js';

function getDataDir(): string {
  return process.env.DATA_DIR || '/data';
}

export function getMigrationsDir(): string {
  return join(getDataDir(), 'migrations');
}

export function getInventoryDir(migrationId: string): string {
  return join(getMigrationsDir(), migrationId, 'inventory');
}

export function getMigrationSettingsDir(migrationId: string): string {
  return join(getMigrationsDir(), migrationId);
}

function getExecutionSettingsPath(migrationId: string): string {
  return join(getMigrationSettingsDir(migrationId), 'execution-settings.json');
}

/**
 * Load the execution settings (worker placement, and each database's Hybrid
 * data migration, target account and VPC range, and strategy settings).
 * Returns `null` when the migration has never had settings saved, so the
 * caller can apply the schema's defaults. A file that exists but cannot be
 * read or parsed throws: falling back to the defaults would run the migration
 * with settings nobody chose, and the next save would overwrite the file with
 * them.
 *
 * With `dbIdentifier`, that database's entry in `databases` (saved by the
 * configureExecutionSettings task) overrides the migration-wide values. A
 * database with no entry gets the migration-wide values unchanged.
 */
export async function loadExecutionSettings(
  migrationId: string,
  dbIdentifier?: string,
): Promise<IMigrationExecutionSettings | null> {
  const settings = await readJsonFile<IMigrationExecutionSettings>(
    getExecutionSettingsPath(migrationId),
  );
  if (!settings) return null;
  const perDatabase =
    dbIdentifier !== undefined ? settings.databases?.[dbIdentifier] : undefined;
  return perDatabase ? { ...settings, ...perDatabase } : settings;
}

/**
 * Save the execution settings, stamping `updatedAt`. Writes the whole file, so
 * callers that change part of it go through `updateExecutionSettings`.
 */
export async function saveExecutionSettings(
  migrationId: string,
  settings: IMigrationExecutionSettings,
): Promise<IMigrationExecutionSettings> {
  const stamped: IMigrationExecutionSettings = {
    ...settings,
    updatedAt: new Date().toISOString(),
  };
  await writeJsonFile(getExecutionSettingsPath(migrationId), stamped);
  return stamped;
}

interface ISavedTargetVpcCidr {
  readonly migrationId: string;
  readonly dbIdentifier: string;
  readonly targetAwsAccountId?: string;
  readonly targetVpcCidr: string;
  readonly clientVpnCidr?: string;
}

/**
 * The target VPC ranges saved in every migration, those saved last first:
 * MAT's VPC is peered with the targets of all of them. A migration whose
 * settings cannot be read is left out with a warning, rather than blocking
 * every other one.
 */
export async function loadAllSavedTargetVpcCidrs(): Promise<
  ISavedTargetVpcCidr[]
> {
  let entries;
  try {
    entries = await fs.readdir(getMigrationsDir(), { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const saved = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory())
      .map(async ({ name: migrationId }) => {
        try {
          const settings = await loadExecutionSettings(migrationId);
          const ranges = Object.entries(settings?.databases ?? {}).flatMap(
            ([
              dbIdentifier,
              { targetAwsAccountId, targetVpcCidr, clientVpnCidr },
            ]) =>
              targetVpcCidr
                ? [
                    {
                      migrationId,
                      dbIdentifier,
                      ...(targetAwsAccountId ? { targetAwsAccountId } : {}),
                      targetVpcCidr,
                      ...(clientVpnCidr ? { clientVpnCidr } : {}),
                    },
                  ]
                : [],
          );
          return { savedAt: settings?.updatedAt ?? '', ranges };
        } catch (error) {
          console.warn(
            `[ExecutionSettings] Left the target VPC ranges of migration ${migrationId} out of the overlap check: ${errorMessage(error)}`,
          );
          return { savedAt: '', ranges: [] };
        }
      }),
  );
  return saved
    .sort((a, b) => b.savedAt.localeCompare(a.savedAt))
    .flatMap(({ ranges }) => ranges);
}

// Tail of the pending updates per migration. Waves of one migration can run
// side by side, and each one's configureExecutionSettings task rewrites the
// same file.
const inTurn = oneAtATimePerKey();

/**
 * Read, change and save the execution settings as one step: updates of the
 * same migration run one at a time, so one never saves over another's change.
 * `update` gets `null` when nothing has been saved yet.
 */
export async function updateExecutionSettings(
  migrationId: string,
  update: (
    current: IMigrationExecutionSettings | null,
  ) => IMigrationExecutionSettings,
): Promise<IMigrationExecutionSettings> {
  return inTurn(migrationId, async () =>
    saveExecutionSettings(
      migrationId,
      update(await loadExecutionSettings(migrationId)),
    ),
  );
}

function getProjectSettingsDir(projectName: string): string {
  return join(getDataDir(), 'projects', projectName);
}

/** The file keeps its old "phase8" name on purpose: it is stored data, and a
 * renamed path would mint a new ExternalId and break the trust policy of a
 * role already deployed with the old one. */
function getProjectExternalIdPath(projectName: string): string {
  return join(getProjectSettingsDir(projectName), 'phase8-external-id.json');
}

/** Pre-MR1 location: one ExternalId per migration attempt. Read-only now —
 * kept so migrations already in flight keep matching their deployed role. */
function getLegacyMigrationExternalIdPath(migrationId: string): string {
  return join(getMigrationSettingsDir(migrationId), 'phase8-external-id.json');
}

/**
 * Load the migration executor role's trust-policy ExternalId (§6.7.1),
 * generating and persisting one on first call. Stable across IaC
 * regenerations — a fresh UUID on every call would break a role trust policy
 * already deployed to a customer account with the earlier value.
 *
 * **Keyed on projectName, not migrationId.** The role name is keyed on
 * projectName (`mat-migration-executor-<projectName>`, and projectName derives
 * from the source `dbIdentifier`), so a second migration attempt of the same
 * database targets the *same already-deployed role*. Keying the nonce on
 * migrationId instead meant the second attempt generated a fresh UUID and
 * overwrote that role's trust policy, silently breaking the first migration.
 * Per-attempt rotation was never a security requirement: ExternalId has to be
 * unguessable and specific to the trust relationship, not fresh per attempt.
 *
 * The legacy per-migration file is read as a fallback and carried forward, so
 * regenerating the IaC of an in-flight migration keeps the value its already
 * deployed role trusts rather than minting a new one.
 *
 * Stored separately from execution-settings.json: that file holds
 * customer-editable migration settings, while the ExternalId is a
 * system-generated secret nonce with different semantics.
 */
export async function loadOrCreateExternalId(
  migrationId: string,
  projectName: string,
): Promise<string> {
  assertExternalIdProjectName(migrationId, projectName);

  const path = getProjectExternalIdPath(projectName);
  try {
    const content = await fs.readFile(path, 'utf-8');
    return (JSON.parse(content) as { externalId: string }).externalId;
  } catch {
    // Not stored per project yet: adopt the in-flight migration's value if
    // there is one, otherwise mint a fresh nonce.
    const externalId =
      (await readLegacyMigrationExternalId(migrationId)) ?? randomUUID();
    await fs.mkdir(getProjectSettingsDir(projectName), { recursive: true });
    await fs.writeFile(path, JSON.stringify({ externalId }, null, 2), 'utf-8');
    return externalId;
  }
}

/**
 * The stored ExternalId, read without writing anything: the project's file,
 * else the pre-MR1 per-migration one, else `null`. For a check that only
 * reports, such as the Deploy page's — it must not mint a nonce nobody's role
 * trusts, nor copy the legacy value forward. A file that is there but holds
 * no `externalId` string throws rather than reading as missing, so a damaged
 * file is not mistaken for a database whose IaC MAT never generated. That is
 * where it parts from {@link loadOrCreateExternalId}, which replaces such a
 * file with a new nonce.
 */
export async function loadExternalId(
  migrationId: string,
  projectName: string,
): Promise<string | null> {
  assertExternalIdProjectName(migrationId, projectName);
  return (
    (await readExternalIdFile(getProjectExternalIdPath(projectName))) ??
    (await readExternalIdFile(getLegacyMigrationExternalIdPath(migrationId)))
  );
}

function assertExternalIdProjectName(
  migrationId: string,
  projectName: string,
): void {
  if (!projectName) {
    throw new Error(
      `Cannot resolve the executor role's ExternalId for migration ${migrationId} without a projectName — ` +
        'it keys both the stored nonce and the executor role name.',
    );
  }
}

async function readExternalIdFile(path: string): Promise<string | null> {
  let content: string;
  try {
    content = await fs.readFile(path, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (error) {
    throw new Error(
      `ExternalId file ${path} is not valid JSON: ${(error as Error).message}`,
    );
  }
  const externalId = (parsed as { externalId?: unknown } | null)?.externalId;
  if (typeof externalId !== 'string' || externalId === '') {
    throw new Error(`ExternalId file ${path} holds no externalId.`);
  }
  return externalId;
}

async function readLegacyMigrationExternalId(
  migrationId: string,
): Promise<string | null> {
  try {
    const content = await fs.readFile(
      getLegacyMigrationExternalIdPath(migrationId),
      'utf-8',
    );
    return (JSON.parse(content) as { externalId: string }).externalId;
  } catch {
    return null;
  }
}

export function getRevisionFilePath(
  migrationId: string,
  revisionId: string,
): string {
  return join(getInventoryDir(migrationId), `${revisionId}.json`);
}

/**
 * Derive the inventory scope from a compound `activityId`.
 *
 * The orchestrator sends tasks a slash-joined BPMN path (e.g.
 * `Activity_oracleAssessment/Activity_discoverInventory`). Within a single
 * sub-workflow, multiple tasks (discover → review → assessment → …) operate on
 * the *same* inventory, so the scope is the parent CallActivity chain —
 * everything before the last segment. A top-level task (no `/`) has no scope.
 *
 * This scope is persisted on revisions and revision-history entries so that
 * sibling sub-workflows (e.g. Oracle vs SQL Server assessments) can both run
 * against the same migration without their inventories colliding.
 */
export function deriveInventoryScope(
  activityId: string | undefined,
): string | undefined {
  if (!activityId) return undefined;
  const lastSlash = activityId.lastIndexOf('/');
  if (lastSlash <= 0) return undefined;
  return activityId.slice(0, lastSlash);
}

/** True when a revision's stored scope matches the requested scope. */
function matchesScope(
  revisionScope: string | undefined,
  scope: string | undefined,
): boolean {
  return (revisionScope ?? undefined) === (scope ?? undefined);
}

export async function loadRevision(
  migrationId: string,
  revisionId: string,
): Promise<IInventoryData> {
  const filePath = getRevisionFilePath(migrationId, revisionId);
  try {
    const content = await fs.readFile(filePath, 'utf-8');
    return JSON.parse(content) as IInventoryData;
  } catch {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: `Inventory revision ${revisionId} not found for migration ${migrationId}`,
    });
  }
}

/**
 * Distinct source engines present across a migration's inventory records. A
 * mixed migration returns more than one.
 */
export async function listMigrationEngines(
  migrationId: string,
): Promise<SourceEngine[]> {
  const revisions = await readRevisionFiles(migrationId);
  const engines = new Set<SourceEngine>();
  for (const revision of revisions) {
    for (const record of revision.records) {
      const engine = record.sourceEngine as SourceEngine | undefined;
      if (engine && SOURCE_ENGINES.includes(engine)) engines.add(engine);
    }
  }
  return [...engines];
}

async function readRevisionFiles(
  migrationId: string,
): Promise<IInventoryData[]> {
  const inventoryDir = getInventoryDir(migrationId);
  let files: string[];
  try {
    files = await fs.readdir(inventoryDir);
  } catch {
    return [];
  }
  const jsonFiles = files.filter(
    (f) => f.endsWith('.json') && f !== 'revision-history.json',
  );

  const revisions: IInventoryData[] = [];
  for (const file of jsonFiles) {
    try {
      const content = await fs.readFile(join(inventoryDir, file), 'utf-8');
      revisions.push(JSON.parse(content) as IInventoryData);
    } catch {
      // Skip invalid files
    }
  }
  return revisions;
}

/**
 * Find the latest revision for a migration, scoped to `scope`.
 * Returns undefined if no revisions match.
 */
export async function findLatestRevisionIdInScope(
  migrationId: string,
  scope: string | undefined,
): Promise<string | undefined> {
  const revisions = await readRevisionFiles(migrationId);
  let latestId: string | undefined;
  let latestTimestamp = '';
  for (const rev of revisions) {
    if (!matchesScope(rev.activityId, scope)) continue;
    const timestamp = rev.uploadedAt || '';
    if (!latestId || timestamp > latestTimestamp) {
      latestId = rev.revisionId;
      latestTimestamp = timestamp;
    }
  }
  return latestId;
}

/**
 * Find and return the latest revision for a migration within a scope,
 * or null if none exist.
 */
export async function findLatestRevisionInScope(
  migrationId: string,
  scope: string | undefined,
): Promise<IInventoryData | null> {
  const revisions = await readRevisionFiles(migrationId);
  let latest: IInventoryData | null = null;
  let latestTimestamp = '';
  for (const rev of revisions) {
    if (!matchesScope(rev.activityId, scope)) continue;
    const timestamp = rev.uploadedAt || '';
    if (!latest || timestamp > latestTimestamp) {
      latest = rev;
      latestTimestamp = timestamp;
    }
  }
  return latest;
}

/**
 * Return the latest-revision records across *every* scope for a migration
 * (union, one entry per scope's newest revision) — used by validation that
 * needs to see the whole migration's current inventory regardless of which
 * sub-workflow scope assessed it (e.g. Route × Worker-placement consistency
 * checks, which are migration-wide, not scope-wide).
 */
export async function findAllLatestRecordsAcrossScopes(
  migrationId: string,
): Promise<IInventoryRecord[]> {
  const revisions = await readRevisionFiles(migrationId);
  const latestByScope = new Map<string, IInventoryData>();
  for (const revision of revisions) {
    const key = revision.activityId ?? '';
    const existing = latestByScope.get(key);
    if (
      !existing ||
      (revision.uploadedAt || '') > (existing.uploadedAt || '')
    ) {
      latestByScope.set(key, revision);
    }
  }
  return Array.from(latestByScope.values()).flatMap((r) => r.records);
}

/**
 * Look up inventory records by entity id across *every* scope for a migration.
 * For each requested id, returns the record from the newest revision (by
 * `uploadedAt`) that contains it.
 *
 * Used when a downstream task (e.g. the execution workflow's IaC generation)
 * needs records that were assessed in different sub-workflow scopes. For
 * example, a Mixed Oracle + SQL Server assessment writes Oracle records under
 * one scope and SQL Server records under another; the execution workflow runs
 * at the top level and can't pick a single scope.
 *
 * Ids not found in any revision are returned in `missingIds`.
 */
export async function findRecordsAcrossScopes(
  migrationId: string,
  entityIds: string[],
): Promise<{ records: IInventoryRecord[]; missingIds: string[] }> {
  const revisions = await readRevisionFiles(migrationId);
  // Newest revisions first so the first hit per id wins.
  revisions.sort((a, b) =>
    (b.uploadedAt || '').localeCompare(a.uploadedAt || ''),
  );

  const wanted = new Set(entityIds);
  const found = new Map<string, IInventoryRecord>();
  for (const revision of revisions) {
    if (found.size === wanted.size) break;
    for (const record of revision.records) {
      const id = record.dbIdentifier;
      if (!id || !wanted.has(id) || found.has(id)) continue;
      found.set(id, record);
    }
  }

  const records = entityIds
    .map((id) => found.get(id))
    .filter((r): r is IInventoryRecord => r !== undefined);
  const missingIds = entityIds.filter((id) => !found.has(id));
  return { records, missingIds };
}

/**
 * Save a new revision under a migration, tagged with `scope`.
 */
export async function saveRevisionInScope(
  migrationId: string,
  records: IInventoryRecord[],
  fileName: string | undefined,
  scope: string | undefined,
): Promise<{ revisionId: string; filePath: string }> {
  const revisionId = randomUUID();
  const inventoryDir = getInventoryDir(migrationId);
  await fs.mkdir(inventoryDir, { recursive: true });

  const revisionData: IInventoryData = {
    migrationId,
    revisionId,
    activityId: scope,
    records,
    fileName,
    uploadedAt: new Date().toISOString(),
  };

  const filePath = getRevisionFilePath(migrationId, revisionId);
  await fs.writeFile(filePath, JSON.stringify(revisionData, null, 2), 'utf-8');
  return { revisionId, filePath };
}

/**
 * Append a revision-history entry, ensuring it is tagged with `scope` so
 * per-activity views (field edit history popovers, etc.) can filter to only
 * the entries relevant to their sub-workflow.
 */
export async function appendScopedRevisionMetadata(
  migrationId: string,
  metadata: IRevisionMetadata,
  scope: string | undefined,
): Promise<void> {
  await appendRevisionMetadataRaw(migrationId, {
    ...metadata,
    activityId: scope,
  });
}
