/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  migrationStackName,
  networkStackName,
} from '../execution-runtime/project-scoped-names.js';
import { escapeMarkdown, oneLine } from '../utils/markdown.js';
import {
  DATABASE_SUBNET_GROUP,
  MAT_VPC_PLACEHOLDERS,
  matVpcCidr,
  matVpcSettings,
  type IMatVpc,
} from './target-vpc.js';
import {
  assertSafeServer,
  peersWithMatOnRds,
  peersWithMatByHand,
  targetDatabase,
  type IWave,
  type IWaveServer,
} from './sqlserver-guidance-wave.js';
import type { ICommandBlock } from './sqlserver-guidance-sections.js';
import {
  acceptedPeeringLookup,
  commandsOnceFound,
  livePeeringsList,
  MAT_SUBNET_GROUP,
  peeringAcceptance,
  peeringDeletionById,
  peeringName,
  peeringRequest,
  peeringsDeletion,
  PEERING_ID_PLACEHOLDER,
  routesCheck,
  routesRemoval,
  routesThroughPeering,
  subnetsLookup,
  TARGET_VPC_RANGE_PLACEHOLDER,
  targetVpcLookup,
  vpcPeeringsList,
  VPC_ID_RE,
  type IPeering,
  type ITargetSide,
  type ShellLine,
} from './sqlserver-peering-commands.js';

const PLACEHOLDERS = [
  TARGET_VPC_RANGE_PLACEHOLDER,
  PEERING_ID_PLACEHOLDER,
  ...Object.values(MAT_VPC_PLACEHOLDERS),
];

const TARGET_ACCOUNT_PERMISSIONS = [
  'cloudformation:DescribeStacks',
  'ec2:CreateVpcPeeringConnection',
  'ec2:CreateTags',
  'ec2:DescribeVpcPeeringConnections',
  'ec2:DeleteVpcPeeringConnection',
  'ec2:DescribeSubnets',
  'ec2:DescribeRouteTables',
  'ec2:CreateRoute',
  'ec2:ReplaceRoute',
  'ec2:DeleteRoute',
];

const MAT_ACCOUNT_PERMISSIONS = [
  'ec2:DescribeVpcPeeringConnections',
  'ec2:AcceptVpcPeeringConnection',
  'ec2:DescribeSubnets',
  'ec2:DescribeRouteTables',
  'ec2:CreateRoute',
  'ec2:ReplaceRoute',
  'ec2:DeleteRoute',
];

function matVpcOf(server: IWaveServer): IMatVpc {
  return server.matVpc ?? matVpcSettings();
}

/** Why MAT can't put its VPC's ID in the commands, if it can't. */
function checkMatVpcId({ vpcId }: IMatVpc): string | undefined {
  if (vpcId === undefined) {
    return "`MAT_VPC_ID` isn't set, so MAT can't give the commands that peer each server's VPC with MAT's. Redeploy MAT, then come back to this page.";
  }
  if (!VPC_ID_RE.test(vpcId)) {
    return `\`MAT_VPC_ID\` is "${escapeMarkdown(oneLine(vpcId))}", not a VPC ID, so MAT can't give the commands that peer each server's VPC with MAT's. Redeploy MAT, then come back to this page.`;
  }
  return undefined;
}

/** What keeps MAT from giving the commands that peer the server's VPC with MAT's, for a server on RDS. */
export function checkPeeringCommandsFor(
  server: IWaveServer,
): string | undefined {
  return peersWithMatOnRds(server)
    ? checkMatVpcId(matVpcOf(server))
    : undefined;
}

/** MAT has what the commands need: a server on RDS, and its own VPC's ID. */
export function canGivePeeringCommands(server: IWaveServer): boolean {
  return (
    peersWithMatOnRds(server) && checkPeeringCommandsFor(server) === undefined
  );
}

/** What keeps MAT from giving the wave's peering commands, if anything does. */
export function checkPeeringCommands({
  servers = [],
}: IWave): string | undefined {
  return servers.map(checkPeeringCommandsFor).find(Boolean);
}

export const NO_PEERING_COMMANDS_TITLE = "MAT can't give the peering commands";

/** The notice that names why MAT gives no peering commands. */
export function noPeeringCommandsNote(problem: string): string {
  return `**${NO_PEERING_COMMANDS_TITLE}.** ${problem}`;
}

/** Its commands use only these checked values, never the server's name, which the inventory gives. */
function targetSideOf(server: IWaveServer): ITargetSide {
  assertSafeServer(server);
  return {
    projectName: server.plan.projectName,
    target: {
      accountId: server.accountId,
      region: server.region,
      cidr: server.targetVpcCidr ?? TARGET_VPC_RANGE_PLACEHOLDER,
    },
  };
}

function peeringOf(server: IWaveServer): IPeering {
  const targetSide = targetSideOf(server);
  const mat = matVpcOf(server);
  const { vpcId } = mat;
  const problem = checkMatVpcId(mat);
  if (problem || vpcId === undefined) throw new Error(problem);
  return { ...targetSide, mat, matVpcId: vpcId };
}

function bashBlock(intro: string, lines: readonly ShellLine[]): ICommandBlock {
  const code = lines.join('\n');
  return {
    intro,
    language: 'bash',
    placeholders: PLACEHOLDERS.filter((placeholder) =>
      code.includes(placeholder),
    ),
    build: () => code,
  };
}

function targetCredentials({ target }: Pick<IPeering, 'target'>): string {
  return `with credentials for the target account, \`${target.accountId}\``;
}

function matCredentials(peering: IPeering): string {
  const { target, mat } = peering;
  return target.accountId === mat.accountId
    ? `${targetCredentials(peering)}, which is also MAT's`
    : `with credentials for MAT's account, \`${mat.accountId}\``;
}

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function unknownMatAccountNote({ mat }: IPeering): string {
  return mat.accountLookupError
    ? ` ${escapeMarkdown(oneLine(mat.accountLookupError))} Replace \`${MAT_VPC_PLACEHOLDERS.accountId}\` below with the ID of the account MAT runs in.`
    : '';
}

const NOT_FOUND_NOTE =
  'If it says what it could not find, fix that, then run it again.';

/** The steps that let MAT in AWS reach a server's database, or why it can't give them. */
export function peeringConnectSteps(server: IWaveServer): ICommandBlock[][] {
  if (canGivePeeringCommands(server)) return matPeeringSteps(server);
  if (peersWithMatByHand(server)) return [[uncoveredPeeringNote(server)]];
  const problem = checkPeeringCommandsFor(server);
  return problem ? [[{ intro: noPeeringCommandsNote(problem) }]] : [];
}

/** The steps that peer a server's VPC with MAT's, once its stacks are deployed. */
function matPeeringSteps(server: IWaveServer): ICommandBlock[][] {
  const peering = peeringOf(server);
  const serverName = escapeMarkdown(server.serverName);
  const { projectName, target, mat, matVpcId } = peering;
  const crossRegion = target.region !== mat.region;
  return [
    [
      bashBlock(
        `**Ask to peer its VPC with MAT's**, once its stacks are deployed, ${targetCredentials(peering)}.${unknownMatAccountNote(peering)} In this block, \`describe-stacks\` reads ${serverName}'s VPC from its \`${networkStackName(projectName)}\` stack, and \`create-vpc-peering-connection\` asks to peer it with MAT's VPC, \`${matVpcId}\`, in MAT's account, \`${mat.accountId}\`${crossRegion ? `, and MAT's Region, ${mat.region}` : ''}. The request is named \`${peeringName(peering)}\`. It prints the peering's ID and \`initiating-request\` or \`pending-acceptance\`. MAT's account has 7 days to accept it:`,
        commandsOnceFound(
          [targetVpcLookup(peering)],
          [peeringRequest(peering)],
        ),
      ),
    ],
    [
      bashBlock(
        `**Accept the peering in MAT's account**, ${matCredentials(peering)}. The loop waits up to 2 minutes for the request to reach MAT's VPC, and finds it by the account it comes from, \`${target.accountId}\`, and ${serverName}'s range, \`${target.cidr}\`, so you accept no one else's. \`accept-vpc-peering-connection\` prints \`provisioning\` or \`active\`. ${NOT_FOUND_NOTE}`,
        peeringAcceptance(peering),
      ),
    ],
    [
      bashBlock(
        `**Route MAT's subnets to its VPC**, ${matCredentials(peering)}. MAT runs in its VPC's private subnets. This adds a route to ${serverName}'s range, \`${target.cidr}\`, through the peering to each of their route tables, and prints \`True\` for each. Running it again is safe: it skips a route that is already there. ${NOT_FOUND_NOTE}`,
        commandsOnceFound(
          [
            acceptedPeeringLookup(peering, 'mat'),
            subnetsLookup({
              from: mat,
              vpc: { id: matVpcId },
              subnetGroup: MAT_SUBNET_GROUP,
            }),
          ],
          routesThroughPeering({ from: mat, to: target, conflict: 'toTarget' }),
        ),
      ),
    ],
    [
      bashBlock(
        `**Route its database's subnets to MAT's VPC**, ${targetCredentials(peering)}. The database sits in its VPC's isolated subnets. This adds a route to MAT's range, \`${mat.cidr}\`, through the peering to each of their route tables, and prints \`True\` for each. The database's security group already admits that range: the \`${migrationStackName(projectName)}\` stack adds the rule. Across Regions, the accepted peering can take a minute to show here. Running it again is safe: it skips a route that is already there. ${NOT_FOUND_NOTE}`,
        commandsOnceFound(
          [
            targetVpcLookup(peering),
            acceptedPeeringLookup(peering, 'target'),
            subnetsLookup({
              from: target,
              vpc: { variable: 'vpc' },
              subnetGroup: DATABASE_SUBNET_GROUP,
            }),
          ],
          routesThroughPeering({ from: target, to: mat, conflict: 'toMat' }),
        ),
      ),
    ],
    [
      bashBlock(
        `**Check the peering**, ${targetCredentials(peering)}. \`describe-vpc-peering-connections\` lists ${serverName}'s live peering with MAT's VPC: it should show \`active\`. If it lists none, the request failed, was rejected or expired: make it again with **Ask to peer its VPC with MAT's**. \`describe-route-tables\` should print a line for each of its isolated subnets, with the peering's ID and \`active\`:`,
        commandsOnceFound(
          [targetVpcLookup(peering)],
          [
            livePeeringsList(peering),
            routesCheck({ from: target, to: mat, vpc: { variable: 'vpc' } }),
          ],
        ),
      ),
      bashBlock(
        `Then, ${matCredentials(peering)}, this should print the same for each of MAT's private subnets:`,
        [routesCheck({ from: mat, to: target, vpc: { id: matVpcId } })],
      ),
    ],
  ];
}

/**
 * The routes through a server's peering with MAT's VPC, then the peering, or
 * the request if MAT's account never accepted it, which only its requester
 * can withdraw.
 */
function matPeeringRemovalSteps(server: IWaveServer): ICommandBlock[][] {
  const peering = peeringOf(server);
  const serverName = escapeMarkdown(server.serverName);
  const { target, mat } = peering;
  const routesToMat = `Remove ${serverName}'s routes to MAT's VPC`;
  const matRoutes = `Remove MAT's routes to ${serverName}'s VPC`;
  const deletion = `Delete the peering between ${serverName}'s VPC and MAT's`;
  return [
    [
      bashBlock(
        `**${routesToMat}**, ${targetCredentials(peering)}. The routes go before the peering, so that neither VPC keeps a route to a peering that is gone. This removes ${serverName}'s routes to MAT's range, \`${mat.cidr}\`. If MAT's account never accepted the peering, there are none, and this and **${matRoutes}** remove nothing: still run **${deletion}**, which withdraws the request.${unknownMatAccountNote(peering)}`,
        commandsOnceFound(
          [targetVpcLookup(peering)],
          routesRemoval(peering, 'target'),
        ),
      ),
    ],
    [
      bashBlock(
        `**${matRoutes}**, ${matCredentials(peering)}. This removes MAT's routes to ${serverName}'s range, \`${target.cidr}\`:`,
        routesRemoval(peering, 'mat'),
      ),
    ],
    [
      bashBlock(
        `**${deletion}**, ${targetCredentials(peering)}. This deletes the peering, and withdraws any request MAT's account has not accepted. It prints \`True\` for each, and nothing once ${serverName}'s VPC has no peering with MAT's left:`,
        commandsOnceFound(
          [targetVpcLookup(peering)],
          peeringsDeletion(peering),
        ),
      ),
    ],
  ];
}

/** The step for a target whose subnets the peering commands don't route. */
function uncoveredPeeringNote(server: IWaveServer): ICommandBlock {
  assertSafeServer(server);
  const label = escapeMarkdown(targetDatabase(server).label);
  const matRange = matVpcCidr();
  const targetRange = server.targetVpcCidr
    ? `, \`${server.targetVpcCidr}\`,`
    : '';
  return {
    intro: `**Let MAT reach its database**, once its stacks are deployed. This page gives commands for this only for RDS. For ${label}, peer the server's VPC${targetRange} with MAT's VPC${matRange ? `, \`${matRange}\`,` : ''} and route each to the other's range: MAT's private subnets, and the subnets ${label} sits in.`,
  };
}

/** The step that removes a peering {@link uncoveredPeeringNote} left to the reader: it lists the peerings of the server's VPC, for the reader to pick MAT's. */
function uncoveredPeeringRemovalStep(server: IWaveServer): ICommandBlock[] {
  const targetSide = targetSideOf(server);
  const serverName = escapeMarkdown(server.serverName);
  const matRange = matVpcCidr();
  return [
    bashBlock(
      `**Remove the peering between ${serverName}'s VPC and MAT's** that you made. ${capitalized(targetCredentials(targetSide))}, this lists the peerings of ${serverName}'s VPC, each with its ID and the range of the VPC at its other end${matRange ? `: MAT's is \`${matRange}\`` : ''}:`,
      commandsOnceFound(
        [targetVpcLookup(targetSide)],
        vpcPeeringsList(targetSide),
      ),
    ),
    bashBlock(
      `Remove the routes through it from both VPCs' route tables. Then, with the same credentials, delete it, with \`${PEERING_ID_PLACEHOLDER}\` replaced by its ID. It prints \`True\`:`,
      [peeringDeletionById(targetSide)],
    ),
  ];
}

/** The step that removes a server's peering with MAT's VPC, for a server with one, after the note that starts it. */
export function peeringRemovalSteps(server: IWaveServer): ICommandBlock[][] {
  if (canGivePeeringCommands(server)) return matPeeringRemovalSteps(server);
  return peersWithMatByHand(server)
    ? [uncoveredPeeringRemovalStep(server)]
    : [];
}

function permissionList(permissions: string[]): string {
  return permissions.map((permission) => `\`${permission}\``).join(', ');
}

/** What Before you start adds to its credentials for the target account, for a wave whose VPCs peer with MAT's. */
export function peeringCredentialsNote(wave: IWave): string {
  const peerings = (wave.servers ?? [])
    .filter(canGivePeeringCommands)
    .map(peeringOf);
  if (peerings.length === 0) return '';
  const { mat } = peerings[0];
  const targetSide = ` To peer each server's VPC with MAT's, they need ${permissionList(TARGET_ACCOUNT_PERMISSIONS)}.`;
  if (peerings.every(({ target }) => target.accountId === mat.accountId)) {
    return `${targetSide} The target account is also MAT's, so the same credentials accept each peering and add and remove MAT's routes, which needs ${permissionList(MAT_ACCOUNT_PERMISSIONS)} too.`;
  }
  return `${targetSide}\n- **Credentials for MAT's account, \`${mat.accountId}\`,** for the commands below that say to use them, and on **Clean up**. They accept each server's peering with MAT's VPC, add MAT's routes to the server's VPC, and remove those routes on **Undo the connection** or **Clean up**, so they need ${permissionList(MAT_ACCOUNT_PERMISSIONS)}. If someone else runs MAT's account, ask them now.`;
}
