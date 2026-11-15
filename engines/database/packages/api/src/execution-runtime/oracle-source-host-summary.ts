/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { promises as fs } from 'fs';
import type { IWaveRoster } from '../schema/wave-roster.js';
import type { ISourceHostSummary } from '../schema/oracle-execution-tasks.js';
import { sourceHostKey } from './host-pool.js';
import { readWaveRoster } from './wave-roster-store.js';
import { ORACLE_EXECUTION_ROUTE } from './oracle-execution-route.js';
import { getMigrationsDir } from '../procedures/inventory-io.js';
import { wavesDir } from './wave-files.js';
import { ORACLE_STEPS } from './oracle-steps.js';

/**
 * Every wave roster the engine holds, across migrations. The Source host slots
 * are shared by the whole engine process (host-pool.ts), so what else runs on
 * a host is a question about every wave, not just this one.
 */
export async function listWaveRosters(): Promise<IWaveRoster[]> {
  const rosters: IWaveRoster[] = [];
  let migrationIds: string[];
  try {
    migrationIds = await fs.readdir(getMigrationsDir());
  } catch {
    return rosters;
  }
  for (const migrationId of migrationIds) {
    let waveIds: string[];
    try {
      waveIds = await fs.readdir(wavesDir(migrationId));
    } catch {
      continue;
    }
    for (const waveId of waveIds) {
      const roster = await readWaveRoster(migrationId, waveId).catch(
        () => null,
      );
      if (roster) rosters.push(roster);
    }
  }
  return rosters;
}

const isSameWave = (a: IWaveRoster, b: IWaveRoster) =>
  a.migrationId === b.migrationId && a.waveId === b.waveId;

/**
 * Per Source host, what the wave's next A1 puts on its disk (02 §5.5 の 2):
 * the dumps of the Hybrid databases still to export, and the dumps already
 * there from databases of this wave whose Export succeeded but whose Import
 * has not yet removed them. A1 exports both Paths together, so this is the
 * same at UA1 and UB1. DBA-mode databases are left out: MAT does not run
 * their Export.
 *
 * The size is the database's storageUsedGb, an upper bound: a schema-mode
 * dump of the migration schemas is usually smaller.
 *
 * It also names the databases of other waves whose DMS CDC is running on the
 * same host (06 D-8): not counted against the host's Export slots, but they
 * read the same Source.
 */
export function summarizeSourceHosts(
  roster: IWaveRoster,
  storageUsedGb: Readonly<Record<string, number | undefined>>,
  allRosters: readonly IWaveRoster[],
): ISourceHostSummary[] {
  const hosts = new Map<string, ISourceHostSummary>();
  const hostOf = (key: string, host: string | undefined) => {
    let summary = hosts.get(key);
    if (!summary) {
      summary = {
        ...(host ? { host } : {}),
        exportDatabases: [],
        exportGb: 0,
        leftoverDatabases: [],
        leftoverGb: 0,
        sizeUnknown: [],
        otherWaveCdc: [],
      };
      hosts.set(key, summary);
    }
    return summary;
  };
  const add = (
    summary: ISourceHostSummary,
    id: string,
    to: 'export' | 'leftover',
  ) => {
    const size = storageUsedGb[id];
    if (to === 'export') summary.exportDatabases.push(id);
    else summary.leftoverDatabases.push(id);
    if (size === undefined) summary.sizeUnknown.push(id);
    else if (to === 'export') summary.exportGb += size;
    else summary.leftoverGb += size;
  };

  for (const entity of Object.values(roster.entities)) {
    if (entity.state !== 'active' || entity.mode !== 'hybrid') continue;
    const key = sourceHostKey(entity.dbIdentifier, entity.sourceHost);
    const exported =
      entity.steps[ORACLE_STEPS.dataPumpExport]?.status === 'succeeded';
    const imported =
      entity.steps[ORACLE_STEPS.importToRds]?.status === 'succeeded';
    if (!exported)
      add(hostOf(key, entity.sourceHost), entity.dbIdentifier, 'export');
    else if (!imported) {
      add(hostOf(key, entity.sourceHost), entity.dbIdentifier, 'leftover');
    }
  }
  // A host where nothing is left to export has no Export to plan for.
  for (const [key, summary] of hosts) {
    if (summary.exportDatabases.length === 0) hosts.delete(key);
  }

  for (const other of allRosters) {
    if (isSameWave(other, roster)) continue;
    for (const entity of Object.values(other.entities)) {
      if (
        entity.state !== 'active' ||
        !ORACLE_EXECUTION_ROUTE.syncRunning(entity)
      )
        continue;
      // A database with no recorded host counts as a host of its own, so it
      // shares a host with nothing in another wave.
      if (!entity.sourceHost?.trim()) continue;
      const summary = hosts.get(
        sourceHostKey(entity.dbIdentifier, entity.sourceHost),
      );
      summary?.otherWaveCdc.push({
        migrationId: other.migrationId,
        waveId: other.waveId,
        dbIdentifier: entity.dbIdentifier,
      });
    }
  }
  return [...hosts.values()];
}
