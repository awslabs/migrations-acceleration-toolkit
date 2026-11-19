/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import {
  acceptedPeeringLookup,
  commandsOnceFound,
  echoText,
  livePeeringsList,
  MAT_SUBNET_GROUP,
  peeringAcceptance,
  peeringDeletionById,
  peeringRequest,
  peeringsDeletion,
  peeringStatusFilter,
  routesCheck,
  routesRemoval,
  routesThroughPeering,
  subnetsLookup,
  targetVpcLookup,
  vpcPeeringsList,
  type IPeering,
  type PeeringStatus,
} from './sqlserver-peering-commands.js';

const PEERING: IPeering = {
  projectName: 'sql01',
  target: {
    accountId: '111122223333',
    region: 'us-east-1',
    cidr: '10.1.0.0/16',
  },
  mat: {
    accountId: '444455556666',
    region: 'us-west-2',
    cidr: '10.0.0.0/16',
    vpcId: 'vpc-0123456789abcdef0',
  },
  matVpcId: 'vpc-0123456789abcdef0',
};

const INJECTED = '$(touch /tmp/pwned)';

type Poison = (peering: IPeering) => IPeering;
const project: Poison = (peering) => ({ ...peering, projectName: INJECTED });
const targetRegion: Poison = (peering) => ({
  ...peering,
  target: { ...peering.target, region: `us-east-1; ${INJECTED}` },
});
const targetAccount: Poison = (peering) => ({
  ...peering,
  target: { ...peering.target, accountId: INJECTED },
});
const targetRange: Poison = (peering) => ({
  ...peering,
  target: { ...peering.target, cidr: `10.1.0.0/16; ${INJECTED}` },
});
const matRegion: Poison = (peering) => ({
  ...peering,
  mat: { ...peering.mat, region: INJECTED },
});
const matAccount: Poison = (peering) => ({
  ...peering,
  mat: { ...peering.mat, accountId: INJECTED },
});
const matRange: Poison = (peering) => ({
  ...peering,
  mat: { ...peering.mat, cidr: '10.0.0.0/16\n' },
});
const matVpc: Poison = (peering) => ({
  ...peering,
  matVpcId: 'vpc-1234; rm -rf ~',
});

describe("a peering's commands", () => {
  it.each([
    ['targetVpcLookup', project, targetVpcLookup],
    ['targetVpcLookup', targetRegion, targetVpcLookup],
    ['targetVpcLookup', targetAccount, targetVpcLookup],
    ['acceptedPeeringLookup', matVpc, (p) => acceptedPeeringLookup(p, 'mat')],
    [
      'acceptedPeeringLookup',
      targetRange,
      (p) => acceptedPeeringLookup(p, 'mat'),
    ],
    [
      'acceptedPeeringLookup',
      matAccount,
      (p) => acceptedPeeringLookup(p, 'target'),
    ],
    [
      'acceptedPeeringLookup',
      project,
      (p) => acceptedPeeringLookup(p, 'target'),
    ],
    [
      'subnetsLookup',
      matRegion,
      (p) =>
        subnetsLookup({
          from: p.mat,
          vpc: { id: p.matVpcId },
          subnetGroup: MAT_SUBNET_GROUP,
        }),
    ],
    [
      'subnetsLookup',
      matVpc,
      (p) =>
        subnetsLookup({
          from: p.mat,
          vpc: { id: p.matVpcId },
          subnetGroup: MAT_SUBNET_GROUP,
        }),
    ],
    [
      'routesThroughPeering',
      targetRange,
      (p) =>
        routesThroughPeering({
          from: p.mat,
          to: p.target,
          conflict: 'toTarget',
        }),
    ],
    [
      'routesThroughPeering',
      matRegion,
      (p) =>
        routesThroughPeering({
          from: p.mat,
          to: p.target,
          conflict: 'toTarget',
        }),
    ],
    ['routesRemoval', matRange, (p) => routesRemoval(p, 'target')],
    ['routesRemoval', targetRegion, (p) => routesRemoval(p, 'target')],
    [
      'routesCheck',
      matVpc,
      (p) =>
        routesCheck({ from: p.mat, to: p.target, vpc: { id: p.matVpcId } }),
    ],
    [
      'routesCheck',
      targetRange,
      (p) =>
        routesCheck({ from: p.mat, to: p.target, vpc: { id: p.matVpcId } }),
    ],
    ['peeringRequest', matVpc, peeringRequest],
    ['peeringRequest', matAccount, peeringRequest],
    ['peeringRequest', project, peeringRequest],
    ['peeringAcceptance', matRegion, peeringAcceptance],
    ['livePeeringsList', targetRegion, livePeeringsList],
    ['peeringsDeletion', targetRegion, peeringsDeletion],
    ['vpcPeeringsList', targetRegion, vpcPeeringsList],
    ['peeringDeletionById', targetRegion, peeringDeletionById],
  ] as [string, Poison, (peering: IPeering) => unknown][])(
    '%s refuses a value that would break out of its command',
    (_, poison, build) => {
      expect(() => build(PEERING)).not.toThrow();
      expect(() => build(poison(PEERING))).toThrow();
    },
  );

  it('looks up only the subnet groups the VPCs have', () => {
    const lookup = (subnetGroup: string) =>
      subnetsLookup({
        from: PEERING.mat,
        vpc: { variable: 'vpc' },
        subnetGroup,
      });

    expect(() => lookup(MAT_SUBNET_GROUP)).not.toThrow();
    expect(() => lookup(INJECTED)).toThrow(/MAT cannot/);
  });

  it('filters peerings only by the statuses EC2 gives them', () => {
    expect(peeringStatusFilter(['active'])).toBe(
      'Name=status-code,Values=active',
    );
    expect(() =>
      peeringStatusFilter([`active ${INJECTED}` as PeeringStatus]),
    ).toThrow(/MAT cannot/);
  });

  it.each([
    INJECTED,
    '`id`',
    'say "hi"',
    'a\\b',
    'wow!',
    'two\nlines',
    '${HOME}',
  ])('prints only text that stays text in double quotes, not %j', (message) => {
    expect(echoText('No subnets in $vpc, us-east-1')).toBeTruthy();
    expect(() => echoText(message)).toThrow(/MAT cannot/);
  });

  it('says what a lookup did not find only in text that stays text', () => {
    const lookup = targetVpcLookup(PEERING);

    expect(() => commandsOnceFound([lookup], [])).not.toThrow();
    expect(() =>
      commandsOnceFound([{ ...lookup, notFound: `No VPC: ${INJECTED}` }], []),
    ).toThrow(/MAT cannot/);
    expect(() =>
      commandsOnceFound(
        [{ ...lookup, variable: `vpc; ${INJECTED}` as 'vpc' }],
        [],
      ),
    ).toThrow(/MAT/);
  });
});
