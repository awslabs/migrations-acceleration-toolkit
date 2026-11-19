/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { IServerBackupPlan } from '../execution-runtime/native-backup-plan.js';
import { localBackupFolder } from '../execution-runtime/native-backup-locations.js';
import { codeFence } from '../schema/guidance-code-fence.js';
import { escapeMarkdown } from '../utils/markdown.js';
import {
  backsUpToS3,
  type IWave,
  type IWaveServer,
} from './sqlserver-guidance-wave.js';

const NO_DATABASES_NOTE =
  'No migration databases MAT can restore are listed for this server. List them in Review Inventory.';

type ServerSection = (server: IWaveServer) => string;

export function renderWaveSections(
  { servers, loadError }: IWave,
  renderServer: ServerSection,
  fallback: string,
): string {
  if (servers) return servers.map(renderServer).join('\n');
  return loadError
    ? `MAT could not build this wave's commands: ${escapeMarkdown(loadError)}\n\n${fallback}`
    : fallback;
}

/** Text alone, or text and the code that follows it. */
export type ICommandBlock =
  | {
      readonly intro: string;
      readonly language?: never;
      readonly build?: never;
      readonly placeholders?: never;
    }
  | {
      readonly intro?: string;
      readonly language: string;
      readonly build: (plan: IServerBackupPlan) => string;
      readonly placeholders?: readonly string[];
    };

export function numbered(steps: ICommandBlock[][]): ICommandBlock[] {
  return steps.flatMap(([first, ...rest], index) => [
    { ...first, intro: `${index + 1}. ${first.intro}` },
    ...rest,
  ]);
}

export function deploymentSection(
  server: IWaveServer,
  blocks: ICommandBlock[],
): string {
  return [
    `### ${escapeMarkdown(server.serverName)}`,
    '',
    ...commandLines(server.plan, blocks),
  ].join('\n');
}

export function commandLines(
  plan: IServerBackupPlan,
  blocks: ICommandBlock[],
): string[] {
  return blocks.flatMap((block) => [
    ...(block.intro ? [block.intro, ''] : []),
    ...(block.build
      ? [
          codeFence(
            block.language,
            block.build(plan).trimEnd(),
            block.placeholders,
          ),
          '',
        ]
      : []),
  ]);
}

export function serverSection(
  { serverName, plan }: IWaveServer,
  blocks: ICommandBlock[],
  subtitle: string,
): string {
  const lines = [
    `### ${escapeMarkdown(serverName)} · ${escapeMarkdown(subtitle)}`,
    '',
  ];
  if (plan.databaseNames.length > 0) {
    lines.push(...commandLines(plan, blocks));
  } else {
    lines.push(NO_DATABASES_NOTE, '');
  }
  if (plan.manualDatabaseNames.length > 0) {
    lines.push(
      `Migrate these manually; MAT cannot restore their names: ${plan.manualDatabaseNames.map(escapeMarkdown).join(', ')}.`,
      '',
    );
  }
  return lines.join('\n');
}

export function backupDestination({ plan }: IWaveServer): string {
  return backsUpToS3(plan)
    ? 'backs up to S3'
    : `backs up to ${plan.backupFolder}`;
}

/** The text for one database, or for several. */
export function oneOrSeveral(
  names: readonly string[],
  one: string,
  several: string,
): string {
  return names.length === 1 ? one : several;
}

export function databaseList({ databaseNames }: IServerBackupPlan): string {
  return databaseNames.map(escapeMarkdown).join(', ');
}

export function allDatabases({ plan }: IWaveServer): string {
  return [...plan.databaseNames, ...plan.manualDatabaseNames]
    .map(escapeMarkdown)
    .join(', ');
}

/** Each database's folder of one kind on the server's disk. */
export function localFolders(
  plan: IServerBackupPlan,
  folder: string,
): string[] {
  return plan.databaseNames.map((databaseName) =>
    localBackupFolder(plan.backupFolder, databaseName, folder),
  );
}

export function inlineCode(texts: readonly string[]): string {
  return texts.map((text) => `\`${text}\``).join(', ');
}
