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
  MAT_VPC_PLACEHOLDERS,
  matVpcSettings,
  type IMatVpc,
} from './target-vpc.js';
import {
  assertSafeServer,
  targetDatabase,
  type IWave,
  type IWaveServer,
} from './sqlserver-guidance-wave.js';
import type { ICommandBlock } from './sqlserver-guidance-sections.js';
import {
  peeredRouteTablesLookup,
  peeringAcceptance,
  peeringDeletion,
  peeringLookup,
  peeringName,
  peeringRequest,
  peeringStatusLookup,
  PEERING_ID_PLACEHOLDER,
  routeCreation,
  routeDeletion,
  ROUTE_TABLE_ID_PLACEHOLDER,
  subnetRouteTablesLookup,
  TARGET_VPC_ID_PLACEHOLDER,
  TARGET_VPC_RANGE_PLACEHOLDER,
  targetVpcIdLookup,
  vpcPeeringsLookup,
  VPC_ID_RE,
  type IPeering,
  type ITargetSide,
} from './sqlserver-peering-commands.js';

/** What the commands leave to the reader to fill in, from what an earlier step printed or MAT doesn't know. */
const PLACEHOLDERS = [
  TARGET_VPC_RANGE_PLACEHOLDER,
  TARGET_VPC_ID_PLACEHOLDER,
  PEERING_ID_PLACEHOLDER,
  ROUTE_TABLE_ID_PLACEHOLDER,
  ...Object.values(MAT_VPC_PLACEHOLDERS),
];

const TARGET_ACCOUNT_PERMISSIONS = [
  'cloudformation:DescribeStacks',
  'ec2:CreateVpcPeeringConnection',
  'ec2:CreateTags',
  'ec2:DescribeVpcPeeringConnections',
  'ec2:DeleteVpcPeeringConnection',
  'ec2:DescribeRouteTables',
  'ec2:CreateRoute',
  'ec2:DeleteRoute',
];

const MAT_ACCOUNT_PERMISSIONS = [
  'ec2:AcceptVpcPeeringConnection',
  'ec2:DescribeRouteTables',
  'ec2:CreateRoute',
  'ec2:DeleteRoute',
];

function matVpcOf(server: IWaveServer): IMatVpc {
  return server.matVpc ?? matVpcSettings();
}

/** MAT's VPC range, as the server's commands use it, once MAT knows it. */
function knownMatRangeOf(server: IWaveServer): string | undefined {
  const { cidr } = matVpcOf(server);
  return cidr === MAT_VPC_PLACEHOLDERS.cidr ? undefined : cidr;
}

/** MAT's VPC's ID, as the server's commands may use it, once MAT knows it. */
function knownMatVpcIdOf(server: IWaveServer): string | undefined {
  const mat = matVpcOf(server);
  return checkMatVpcId(mat) === undefined ? mat.vpcId : undefined;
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
  return server.connection === 'peering'
    ? checkMatVpcId(matVpcOf(server))
    : undefined;
}

/** MAT has what the commands need: a server on RDS, and its own VPC's ID. */
export function canGivePeeringCommands(server: IWaveServer): boolean {
  return (
    server.connection === 'peering' &&
    checkPeeringCommandsFor(server) === undefined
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

/** A step's commands, with the placeholders in them named on the fence: plain `aws` commands, which run in any shell. */
function commandBlock(
  intro: string,
  commands: readonly string[],
): ICommandBlock {
  const code = commands.join('\n');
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

const ALREADY_THERE_NOTE =
  "If a table already has the route, `create-route` says `RouteAlreadyExists`: that's fine.";

/** The steps that let MAT in AWS reach a server's database, or why it can't give them. */
export function peeringConnectSteps(server: IWaveServer): ICommandBlock[][] {
  if (canGivePeeringCommands(server)) return matPeeringSteps(server);
  if (server.connection === 'peering-by-hand') {
    return [[uncoveredPeeringNote(server)]];
  }
  const problem = checkPeeringCommandsFor(server);
  return problem ? [[{ intro: noPeeringCommandsNote(problem) }]] : [];
}

/** The steps that peer a server's VPC with MAT's, once its stacks are deployed: one plain command each, with what one prints filled in for the next. */
function matPeeringSteps(server: IWaveServer): ICommandBlock[][] {
  const peering = peeringOf(server);
  const serverName = escapeMarkdown(server.serverName);
  const { projectName, target, mat } = peering;
  const findVpc = "**Find its VPC's ID**";
  const request = "**Ask to peer its VPC with MAT's**";
  const findMatTables = "**Find MAT's private route tables**";
  const findDatabaseTables = "**Find its database's route tables**";
  const peeringId = `\`${PEERING_ID_PLACEHOLDER}\` by the peering's ID`;
  return [
    [
      commandBlock(
        `${findVpc}, once its stacks are deployed, ${targetCredentials(peering)}.${unknownMatAccountNote(peering)} This prints the ID of ${serverName}'s VPC, from its \`${networkStackName(projectName)}\` stack:`,
        [targetVpcIdLookup(peering)],
      ),
    ],
    [
      commandBlock(
        `${request}, ${targetCredentials(peering)}, and \`${TARGET_VPC_ID_PLACEHOLDER}\` replaced by the ID that ${findVpc} printed. The request goes to MAT's VPC, \`${peering.matVpcId}\`, in MAT's account, \`${mat.accountId}\`${target.region === mat.region ? '' : `, in MAT's Region, ${mat.region}`}, named \`${peeringName(peering)}\`. It prints the peering's ID:`,
        [peeringRequest(peering)],
      ),
    ],
    [
      commandBlock(
        `**Accept the peering in MAT's account**, ${matCredentials(peering)}, and \`${PEERING_ID_PLACEHOLDER}\` replaced by the ID that ${request} printed. It prints \`provisioning\` or \`active\`. From another Region, the request can take a minute to arrive: if it isn't found, wait and run it again:`,
        [peeringAcceptance(peering)],
      ),
    ],
    [
      commandBlock(
        `${findMatTables}, ${matCredentials(peering)}. MAT runs in its VPC's private subnets. This prints their route tables' IDs:`,
        [subnetRouteTablesLookup(peering, 'mat')],
      ),
    ],
    [
      commandBlock(
        `**Route MAT's private subnets to its VPC**, ${matCredentials(peering)}: run this once for each ID that ${findMatTables} printed, with \`${ROUTE_TABLE_ID_PLACEHOLDER}\` replaced by it and ${peeringId}. It adds a route to ${serverName}'s range, \`${target.cidr}\`, through the peering, and prints \`True\`. ${ALREADY_THERE_NOTE}`,
        [routeCreation(peering, 'mat')],
      ),
    ],
    [
      commandBlock(
        `${findDatabaseTables}, ${targetCredentials(peering)}, and \`${TARGET_VPC_ID_PLACEHOLDER}\` replaced by the ID that ${findVpc} printed. The database sits in its VPC's isolated subnets. This prints their route tables' IDs:`,
        [subnetRouteTablesLookup(peering, 'target')],
      ),
    ],
    [
      commandBlock(
        `**Route its database's subnets to MAT's VPC**, ${targetCredentials(peering)}: run this once for each ID that ${findDatabaseTables} printed, with \`${ROUTE_TABLE_ID_PLACEHOLDER}\` replaced by it and ${peeringId}. It adds a route to MAT's range, \`${mat.cidr}\`, through the peering, and prints \`True\`. The database's security group already admits that range: the \`${migrationStackName(projectName)}\` stack adds the rule. ${ALREADY_THERE_NOTE}`,
        [routeCreation(peering, 'target')],
      ),
    ],
    [
      commandBlock(
        `**Check the peering is active**, ${targetCredentials(peering)}, and \`${PEERING_ID_PLACEHOLDER}\` replaced by the peering's ID. This prints \`active\` once MAT can reach ${serverName}'s database. If it prints \`failed\`, \`rejected\` or \`expired\`, start again from ${request}:`,
        [peeringStatusLookup(peering)],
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
  const findPeering = `**Find the peering between ${serverName}'s VPC and MAT's**`;
  const findTargetTables = `**Find ${serverName}'s route tables through the peering**`;
  const findMatTables = "**Find MAT's route tables through the peering**";
  const deletion = `Delete the peering between ${serverName}'s VPC and MAT's`;
  const peeringId = `\`${PEERING_ID_PLACEHOLDER}\` replaced by the ID that ${findPeering} printed`;
  return [
    [
      commandBlock(
        `${findPeering}, ${targetCredentials(peering)}.${unknownMatAccountNote(peering)} It prints the peering's ID, and nothing once there is none left:`,
        [peeringLookup(peering)],
      ),
    ],
    [
      commandBlock(
        `${findTargetTables}, ${targetCredentials(peering)}, and ${peeringId}. It prints their IDs, and nothing if MAT's account never accepted the peering: then go on to **${deletion}**:`,
        [peeredRouteTablesLookup(peering, 'target')],
      ),
    ],
    [
      commandBlock(
        `**Remove ${serverName}'s routes to MAT's VPC**, ${targetCredentials(peering)}: run this once for each ID that ${findTargetTables} printed, with \`${ROUTE_TABLE_ID_PLACEHOLDER}\` replaced by it. It removes the route to MAT's range, \`${mat.cidr}\`:`,
        [routeDeletion(peering, 'target')],
      ),
    ],
    [
      commandBlock(
        `${findMatTables}, ${matCredentials(peering)}, and ${peeringId}. It prints their IDs:`,
        [peeredRouteTablesLookup(peering, 'mat')],
      ),
    ],
    [
      commandBlock(
        `**Remove MAT's routes to ${serverName}'s VPC**, ${matCredentials(peering)}: run this once for each ID that ${findMatTables} printed, with \`${ROUTE_TABLE_ID_PLACEHOLDER}\` replaced by it. It removes the route to ${serverName}'s range, \`${target.cidr}\`:`,
        [routeDeletion(peering, 'mat')],
      ),
    ],
    [
      commandBlock(
        `**${deletion}**, ${targetCredentials(peering)}, and ${peeringId}. This also withdraws a request MAT's account has not accepted. It prints \`True\`:`,
        [peeringDeletion(peering)],
      ),
    ],
  ];
}

/** The step for a target whose subnets the peering commands don't route. */
function uncoveredPeeringNote(server: IWaveServer): ICommandBlock {
  assertSafeServer(server);
  const label = escapeMarkdown(targetDatabase(server).label);
  const matRange = knownMatRangeOf(server);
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
  const matVpc = [knownMatVpcIdOf(server), knownMatRangeOf(server)]
    .filter(Boolean)
    .map((value) => `\`${value}\``)
    .join(' and ');
  return [
    commandBlock(
      `**Remove the peering between ${serverName}'s VPC and MAT's** that you made. ${capitalized(targetCredentials(targetSide))}, this prints the ID of ${serverName}'s VPC:`,
      [targetVpcIdLookup(targetSide)],
    ),
    commandBlock(
      `${capitalized(targetCredentials(targetSide))}, and \`${TARGET_VPC_ID_PLACEHOLDER}\` replaced by that ID, these list its peerings, each with its ID, then the ID and range of the VPC at its other end${matVpc ? `, which are ${matVpc} for MAT's` : ''}. A request MAT's account hasn't accepted shows \`None\` for the range:`,
      vpcPeeringsLookup(targetSide),
    ),
    commandBlock(
      `Remove the routes through it from both VPCs' route tables. Then delete it, ${targetCredentials(targetSide)}, and \`${PEERING_ID_PLACEHOLDER}\` replaced by its ID. It prints \`True\`:`,
      [peeringDeletion(targetSide)],
    ),
  ];
}

/** The step that removes a server's peering with MAT's VPC, for a server with one, after the note that starts it. */
export function peeringRemovalSteps(server: IWaveServer): ICommandBlock[][] {
  if (canGivePeeringCommands(server)) return matPeeringRemovalSteps(server);
  if (server.connection === 'peering-by-hand') {
    return [uncoveredPeeringRemovalStep(server)];
  }
  const problem = checkPeeringCommandsFor(server);
  return problem ? [[{ intro: noPeeringCommandsNote(problem) }]] : [];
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
  if (peerings.some((peering) => peering.mat.accountId !== mat.accountId)) {
    throw new Error(
      `The wave's peerings name more than one account for MAT: ${[...new Set(peerings.map((peering) => peering.mat.accountId))].join(', ')}. MAT runs in one account; check MAT_AWS_ACCOUNT_ID.`,
    );
  }
  const targetSide = ` To peer each server's VPC with MAT's, they need ${permissionList(TARGET_ACCOUNT_PERMISSIONS)}.`;
  if (peerings.every(({ target }) => target.accountId === mat.accountId)) {
    return `${targetSide} The target account is also MAT's, so the same credentials accept each peering and add and remove MAT's routes, which needs ${permissionList(MAT_ACCOUNT_PERMISSIONS)} too.`;
  }
  return `${targetSide}\n- **Credentials for MAT's account, \`${mat.accountId}\`,** for the commands below that say to use them, and on **Clean up**. They accept each server's peering with MAT's VPC, add MAT's routes to the server's VPC, and remove those routes on **Undo the connection** or **Clean up**, so they need ${permissionList(MAT_ACCOUNT_PERMISSIONS)}. If someone else runs MAT's account, ask them now.`;
}
