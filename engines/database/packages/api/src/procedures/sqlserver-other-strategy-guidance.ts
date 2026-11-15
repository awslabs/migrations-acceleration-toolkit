/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { escapeMarkdown } from '../utils/markdown.js';
import type { IWaveServer } from './sqlserver-guidance-wave.js';
import {
  allDatabases,
  commandLines,
  numbered,
  oneOrSeveral,
} from './sqlserver-guidance-sections.js';
import { preDowntimeSteps } from './sqlserver-cutover-guidance.js';

const MIGRATION_GUIDE =
  'https://docs.aws.amazon.com/prescriptive-guidance/latest/migration-sql-server';
const STRATEGY_GUIDES: Record<
  string,
  { readonly label: string; readonly url: string }
> = {
  'native-backup-restore-replication': {
    label: 'native backup and restore, then transactional replication',
    url: `${MIGRATION_GUIDE}/trans-rep.html`,
  },
  'native-backup-restore-dms': {
    label: 'native backup and restore, then AWS DMS',
    url: 'https://docs.aws.amazon.com/dms/latest/userguide/CHAP_Source.SQLServer.html',
  },
  'db-mirroring': {
    label: 'database mirroring',
    url: `${MIGRATION_GUIDE}/db-mirroring.html`,
  },
  'distributed-availability-group': {
    label: 'a distributed availability group',
    url: `${MIGRATION_GUIDE}/distributed-groups.html`,
  },
  'native-log-shipping': {
    label: 'log shipping',
    url: `${MIGRATION_GUIDE}/log-shipping.html`,
  },
};
const OTHER_METHODS_GUIDE = {
  label: 'the method you choose',
  url: `${MIGRATION_GUIDE}/methods.html`,
};

function strategyGuide({ migrationStrategy }: IWaveServer): {
  readonly label: string;
  readonly url: string;
} {
  return STRATEGY_GUIDES[migrationStrategy ?? ''] ?? OTHER_METHODS_GUIDE;
}

export function otherStrategyToCutoverSection(server: IWaveServer): string {
  const { label, url } = strategyGuide(server);
  return [
    `### ${escapeMarkdown(server.serverName)} · ${label}`,
    '',
    ...commandLines(
      server.plan,
      numbered([
        [
          {
            intro: `**Bring ${allDatabases(server)} up to the cutover** as AWS's guide to [${label}](${url}) describes: everything copied to the target except the changes made after the applications stop.`,
          },
        ],
        ...preDowntimeSteps(server),
      ]),
    ),
  ].join('\n');
}

export function otherStrategyFinishSection(server: IWaveServer): string {
  const { label, url } = strategyGuide(server);
  return [
    `### ${escapeMarkdown(server.serverName)} · ${label}`,
    '',
    `Copy the last changes to ${allDatabases(server)} and bring ${oneOrSeveral([...server.plan.databaseNames, ...server.plan.manualDatabaseNames], 'it', 'them')} online on the target, as AWS's guide to [${label}](${url}) describes.`,
    '',
  ].join('\n');
}
