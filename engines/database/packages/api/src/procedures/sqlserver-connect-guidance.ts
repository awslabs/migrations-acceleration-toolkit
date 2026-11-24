/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { migrationStackName } from '../execution-runtime/project-scoped-names.js';
import { reachedThroughClientVpn } from './execution-settings-rules.js';
import {
  restoresOverPeering,
  restoresToRdsOverPeering,
} from './sqlserver-execution-settings-rules.js';
import {
  assertSafeServer,
  connectsThroughClientVpn,
  type IWave,
  type IWaveServer,
} from './sqlserver-guidance-wave.js';
import {
  deploymentSection,
  numbered,
  type ICommandBlock,
} from './sqlserver-guidance-sections.js';
import {
  peeringConnectSteps,
  peeringCredentialsNote,
  peeringRemovalSteps,
} from './sqlserver-peering-guidance.js';

const CONNECT_STEP_TITLE = 'Connect MAT to the target VPC';
/** The page that connects MAT to each server's target VPC, as the other pages name it. */
export const CONNECT_STEP = `**${CONNECT_STEP_TITLE}**`;

const AWS_VPN_CLIENT_DOWNLOAD =
  'https://aws.amazon.com/vpn/client-vpn-download/';

/** How MAT reaches the server's database: through its VPN on a laptop, or a peering in AWS. */
export function connectServerSection(server: IWaveServer): string {
  const steps = connectsThroughClientVpn(server)
    ? clientVpnSteps(server)
    : peeringConnectSteps(server);
  return deploymentSection(
    server,
    steps.length > 1 ? numbered(steps) : steps.flat(),
  );
}

function clientVpnSteps(server: IWaveServer): ICommandBlock[][] {
  assertSafeServer(server);
  const { region } = server;
  const { projectName } = server.plan;
  const endpointId = `aws cloudformation describe-stacks --region ${region} --stack-name ${migrationStackName(projectName)} --query "Stacks[0].Outputs[?OutputKey=='ClientVpnEndpointId'].OutputValue" --output text`;
  return [
    [
      {
        intro:
          "**Create its VPN configuration file**, once the stacks are deployed, with your client certificate, in the `mat-vpn-certs` folder from **A certificate for the VPN into each server's VPC** on **Deploy infrastructure**. Run this in bash or zsh:",
        language: 'bash',
        placeholders: ['<path to>'],
        build: () =>
          [
            'cd <path to>/mat-vpn-certs',
            `aws ec2 export-client-vpn-client-configuration --region ${region} --client-vpn-endpoint-id "$(${endpointId})" --output text > ${projectName}.ovpn`,
            `chmod 600 ${projectName}.ovpn`,
            `printf '<cert>\\n%s\\n</cert>\\n<key>\\n%s\\n</key>\\n' "$(cat client.crt)" "$(cat client.key)" >> ${projectName}.ovpn`,
          ].join(' &&\n'),
      },
    ],
    [
      {
        intro: `**Connect this computer to the server's VPC**, so MAT can reach its database. In the [AWS VPN Client](${AWS_VPN_CLIENT_DOWNLOAD}), choose **File**, then **Manage Profiles**, then **Add Profile**. Name the profile \`${projectName}\`, select \`mat-vpn-certs/${projectName}.ovpn\`, and choose **Add Profile**. Then choose the \`${projectName}\` profile and **Connect**. Stay connected until you clean up: you reach RDS through it too. If the connection drops, for example while this computer sleeps, connect again: MAT catches up.`,
      },
    ],
  ];
}

const UNDO_CONNECTION_INTRO =
  "To back out of a server's connection, for example before you destroy its stacks with **Deploy infrastructure**'s **Roll back the deployment**, run its commands below: a peering left behind can keep CloudFormation from deleting the VPC.";

/** How to remove each server's peering with MAT's VPC, for a wave that has any; a laptop's VPN goes with the stacks. */
export function undoConnectionSection({ servers = [] }: IWave): string {
  const peered = servers.filter(
    (server) => peeringRemovalSteps(server).length > 0,
  );
  if (peered.length === 0) return '';
  return [
    '## Undo the connection',
    '',
    UNDO_CONNECTION_INTRO,
    '',
    ...peered.map((server) => {
      const steps = peeringRemovalSteps(server);
      return deploymentSection(
        server,
        steps.length > 1 ? numbered(steps) : steps.flat(),
      );
    }),
  ].join('\n');
}

/** Where to look when MAT can't reach a server's database, by how this page connects MAT to it, in a failure's plain text; nothing when this page doesn't connect it. */
export function targetPathAdvice(record: {
  recMigrationStrategy?: string;
  recTargetPlatform?: string;
}): string {
  if (restoresToRdsOverPeering(record)) {
    return `Run Check the peering is active on ${CONNECT_STEP_TITLE} to see whether its peering is in place.`;
  }
  if (restoresOverPeering(record)) {
    return `Check the peering and routes that Let MAT reach its database on ${CONNECT_STEP_TITLE} asks for.`;
  }
  if (
    reachedThroughClientVpn({
      sourceEngine: 'sqlserver',
      recMigrationStrategy: record.recMigrationStrategy,
    })
  ) {
    return `Check that this computer is connected to its VPN, as Connect this computer to the server's VPC on ${CONNECT_STEP_TITLE} says.`;
  }
  return '';
}

/** The credentials the page's commands run with. */
export function connectCredentialsItems(wave: IWave): string {
  return `- Credentials in your terminal for the target account.${peeringCredentialsNote(wave)}\n`;
}
