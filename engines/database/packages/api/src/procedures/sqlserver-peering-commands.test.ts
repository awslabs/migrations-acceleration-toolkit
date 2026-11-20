/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';
import {
  peeredRouteTablesLookup,
  peeringAcceptance,
  peeringDeletion,
  peeringLookup,
  peeringRequest,
  peeringStatusLookup,
  routeCreation,
  routeDeletion,
  subnetRouteTablesLookup,
  targetVpcIdLookup,
  vpcPeeringsLookup,
  type IPeering,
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

/** Each step's command, what it must name of the peering, and the values that must not get into it. */
const COMMANDS: [string, (peering: IPeering) => string, string[], Poison[]][] =
  [
    [
      'targetVpcIdLookup',
      targetVpcIdLookup,
      ['--region us-east-1', '--stack-name sql01-network'],
      [project, targetRegion],
    ],
    [
      'peeringRequest',
      peeringRequest,
      [
        '--region us-east-1',
        '--peer-vpc-id vpc-0123456789abcdef0',
        '--peer-owner-id 444455556666',
        '--peer-region us-west-2',
        'Value=mat-sql01',
      ],
      [project, targetRegion, matVpc, matAccount, matRegion],
    ],
    [
      'peeringAcceptance',
      peeringAcceptance,
      ['--region us-west-2'],
      [matRegion],
    ],
    [
      "MAT's route tables",
      (p) => subnetRouteTablesLookup(p, 'mat'),
      [
        '--region us-west-2',
        'Values=vpc-0123456789abcdef0',
        '*/privateSubnet*',
      ],
      [matRegion, matVpc],
    ],
    [
      "the database's route tables",
      (p) => subnetRouteTablesLookup(p, 'target'),
      ['--region us-east-1', '*/IsolatedSubnet*'],
      [targetRegion],
    ],
    [
      "MAT's routes",
      (p) => routeCreation(p, 'mat'),
      ['--region us-west-2', '--destination-cidr-block 10.1.0.0/16'],
      [matRegion, targetRange],
    ],
    [
      "the database's routes",
      (p) => routeCreation(p, 'target'),
      ['--region us-east-1', '--destination-cidr-block 10.0.0.0/16'],
      [targetRegion, matRange],
    ],
    [
      'peeringStatusLookup',
      peeringStatusLookup,
      ['--region us-east-1'],
      [targetRegion],
    ],
    [
      'peeringLookup',
      peeringLookup,
      [
        '--region us-east-1',
        'Name=accepter-vpc-info.vpc-id,Values=vpc-0123456789abcdef0',
        'Name=tag:Name,Values=mat-sql01',
        'pending-acceptance',
      ],
      [targetRegion, matVpc, project],
    ],
    [
      "the database's routes through the peering",
      (p) => peeredRouteTablesLookup(p, 'target'),
      ['--region us-east-1'],
      [targetRegion],
    ],
    [
      "MAT's routes through the peering",
      (p) => peeredRouteTablesLookup(p, 'mat'),
      ['--region us-west-2'],
      [matRegion],
    ],
    [
      "the database's route removal",
      (p) => routeDeletion(p, 'target'),
      ['--region us-east-1', '--destination-cidr-block 10.0.0.0/16'],
      [targetRegion, matRange],
    ],
    [
      "MAT's route removal",
      (p) => routeDeletion(p, 'mat'),
      ['--region us-west-2', '--destination-cidr-block 10.1.0.0/16'],
      [matRegion, targetRange],
    ],
    [
      'peeringDeletion',
      peeringDeletion,
      ['--region us-east-1'],
      [targetRegion],
    ],
    [
      'vpcPeeringsLookup',
      (p) => vpcPeeringsLookup(p).join('\n'),
      ['--region us-east-1'],
      [targetRegion],
    ],
  ];

describe("a peering's commands", () => {
  it.each(COMMANDS)(
    '%s names the peering with what MAT knows of it',
    (_, build, named) => {
      const command = build(PEERING);
      for (const value of named) expect(command).toContain(value);
    },
  );

  it.each(COMMANDS)(
    '%s refuses a value that would break out of it',
    (_, build, __, poisons) => {
      for (const poison of poisons) {
        expect(() => build(poison(PEERING)), poison.name).toThrow();
      }
    },
  );

  it('refuses a subnet group whose name would break out of the lookup', async () => {
    vi.resetModules();
    vi.doMock('./target-vpc.js', async (importOriginal) => ({
      ...(await importOriginal<typeof import('./target-vpc.js')>()),
      DATABASE_SUBNET_GROUP: INJECTED,
    }));
    const commands = await import('./sqlserver-peering-commands.js');
    vi.doUnmock('./target-vpc.js');

    expect(() =>
      commands.subnetRouteTablesLookup(PEERING, 'mat'),
    ).not.toThrow();
    expect(() => commands.subnetRouteTablesLookup(PEERING, 'target')).toThrow(
      /subnet group/,
    );
  });

  it("names MAT's Region on the request only when it is another", () => {
    const sameRegion = {
      ...PEERING,
      mat: { ...PEERING.mat, region: 'us-east-1' },
    };

    expect(peeringRequest(sameRegion)).not.toContain('--peer-region');
  });
});
