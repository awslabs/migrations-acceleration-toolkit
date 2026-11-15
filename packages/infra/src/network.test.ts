/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { App, Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import * as autoscaling from 'aws-cdk-lib/aws-autoscaling';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import { beforeAll, describe, expect, it } from 'vitest';

import { createAuthentication } from './auth.js';
import { createNetwork, createTargetGroups } from './network.js';

/**
 * The ALB is the authentication boundary the access-control design rests on:
 * MAT trusts the Cognito claims the
 * load balancer injects and does not re-verify the token. Everything the permission
 * model does is therefore built on the assumption that **no request reaches a
 * procedure without having been authenticated first**.
 *
 * That assumption is one listener rule away from being false. A rule added later for
 * a new path — forwarding straight to a target group, as is the obvious thing to
 * write — would silently expose that path unauthenticated, and no test in the backend
 * could notice. Hence this: assert it against the synthesized template rather than
 * trusting review.
 *
 * Only the network is synthesized, not the whole application stack: the stack builds
 * Docker image assets, and the listener rules are entirely `createTargetGroups`' work.
 */

let template: Template;

beforeAll(() => {
  const app = new App();
  const stack = new Stack(app, 'authn-boundary-test-stack', {
    env: { account: '123456789012', region: 'ap-southeast-2' },
  });

  const network = createNetwork(stack, {
    // A pre-existing certificate, so the test needs no hosted zone lookup.
    tlsCertificateArn: `arn:aws:acm:ap-southeast-2:123456789012:certificate/${'0'.repeat(8)}-0000-0000-0000-000000000000`,
  });

  const authentication = createAuthentication(stack, {
    adminUserEmail: 'admin@example.com',
  });

  const asg = new autoscaling.AutoScalingGroup(stack, 'asg', {
    vpc: network.vpc,
    instanceType: ec2.InstanceType.of(
      ec2.InstanceClass.T4G,
      ec2.InstanceSize.LARGE,
    ),
    machineImage: ec2.MachineImage.latestAmazonLinux2023({
      cpuType: ec2.AmazonLinuxCpuType.ARM_64,
    }),
  });

  createTargetGroups(network, asg, authentication, 'ebs');

  template = Template.fromStack(stack);
});

/** Every action in a listener rule or listener default action, flattened. */
function allActions(): Record<string, unknown>[] {
  const rules = Object.values(
    template.findResources('AWS::ElasticLoadBalancingV2::ListenerRule'),
  );
  const listeners = Object.values(
    template.findResources('AWS::ElasticLoadBalancingV2::Listener'),
  );

  return [
    ...rules.map((rule) => ({
      what: `rule priority ${(rule.Properties as { Priority?: number }).Priority}`,
      conditions: (rule.Properties as { Conditions?: unknown }).Conditions,
      actions: (rule.Properties as { Actions?: unknown[] }).Actions ?? [],
      port: undefined as number | undefined,
    })),
    ...listeners.map((listener) => ({
      what: `listener on port ${(listener.Properties as { Port?: number }).Port}`,
      conditions: undefined,
      actions:
        (listener.Properties as { DefaultActions?: unknown[] })
          .DefaultActions ?? [],
      port: (listener.Properties as { Port?: number }).Port,
    })),
  ] as unknown as Record<string, unknown>[];
}

const isHttpRedirect = (actions: { Type?: string }[]): boolean =>
  actions.length === 1 && actions[0]?.Type === 'redirect';

describe('the ALB authenticates every route it forwards (design §1.2)', () => {
  it('synthesizes the rules this test is about, so it cannot pass vacuously', () => {
    const rules = template.findResources(
      'AWS::ElasticLoadBalancingV2::ListenerRule',
    );
    // /api, /wss, /invocations/wss, /invocations, /registered-engines/*
    expect(Object.keys(rules)).toHaveLength(5);
  });

  it('puts authenticate-cognito in front of every forward', () => {
    const offenders: string[] = [];

    for (const entry of allActions() as unknown as {
      what: string;
      actions: { Type?: string; Order?: number }[];
      port?: number;
    }[]) {
      // Port 80 exists only to redirect to 443; there is nothing behind it to
      // authenticate, and requiring a login before a redirect would be absurd.
      if (isHttpRedirect(entry.actions)) continue;

      const types = entry.actions.map((action) => action.Type);
      if (!types.includes('authenticate-cognito')) {
        offenders.push(`${entry.what}: ${types.join(' → ') || '(no actions)'}`);
        continue;
      }
      // Order matters as much as presence: authentication has to run *before* the
      // forward, which on an ALB means the lower Order number.
      const authOrder = entry.actions.find(
        (a) => a.Type === 'authenticate-cognito',
      )?.Order;
      const forwardOrder = entry.actions.find(
        (a) => a.Type === 'forward',
      )?.Order;
      if (
        authOrder !== undefined &&
        forwardOrder !== undefined &&
        authOrder > forwardOrder
      ) {
        offenders.push(
          `${entry.what}: forwards (Order ${forwardOrder}) before authenticating (Order ${authOrder})`,
        );
      }
    }

    expect(
      offenders,
      'Every ALB route MAT serves must authenticate first — the permission model ' +
        'trusts the claims the ALB injects and does not re-verify the token.',
    ).toStrictEqual([]);
  });

  it('authenticates the paths the backend and engines are served on', () => {
    // Named explicitly, because these are the ones carrying tRPC calls, the
    // WebSocket subscriptions and the engine APIs. A regression that dropped
    // authentication from one of them is the whole reason this file exists.
    const authenticated = new Set<string>();
    for (const entry of Object.values(
      template.findResources('AWS::ElasticLoadBalancingV2::ListenerRule'),
    )) {
      const props = entry.Properties as {
        Actions?: { Type?: string }[];
        Conditions?: {
          Field?: string;
          PathPatternConfig?: { Values: string[] };
        }[];
      };
      if (!props.Actions?.some((a) => a.Type === 'authenticate-cognito'))
        continue;
      for (const condition of props.Conditions ?? []) {
        for (const value of condition.PathPatternConfig?.Values ?? []) {
          authenticated.add(value);
        }
      }
    }

    for (const path of [
      '/api',
      '/api/*',
      '/wss',
      '/wss/*',
      '/invocations',
      '/invocations/*',
      '/invocations/wss',
      '/invocations/wss/*',
      '/registered-engines/*',
    ]) {
      expect(authenticated, path).toContain(path);
    }
  });

  it('serves the frontend itself behind authentication', () => {
    // The default action, not a rule: anything that matched no rule still lands on
    // the shell, and an unauthenticated shell would have no identity to gate itself
    // with (R12) and no session for the calls it makes.
    template.hasResourceProperties('AWS::ElasticLoadBalancingV2::Listener', {
      Port: 443,
      DefaultActions: [
        Match.objectLike({ Type: 'authenticate-cognito' }),
        Match.objectLike({ Type: 'forward' }),
      ],
    });
  });
});
