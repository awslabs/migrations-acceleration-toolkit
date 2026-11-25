/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { TRPCError } from '@trpc/server';
import { resolveMatAwsAccountId } from '../execution-runtime/mat-account.js';
import { AWS_REGION_RE } from '../schema/execution-settings.js';
import { errorMessage } from '../utils/errors.js';
import {
  isPeering,
  type TargetConnection,
} from './execution-settings-rules.js';
import {
  ipv4RangesOverlap,
  parseIpv4Cidr,
  type IIpv4Range,
} from '../utils/ipv4-cidr.js';

const SUGGESTED_SECOND_OCTETS = 255;

export interface IDatabaseVpcCidr {
  readonly dbIdentifier: string;
  readonly targetAwsAccountId?: string;
  readonly targetVpcCidr?: string;
  /** The range its laptop VPN gives this computer, once MAT has chosen one. */
  readonly clientVpnCidr?: string;
  /** Set for a database of another migration. */
  readonly migrationId?: string;
}

const CLIENT_VPN_PREFIX_LENGTH = 22;
// Left alone by Docker's default networks, by Tailscale and the other VPNs in
// 100.64.0.0/10, and by the ranges MAT suggests for target VPCs. The second is
// for a target VPC inside the first.
const CLIENT_VPN_POOL_CIDRS = ['172.16.0.0/16', '10.255.0.0/16'];
const CLIENT_VPN_POOLS = CLIENT_VPN_POOL_CIDRS.map(
  (cidr) => parseIpv4Cidr(cidr)!,
);

/** Set where MAT runs in its own VPC, which the target VPCs are peered with. */
export function matVpcCidr(): string | undefined {
  const cidr = process.env.MAT_VPC_CIDR?.trim();
  if (!cidr) return undefined;
  if (!parseIpv4Cidr(cidr)) {
    throw new Error(
      `MAT_VPC_CIDR is not an IPv4 range written as its first address, such as 10.0.0.0/16: ${cidr}`,
    );
  }
  return cidr;
}

/** The range MAT's rule on the database's security group admits, which a peering needs. */
export function admittedMatVpcCidr(
  connection: TargetConnection,
): string | undefined {
  const cidr = matVpcCidr();
  if (cidr === undefined && isPeering(connection)) {
    throw new Error(
      "MAT_VPC_CIDR isn't set, so the IaC can't admit MAT's VPC to the database MAT restores to over a peering. Redeploy MAT, then generate the IaC again.",
    );
  }
  return cidr;
}

/** The subnet group of the generated network stack that the database sits in. */
export const DATABASE_SUBNET_GROUP = 'Isolated';

/** What CDK takes for a subnet group's name, which then goes into the subnets' Name tags. */
const SUBNET_GROUP_RE = /^[A-Za-z][A-Za-z0-9]{0,63}$/;

/** A subnet group's name, refused unless it is safe in generated code and in a command's tag filter. */
export function subnetGroupName(name: string): string {
  if (!SUBNET_GROUP_RE.test(name)) {
    throw new Error(
      `MAT cannot use the subnet group name "${name}": it must start with a letter and hold only letters and digits.`,
    );
  }
  return name;
}

/** One VPC of a peering, as the commands that make it name it. */
export interface IPeeringSide {
  readonly accountId: string;
  readonly region: string;
  readonly cidr: string;
}

export const MAT_VPC_PLACEHOLDERS: IPeeringSide = {
  accountId: '<MAT account>',
  region: '<MAT Region>',
  cidr: '<MAT VPC range>',
};

export interface IMatVpc extends IPeeringSide {
  /** As MAT's deployment gives it, which the commands check before they use it. */
  readonly vpcId?: string;
  /** Why MAT shows its account as a placeholder. */
  readonly accountLookupError?: string;
}

/** MAT's VPC as its deployment's settings give it, before MAT looks up its account. */
export function matVpcSettings(): IMatVpc {
  const region = process.env.AWS_REGION;
  const vpcId = process.env.MAT_VPC_ID?.trim();
  return {
    accountId: MAT_VPC_PLACEHOLDERS.accountId,
    region:
      region && AWS_REGION_RE.test(region)
        ? region
        : MAT_VPC_PLACEHOLDERS.region,
    cidr: matVpcCidr() ?? MAT_VPC_PLACEHOLDERS.cidr,
    ...(vpcId ? { vpcId } : {}),
  };
}

export async function loadMatVpc(): Promise<IMatVpc> {
  return { ...matVpcSettings(), ...(await matAccount()) };
}

async function matAccount(): Promise<
  Pick<IMatVpc, 'accountId' | 'accountLookupError'>
> {
  try {
    return { accountId: await resolveMatAwsAccountId() };
  } catch (error) {
    return {
      accountId: MAT_VPC_PLACEHOLDERS.accountId,
      accountLookupError: errorMessage(error),
    };
  }
}

/** The first 10.N.0.0/16 that overlaps none of the ranges already taken. */
export function suggestTargetVpcCidr(taken: string[]): string | undefined {
  const takenRanges = [
    ...taken.flatMap((cidr) => parseIpv4Cidr(cidr) ?? []),
    ...CLIENT_VPN_POOLS,
  ];
  for (let octet = 1; octet <= SUGGESTED_SECOND_OCTETS; octet++) {
    const cidr = `10.${octet}.0.0/16`;
    const range = parseIpv4Cidr(cidr)!;
    if (!takenRanges.some((taken) => ipv4RangesOverlap(range, taken))) {
      return cidr;
    }
  }
  return undefined;
}

/**
 * The first /22 of the VPN client pools that overlaps none of `taken`, the
 * VPC and VPN client ranges MAT knows of, so that a laptop can stay connected
 * to several servers' VPNs. The laptop's own networks are its user's to avoid,
 * with `-c clientVpnCidr`.
 */
export function freeClientVpnCidr(taken: string[]): string {
  const takenRanges = taken.flatMap((cidr) => parseIpv4Cidr(cidr) ?? []);
  const size = 2 ** (32 - CLIENT_VPN_PREFIX_LENGTH);
  for (const pool of CLIENT_VPN_POOLS) {
    for (let first = pool.first; first + size - 1 <= pool.last; first += size) {
      const range = {
        first,
        last: first + size - 1,
        prefixLength: CLIENT_VPN_PREFIX_LENGTH,
      };
      if (!takenRanges.some((other) => ipv4RangesOverlap(range, other))) {
        return formatIpv4Cidr(range);
      }
    }
  }
  throw new TRPCError({
    code: 'PRECONDITION_FAILED',
    message: `Every laptop VPN range MAT gives out, a /${CLIENT_VPN_PREFIX_LENGTH} of ${CLIENT_VPN_POOL_CIDRS.join(' or ')}, overlaps a target VPC or another server's VPN on this computer. In Data Migration Settings, give the target VPCs in those ranges others.`,
  });
}

function formatIpv4Cidr({ first, prefixLength }: IIpv4Range): string {
  const octets = [24, 16, 8, 0].map((shift) => (first >>> shift) & 255);
  return `${octets.join('.')}/${prefixLength}`;
}

/**
 * Each of `databases` whose range overlaps MAT's VPC, another of them, or one
 * of `others`: VPC peering refuses overlapping ranges.
 */
export function targetVpcCidrConflicts(
  databases: IDatabaseVpcCidr[],
  others: IDatabaseVpcCidr[],
  matCidr: string | undefined,
): string[] {
  const mat = matCidr ? parseIpv4Cidr(matCidr) : undefined;
  const conflicts: string[] = [];
  databases.forEach((database, index) => {
    const range = rangeOf(database);
    if (!range) return;
    if (mat && ipv4RangesOverlap(range, mat)) {
      conflicts.push(
        `${database.dbIdentifier}'s target VPC range ${database.targetVpcCidr} overlaps MAT's VPC (${matCidr})`,
      );
    }
    for (const other of [...databases.slice(index + 1), ...others]) {
      const otherRange = rangeOf(other);
      if (otherRange && ipv4RangesOverlap(range, otherRange)) {
        conflicts.push(
          `${database.dbIdentifier}'s target VPC range ${database.targetVpcCidr} overlaps ${other.dbIdentifier}'s (${other.targetVpcCidr})${inMigration(other)}`,
        );
      }
    }
  });
  return conflicts;
}

function rangeOf({ targetVpcCidr }: IDatabaseVpcCidr): IIpv4Range | undefined {
  return targetVpcCidr ? parseIpv4Cidr(targetVpcCidr) : undefined;
}

function inMigration({ migrationId }: IDatabaseVpcCidr): string {
  return migrationId ? ` in migration ${migrationId}` : '';
}
