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
export const TARGET_VPC_ID_PLACEHOLDER = '<target VPC ID>';
export const PEERING_ID_PLACEHOLDER = '<peering connection ID>';
export const ROUTE_TABLE_ID_PLACEHOLDER = '<route table ID>';

/** As MAT's own IaC, `packages/infra/src/network.ts`, names them. */
const MAT_SUBNET_GROUP = 'private';
/** What CDK takes for a subnet group's name, which then goes into the subnets' Name tags. */
const SUBNET_GROUP_RE = /^[A-Za-z][A-Za-z0-9]*$/;

/** A server's VPC and MAT's, which its peering joins. */
export interface IPeering {
  readonly projectName: string;
  readonly target: IPeeringSide;
  readonly mat: IMatVpc;
  readonly matVpcId: string;
}

export type ITargetSide = Pick<IPeering, 'projectName' | 'target'>;

/** Which account a command runs in. */
export type PeeringAccount = 'mat' | 'target';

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
  if (!SUBNET_GROUP_RE.test(name)) {
    throw new Error(`MAT cannot look up the subnet group "${name}".`);
  }
  return name;
}

/** The Name tag the request gets in the target account, which tells it from the VPC's other peerings. */
export function peeringName({ projectName }: ITargetSide): string {
  return `mat-${project(projectName)}`;
}

/** Prints the ID of the server's VPC, from its network stack's output. */
export function targetVpcIdLookup({
  projectName,
  target,
}: ITargetSide): string {
  return `aws cloudformation describe-stacks --region ${region(target.region)} --stack-name ${networkStackName(project(projectName))} --query "Stacks[0].Outputs[?OutputKey=='VpcId'].OutputValue" --output text`;
}

/** Asks from the server's VPC to peer with MAT's, and prints the peering's ID. */
export function peeringRequest(peering: IPeering): string {
  const { target, mat, matVpcId } = peering;
  const crossRegion = target.region !== mat.region;
  return `aws ec2 create-vpc-peering-connection --region ${region(target.region)} --vpc-id ${TARGET_VPC_ID_PLACEHOLDER} --peer-vpc-id ${vpcId(matVpcId)} --peer-owner-id ${account(mat.accountId)}${crossRegion ? ` --peer-region ${region(mat.region)}` : ''} --tag-specifications "ResourceType=vpc-peering-connection,Tags=[{Key=Name,Value=${peeringName(peering)}}]" --query VpcPeeringConnection.VpcPeeringConnectionId --output text`;
}

export function peeringAcceptance({ mat }: IPeering): string {
  return `aws ec2 accept-vpc-peering-connection --region ${region(mat.region)} --vpc-peering-connection-id ${PEERING_ID_PLACEHOLDER} --query VpcPeeringConnection.Status.Code --output text`;
}

/** Prints the route tables of a VPC's subnet group, by the Name tag CDK gives each, from the group's name. */
export function subnetRouteTablesLookup(
  peering: IPeering,
  side: PeeringAccount,
): string {
  const { region: sideRegion } = peering[side];
  const [vpc, group] =
    side === 'mat'
      ? [vpcId(peering.matVpcId), MAT_SUBNET_GROUP]
      : [TARGET_VPC_ID_PLACEHOLDER, DATABASE_SUBNET_GROUP];
  return `aws ec2 describe-route-tables --region ${region(sideRegion)} --filters Name=vpc-id,Values=${vpc} "Name=tag:Name,Values=*/${subnetGroup(group)}Subnet*" --query "RouteTables[].RouteTableId" --output text`;
}

/** The other side's range, which a side's tables route to through the peering. */
function destinationOf(peering: IPeering, side: PeeringAccount): string {
  return range(side === 'mat' ? peering.target.cidr : peering.mat.cidr);
}

export function routeCreation(peering: IPeering, side: PeeringAccount): string {
  return `aws ec2 create-route --region ${region(peering[side].region)} --route-table-id ${ROUTE_TABLE_ID_PLACEHOLDER} --destination-cidr-block ${destinationOf(peering, side)} --vpc-peering-connection-id ${PEERING_ID_PLACEHOLDER} --query Return --output text`;
}

/** Prints the peering's status: `active` once both sides can use it. */
export function peeringStatusLookup({ target }: IPeering): string {
  return `aws ec2 describe-vpc-peering-connections --region ${region(target.region)} --vpc-peering-connection-ids ${PEERING_ID_PLACEHOLDER} --query "VpcPeeringConnections[0].Status.Code" --output text`;
}

/** In the target account, by MAT's VPC and its name, so it is never another peering of the same VPC; a request still waiting too. */
export function peeringLookup(peering: IPeering): string {
  const { target, matVpcId } = peering;
  return `aws ec2 describe-vpc-peering-connections --region ${region(target.region)} --filters Name=accepter-vpc-info.vpc-id,Values=${vpcId(matVpcId)} Name=tag:Name,Values=${peeringName(peering)} Name=status-code,Values=pending-acceptance,provisioning,active --query "VpcPeeringConnections[].VpcPeeringConnectionId" --output text`;
}

/** Prints a side's route tables with a route through the peering. */
export function peeredRouteTablesLookup(
  peering: IPeering,
  side: PeeringAccount,
): string {
  return `aws ec2 describe-route-tables --region ${region(peering[side].region)} --filters Name=route.vpc-peering-connection-id,Values=${PEERING_ID_PLACEHOLDER} --query "RouteTables[].RouteTableId" --output text`;
}

export function routeDeletion(peering: IPeering, side: PeeringAccount): string {
  return `aws ec2 delete-route --region ${region(peering[side].region)} --route-table-id ${ROUTE_TABLE_ID_PLACEHOLDER} --destination-cidr-block ${destinationOf(peering, side)}`;
}

/** Deletes the peering, or withdraws a request MAT's account has not accepted. */
export function peeringDeletion({ target }: ITargetSide): string {
  return `aws ec2 delete-vpc-peering-connection --region ${region(target.region)} --vpc-peering-connection-id ${PEERING_ID_PLACEHOLDER} --query Return --output text`;
}

/** The peerings of a VPC made by hand, each with the range at its other end, from either side. */
export function vpcPeeringsLookup({ target }: ITargetSide): string[] {
  const targetRegion = region(target.region);
  const live = 'Name=status-code,Values=pending-acceptance,provisioning,active';
  return [
    `aws ec2 describe-vpc-peering-connections --region ${targetRegion} --filters Name=requester-vpc-info.vpc-id,Values=${TARGET_VPC_ID_PLACEHOLDER} ${live} --query "VpcPeeringConnections[].[VpcPeeringConnectionId,AccepterVpcInfo.CidrBlock]" --output text`,
    `aws ec2 describe-vpc-peering-connections --region ${targetRegion} --filters Name=accepter-vpc-info.vpc-id,Values=${TARGET_VPC_ID_PLACEHOLDER} ${live} --query "VpcPeeringConnections[].[VpcPeeringConnectionId,RequesterVpcInfo.CidrBlock]" --output text`,
  ];
}
