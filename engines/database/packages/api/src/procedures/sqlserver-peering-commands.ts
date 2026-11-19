/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  assertProjectName,
  networkStackName,
} from '../execution-runtime/project-scoped-names.js';
import {
  assertCommandAccountId,
  assertCommandRegion,
} from '../schema/execution-settings.js';
import { parseIpv4Cidr } from '../utils/ipv4-cidr.js';
import {
  DATABASE_SUBNET_GROUP,
  MAT_VPC_PLACEHOLDERS,
  type IMatVpc,
  type IPeeringSide,
} from './target-vpc.js';

export const VPC_ID_RE = /^vpc-(?:[0-9a-f]{8}|[0-9a-f]{17})$/;
export const TARGET_VPC_RANGE_PLACEHOLDER = '<target VPC range>';
export const PEERING_ID_PLACEHOLDER = '<peering connection ID>';

/** As MAT's own IaC, `packages/infra/src/network.ts`, names them. */
export const MAT_SUBNET_GROUP = 'private';
const SUBNET_GROUPS = [MAT_SUBNET_GROUP, DATABASE_SUBNET_GROUP];

/** A server's VPC and MAT's, which its peering joins. */
export interface IPeering {
  readonly projectName: string;
  readonly target: IPeeringSide;
  readonly mat: IMatVpc;
  readonly matVpcId: string;
}

export type ITargetSide = Pick<IPeering, 'projectName' | 'target'>;

declare const CHECKED: unique symbol;
/** A line of shell built from fixed text and values checked where they go in. */
export type ShellLine = string & { readonly [CHECKED]: true };

function shell(text: string): ShellLine {
  return text as ShellLine;
}

function account(id: string): string {
  if (id !== MAT_VPC_PLACEHOLDERS.accountId) assertCommandAccountId(id);
  return id;
}

function region(code: string): string {
  if (code !== MAT_VPC_PLACEHOLDERS.region) assertCommandRegion(code);
  return code;
}

function range(cidr: string): string {
  if (
    cidr !== TARGET_VPC_RANGE_PLACEHOLDER &&
    cidr !== MAT_VPC_PLACEHOLDERS.cidr &&
    (cidr !== cidr.trim() || !parseIpv4Cidr(cidr))
  ) {
    throw new Error(`MAT cannot use the range "${cidr}" in a command.`);
  }
  return cidr;
}

function vpcId(id: string): string {
  if (!VPC_ID_RE.test(id)) {
    throw new Error(`MAT cannot use the VPC ID "${id}" in a command.`);
  }
  return id;
}

function project(name: string): string {
  assertProjectName(name, "a peering's commands");
  return name;
}

function subnetGroup(name: string): string {
  if (!SUBNET_GROUPS.includes(name)) {
    throw new Error(`MAT cannot look up the subnet group "${name}".`);
  }
  return name;
}

const PEERING_STATUSES = [
  'initiating-request',
  'pending-acceptance',
  'provisioning',
  'active',
] as const;
export type PeeringStatus = (typeof PEERING_STATUSES)[number];

export const ACCEPTED: readonly PeeringStatus[] = ['provisioning', 'active'];
/** The peerings and requests that can still be deleted or withdrawn. */
export const REMOVABLE: readonly PeeringStatus[] = [
  'pending-acceptance',
  ...ACCEPTED,
];
export const LIVE: readonly PeeringStatus[] = PEERING_STATUSES;

export function peeringStatusFilter(
  statuses: readonly PeeringStatus[],
): string {
  const unknown = statuses.find(
    (status) => !(PEERING_STATUSES as readonly string[]).includes(status),
  );
  if (statuses.length === 0 || unknown !== undefined) {
    throw new Error(
      `MAT cannot filter peerings by the status "${unknown ?? ''}".`,
    );
  }
  return `Name=status-code,Values=${statuses.join(',')}`;
}

const SHELL_VARIABLES = ['vpc', 'peering', 'subnets'] as const;
type ShellVariable = (typeof SHELL_VARIABLES)[number];

function variable(name: ShellVariable): ShellVariable {
  if (!SHELL_VARIABLES.includes(name)) {
    throw new Error(`MAT has no shell variable "${name}" in its commands.`);
  }
  return name;
}

/** A VPC's ID, or `$vpc`, which a lookup set. */
export type IVpcReference =
  | { readonly id: string }
  | { readonly variable: 'vpc' };

function vpc(reference: IVpcReference): string {
  return 'id' in reference
    ? vpcId(reference.id)
    : `$${variable(reference.variable)}`;
}

/** What `echo "…"` prints as it is in bash and zsh: no quote, expansion, escape, history mark or control character, but the commands' own variables. */
const ECHO_UNSAFE_RE = /["`\\!\p{Cc}]|\$(?!(?:vpc|peering|subnets|table)\b)/u;

export function echoText(message: string): string {
  if (ECHO_UNSAFE_RE.test(message)) {
    throw new Error(
      `MAT cannot print this in a command: ${JSON.stringify(message)}`,
    );
  }
  return message;
}

/** The Name tag the request gets in the target account, which tells it from the VPC's other peerings. */
export function peeringName({ projectName }: ITargetSide): string {
  return `mat-${project(projectName)}`;
}

/** A lookup that a block's commands need a value from. */
export interface ILookup {
  /** Sets {@link variable}, where the lookup runs first. */
  readonly assignment?: ShellLine;
  readonly variable: ShellVariable;
  /** Says what it found nothing for, and where. */
  readonly notFound: string;
  /** It finds a list, which is empty when it finds nothing, rather than `None`. */
  readonly list?: boolean;
}

/** The commands, run only once every lookup has found something; the first that finds nothing says so, and the reader's shell stays open. */
export function commandsOnceFound(
  lookups: readonly ILookup[],
  commands: readonly ShellLine[],
): ShellLine[] {
  return [
    ...lookups.flatMap(({ assignment, notFound, list, ...lookup }, index) => {
      const name = variable(lookup.variable);
      const missing = list
        ? `[ -z "$${name}" ]`
        : `[ "\${${name}:-None}" = None ]`;
      return [
        `${index === 0 ? 'if' : 'elif'} ${assignment ? `${assignment}; ` : ''}${missing}; then`,
        `  echo "${echoText(notFound)}"`,
      ];
    }),
    'else',
    ...commands.map((line) => `  ${line}`),
    'fi',
  ].map(shell);
}

const FIRST_PEERING_ID_QUERY = `--query "VpcPeeringConnections[0].VpcPeeringConnectionId" --output text`;
const PEERING_IDS_QUERY = `--query "VpcPeeringConnections[].VpcPeeringConnectionId" --output text`;

export function targetVpcLookup({ projectName, target }: ITargetSide): ILookup {
  const stack = networkStackName(project(projectName));
  return {
    assignment: shell(
      `vpc=$(aws cloudformation describe-stacks --region ${region(target.region)} --stack-name ${stack} --query "Stacks[0].Outputs[?OutputKey=='VpcId'].OutputValue" --output text)`,
    ),
    variable: 'vpc',
    notFound: `No VpcId output on the stack ${stack} in account ${account(target.accountId)}, ${region(target.region)}: check that these are credentials for the target account, and that the stack is deployed with that output.`,
  };
}

/** In MAT's account, by the account and range it comes from, so it is never someone else's. */
function describePeeringsAsMat(
  { target, mat, matVpcId }: IPeering,
  statuses: readonly PeeringStatus[],
): string {
  return `aws ec2 describe-vpc-peering-connections --region ${region(mat.region)} --filters Name=accepter-vpc-info.vpc-id,Values=${vpcId(matVpcId)} Name=requester-vpc-info.owner-id,Values=${account(target.accountId)} Name=requester-vpc-info.cidr-block,Values=${range(target.cidr)} ${peeringStatusFilter(statuses)}`;
}

/** In the target account, by MAT's VPC and its name too, so it is never another peering of the same VPC. */
function describePeeringsAsTarget(
  peering: IPeering,
  statuses: readonly PeeringStatus[],
): string {
  const { target, mat, matVpcId } = peering;
  return `aws ec2 describe-vpc-peering-connections --region ${region(target.region)} --filters "Name=requester-vpc-info.vpc-id,Values=$vpc" Name=accepter-vpc-info.owner-id,Values=${account(mat.accountId)} Name=accepter-vpc-info.vpc-id,Values=${vpcId(matVpcId)} Name=tag:Name,Values=${peeringName(peering)} ${peeringStatusFilter(statuses)}`;
}

/** Which account a command runs in, and so how it finds the peering. */
type PeeringAccount = 'mat' | 'target';

function describePeeringsIn(
  peering: IPeering,
  side: PeeringAccount,
  statuses: readonly PeeringStatus[],
): string {
  return side === 'mat'
    ? describePeeringsAsMat(peering, statuses)
    : describePeeringsAsTarget(peering, statuses);
}

export function acceptedPeeringLookup(
  peering: IPeering,
  side: PeeringAccount,
): ILookup {
  const { projectName } = peering;
  const { region: sideRegion } = peering[side];
  return {
    assignment: shell(
      `peering=$(${describePeeringsIn(peering, side, ACCEPTED)} ${FIRST_PEERING_ID_QUERY})`,
    ),
    variable: 'peering',
    notFound: `No accepted peering between the ${project(projectName)} project's VPC and MAT's in ${region(sideRegion)} yet. Across Regions it can take a minute to show on this side: wait, then run this again.`,
  };
}

export function subnetsLookup({
  from,
  vpc: reference,
  subnetGroup: group,
}: {
  readonly from: IPeeringSide;
  readonly vpc: IVpcReference;
  readonly subnetGroup: string;
}): ILookup {
  return {
    assignment: shell(
      `subnets=$(aws ec2 describe-subnets --region ${region(from.region)} --filters "Name=vpc-id,Values=${vpc(reference)}" Name=tag:aws-cdk:subnet-name,Values=${subnetGroup(group)} --query "Subnets[].SubnetId" --output text | tr '\\t' ',')`,
    ),
    variable: 'subnets',
    list: true,
    notFound: `No subnets tagged aws-cdk:subnet-name=${subnetGroup(group)} in ${vpc(reference)}, ${region(from.region)}: check the name of the VPC's subnet group.`,
  };
}

/** Routes from one side's subnets to the other side's range, through the peering. */
interface IRoutes {
  readonly from: IPeeringSide;
  readonly to: IPeeringSide;
}

/** What to do about a live route to the range through something else, which the commands leave alone. */
const ROUTE_CONFLICT_ADVICE = {
  toTarget:
    'remove that route, or give the server another target VPC range in Data Migration Settings, then run this again',
  toMat:
    "remove that route, then run this again: the database's subnets reach MAT's range only through this peering",
};

/**
 * Skips a table that already routes there through the peering, so running it
 * again is safe, and replaces only a dead route there: a live one elsewhere
 * stays, and the reader is told what it goes through.
 */
export function routesThroughPeering({
  from,
  to,
  conflict,
}: IRoutes & {
  readonly conflict: keyof typeof ROUTE_CONFLICT_ADVICE;
}): ShellLine[] {
  const fromRegion = region(from.region);
  const destination = range(to.cidr);
  const advice = echoText(ROUTE_CONFLICT_ADVICE[conflict]);
  const routeArguments = `--region ${fromRegion} --route-table-id "$table" --destination-cidr-block ${destination} --vpc-peering-connection-id "$peering"`;
  return [
    `for table in $(aws ec2 describe-route-tables --region ${fromRegion} --filters "Name=association.subnet-id,Values=$subnets" --query "RouteTables[].RouteTableId" --output text); do`,
    `  route=$(aws ec2 describe-route-tables --region ${fromRegion} --route-table-ids "$table" --query "RouteTables[0].Routes[?DestinationCidrBlock=='${destination}'] | [0].[VpcPeeringConnectionId || GatewayId || NatGatewayId || TransitGatewayId || NetworkInterfaceId || 'something else', State]" --output text)`,
    '  case $route in',
    `    "$peering"[[:space:]]*) echo "$table already routes ${destination} through $peering" ;;`,
    `    None | "") aws ec2 create-route ${routeArguments} --query Return --output text ;;`,
    `    *blackhole) aws ec2 replace-route ${routeArguments} && echo "$table: replaced a dead route to ${destination}" ;;`,
    `    *) echo "$table already routes ${destination} through \${route%[[:space:]]*}, not this peering: ${advice}." ;;`,
    '  esac',
    'done',
  ].map(shell);
}

/** Every route a side's tables have through the peering, however many peerings there are. */
export function routesRemoval(
  peering: IPeering,
  side: PeeringAccount,
): ShellLine[] {
  const from = peering[side];
  const to = side === 'mat' ? peering.target : peering.mat;
  const fromRegion = region(from.region);
  return [
    `for peering in $(${describePeeringsIn(peering, side, ACCEPTED)} ${PEERING_IDS_QUERY}); do`,
    `  for table in $(aws ec2 describe-route-tables --region ${fromRegion} --filters "Name=route.vpc-peering-connection-id,Values=$peering" --query "RouteTables[].RouteTableId" --output text); do`,
    `    aws ec2 delete-route --region ${fromRegion} --route-table-id "$table" --destination-cidr-block ${range(to.cidr)}`,
    '  done',
    'done',
  ].map(shell);
}

export function routesCheck({
  from,
  to,
  vpc: reference,
}: IRoutes & { readonly vpc: IVpcReference }): ShellLine {
  const destination = range(to.cidr);
  return shell(
    `aws ec2 describe-route-tables --region ${region(from.region)} --filters "Name=vpc-id,Values=${vpc(reference)}" Name=route.destination-cidr-block,Values=${destination} --query "RouteTables[].Routes[?DestinationCidrBlock=='${destination}'][].[VpcPeeringConnectionId,State]" --output text`,
  );
}

export function peeringRequest(peering: IPeering): ShellLine {
  const { target, mat, matVpcId } = peering;
  const crossRegion = target.region !== mat.region;
  return shell(
    `aws ec2 create-vpc-peering-connection --region ${region(target.region)} --vpc-id "$vpc" --peer-vpc-id ${vpcId(matVpcId)} --peer-owner-id ${account(mat.accountId)}${crossRegion ? ` --peer-region ${region(mat.region)}` : ''} --tag-specifications 'ResourceType=vpc-peering-connection,Tags=[{Key=Name,Value=${peeringName(peering)}}]' --query "VpcPeeringConnection.[VpcPeeringConnectionId,Status.Code]" --output text`,
  );
}

/** Waits up to 2 minutes for the request to reach MAT's account, then accepts it. */
export function peeringAcceptance(peering: IPeering): ShellLine[] {
  const { target, mat, matVpcId } = peering;
  return [
    shell('for attempt in $(seq 12); do'),
    shell(
      `  peering=$(${describePeeringsAsMat(peering, ['pending-acceptance'])} ${FIRST_PEERING_ID_QUERY}) || break`,
    ),
    shell('  [ "${peering:-None}" = None ] || break'),
    shell('  sleep 10'),
    shell('done'),
    ...commandsOnceFound(
      [
        {
          variable: 'peering',
          notFound: `No request from account ${account(target.accountId)}, range ${range(target.cidr)}, is waiting for MAT's VPC ${vpcId(matVpcId)} in ${region(mat.region)}: check that these are credentials for MAT's account, and what the request printed.`,
        },
      ],
      [
        shell(
          `aws ec2 accept-vpc-peering-connection --region ${region(mat.region)} --vpc-peering-connection-id "$peering" --query "VpcPeeringConnection.Status.Code" --output text`,
        ),
      ],
    ),
  ];
}

/** The target account's live peerings with MAT's VPC, each with its status. */
export function livePeeringsList(peering: IPeering): ShellLine {
  return shell(
    `${describePeeringsAsTarget(peering, LIVE)} --query "VpcPeeringConnections[].[VpcPeeringConnectionId,Status.Code]" --output text`,
  );
}

/** Deletes each peering, and withdraws each request MAT's account has not accepted. */
export function peeringsDeletion(peering: IPeering): ShellLine[] {
  return [
    `for peering in $(${describePeeringsAsTarget(peering, REMOVABLE)} ${PEERING_IDS_QUERY}); do`,
    `  aws ec2 delete-vpc-peering-connection --region ${region(peering.target.region)} --vpc-peering-connection-id "$peering" --query Return --output text`,
    'done',
  ].map(shell);
}

/** Each peering of the server's VPC, made by hand, with the range at its other end. */
export function vpcPeeringsList({ target }: ITargetSide): ShellLine[] {
  const targetRegion = region(target.region);
  const live = peeringStatusFilter(REMOVABLE);
  return [
    `aws ec2 describe-vpc-peering-connections --region ${targetRegion} --filters "Name=requester-vpc-info.vpc-id,Values=$vpc" ${live} --query "VpcPeeringConnections[].[VpcPeeringConnectionId,AccepterVpcInfo.CidrBlock]" --output text`,
    `aws ec2 describe-vpc-peering-connections --region ${targetRegion} --filters "Name=accepter-vpc-info.vpc-id,Values=$vpc" ${live} --query "VpcPeeringConnections[].[VpcPeeringConnectionId,RequesterVpcInfo.CidrBlock]" --output text`,
  ].map(shell);
}

/** Deletes the peering whose ID the reader fills in. */
export function peeringDeletionById({ target }: ITargetSide): ShellLine {
  return shell(
    `aws ec2 delete-vpc-peering-connection --region ${region(target.region)} --vpc-peering-connection-id ${PEERING_ID_PLACEHOLDER} --query Return --output text`,
  );
}
