/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { escapeMarkdown } from '../utils/markdown.js';
import {
  withCustomerDms,
  type IWaveServer,
} from './sqlserver-guidance-wave.js';
import { allDatabases, oneOrSeveral } from './sqlserver-guidance-sections.js';
import { migrationSyncStackName } from '../execution-runtime/project-scoped-names.js';
import { dmsSourceSecretName } from '../execution-runtime/source-db-secret.js';
import {
  CDC_TASK_CREATION_NOTE,
  DMS_GUIDE,
  CUSTOMER_DMS_SYNC_STACK_CONTENTS,
} from './customer-dms.js';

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
    url: `${DMS_GUIDE}/CHAP_Source.SQLServer.html`,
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
  const name = escapeMarkdown(server.serverName);
  return [
    `### ${name} · ${label}`,
    '',
    `Bring ${allDatabases(server)} up to the cutover as AWS's guide to [${label}](${url}) describes: everything copied to the target except the changes made after the applications stop.`,
    ...(withCustomerDms(server)
      ? [
          '',
          `\`${migrationSyncStackName(server.plan.projectName)}\` has ${CUSTOMER_DMS_SYNC_STACK_CONTENTS}: fill in \`${dmsSourceSecretName(server.plan.projectName)}\` and set up [change data capture](${DMS_GUIDE}/CHAP_Source.SQLServer.CDC.html) on ${name}. ${CDC_TASK_CREATION_NOTE}`,
        ]
      : []),
    '',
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
