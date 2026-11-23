/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as elb from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as elbActions from 'aws-cdk-lib/aws-elasticloadbalancingv2-actions';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as r53 from 'aws-cdk-lib/aws-route53';
import * as r53Targets from 'aws-cdk-lib/aws-route53-targets';

import { AutoScalingGroup } from 'aws-cdk-lib/aws-autoscaling';
import { Construct } from 'constructs';
import { DataStorageMode } from './ec2-hosting.js';
import { Duration, Fn } from 'aws-cdk-lib';
import { FargateService } from 'aws-cdk-lib/aws-ecs';
import { MatAuthentication } from './auth.js';

export interface MatNetworkProps {
  hostedZoneId?: string;
  hostedZoneName?: string;
  domainName?: string;
  tlsCertificateArn?: string;
}

export interface MatNetwork {
  vpc: ec2.IVpc;
  loadBalancer: {
    securityGroup: ec2.ISecurityGroup;
    alb: elb.ApplicationLoadBalancer;
  };
  tlsCertificate: acm.ICertificate;
}

export function createNetwork(
  scope: Construct,
  props: MatNetworkProps,
): MatNetwork {
  const vpc = new ec2.Vpc(scope, 'vpc', {
    vpcName: 'mat-vpc',
    subnetConfiguration: [
      {
        name: 'private',
        subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS,
      },
      { name: 'public', subnetType: ec2.SubnetType.PUBLIC },
    ],
  });

  const albSecurityGroup = new ec2.SecurityGroup(scope, 'alb-security-group', {
    vpc,
    allowAllOutbound: true,
    description: 'Security group for ALB',
    securityGroupName: 'mat-alb-sg',
  });

  albSecurityGroup.addIngressRule(
    ec2.Peer.anyIpv4(),
    ec2.Port.tcp(80),
    'Allow HTTP traffic from anywhere',
  );

  albSecurityGroup.addIngressRule(
    ec2.Peer.anyIpv4(),
    ec2.Port.tcp(443),
    'Allow HTTPS traffic from anywhere',
  );

  const loadBalancer = new elb.ApplicationLoadBalancer(scope, 'mat-alb', {
    vpc,
    internetFacing: true,
    securityGroup: albSecurityGroup,
    vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
  });

  loadBalancer.addListener('http-redirect', {
    port: 80,
    defaultAction: elb.ListenerAction.redirect({
      protocol: 'HTTPS',
      port: '443',
    }),
  });

  let certificate: acm.ICertificate;
  const hostedZone: r53.IHostedZone | undefined =
    props.hostedZoneId && props.hostedZoneName
      ? r53.HostedZone.fromHostedZoneAttributes(scope, 'mat-hosted-zone', {
          hostedZoneId: props.hostedZoneId,
          zoneName: props.hostedZoneName,
        })
      : undefined;

  if (hostedZone) {
    const domainName = `${props.domainName || 'mat'}.${hostedZone.zoneName}`;
    certificate = new acm.Certificate(scope, 'certificate', {
      domainName,
      validation: acm.CertificateValidation.fromDns(hostedZone),
    });

    new r53.ARecord(scope, 'mat-alb-record', {
      zone: hostedZone,
      recordName: domainName,
      target: r53.RecordTarget.fromAlias(
        new r53Targets.LoadBalancerTarget(loadBalancer),
      ),
    });
  } else if (props.tlsCertificateArn) {
    certificate = acm.Certificate.fromCertificateArn(
      scope,
      'certificate',
      props.tlsCertificateArn,
    );
  } else {
    throw new Error('Hosted zone or TLS Certificate ARN must be provided');
  }

  return {
    vpc,
    loadBalancer: { securityGroup: albSecurityGroup, alb: loadBalancer },
    tlsCertificate: certificate,
  };
}

export interface TargetGroups {
  frontend: elb.ApplicationTargetGroup;
  backend: elb.ApplicationTargetGroup;
  agent: elb.ApplicationTargetGroup;
  engineApis: elb.ApplicationTargetGroup;
}

export function createTargetGroups(
  network: MatNetwork,
  target: AutoScalingGroup | FargateService,
  authentication: MatAuthentication,
  dataStorage: DataStorageMode,
): TargetGroups {
  // Create backend target group for port 2022 with WebSocket support
  const backendTargetGroup = new elb.ApplicationTargetGroup(
    target,
    'mat-backend-target-group',
    {
      vpc: network.vpc,
      port: 2022,
      protocol: elb.ApplicationProtocol.HTTP,
      protocolVersion: elb.ApplicationProtocolVersion.HTTP1,
      targets: [target],
      deregistrationDelay: Duration.seconds(300),
      stickinessCookieDuration: Duration.seconds(86400),
      targetGroupName: 'mat-backend-ws-tg',
      healthCheck: {
        path: '/api/healthcheck',
        interval: Duration.seconds(30),
        timeout: Duration.seconds(5),
        healthyThresholdCount: 2,
        unhealthyThresholdCount: 3,
      },
    },
  );

  // Configure idle timeout for WebSocket connections (default is 60s, increase to 1 hour)
  network.loadBalancer.alb.setAttribute('idle_timeout.timeout_seconds', '3600');

  // Configure WebSocket-specific target group attributes
  backendTargetGroup.setAttribute(
    'deregistration_delay.timeout_seconds',
    '300',
  );
  backendTargetGroup.setAttribute('stickiness.enabled', 'true');
  backendTargetGroup.setAttribute('stickiness.type', 'app_cookie');
  backendTargetGroup.setAttribute(
    'stickiness.app_cookie.cookie_name',
    'mat-session',
  );
  backendTargetGroup.setAttribute(
    'stickiness.app_cookie.duration_seconds',
    '86400',
  );

  // Create frontend target group for port 4200
  const frontendTargetGroup = new elb.ApplicationTargetGroup(
    target,
    'mat-frontend-target-group',
    {
      vpc: network.vpc,
      port: 4200,
      protocol: elb.ApplicationProtocol.HTTP,
      targets: [target],
      healthCheck: {
        // change this to backend api healthcheck temoporarily
        // the health check on frontend server failed every a few minutes
        // which caused the recycling of the EC2 all the time.
        port: '2022',
        path: '/api/healthcheck',
        interval: Duration.seconds(30),
        timeout: Duration.seconds(5),
        healthyThresholdCount: 2,
        unhealthyThresholdCount: 3,
      },
    },
  );

  // Create agent target group for port 8080
  const agentTargetGroup = new elb.ApplicationTargetGroup(
    target,
    'mat-agent-target-group',
    {
      vpc: network.vpc,
      port: 8080,
      protocol: elb.ApplicationProtocol.HTTP,
      targets: [target],
      healthCheck: {
        path: '/invocations/healthcheck',
        interval: Duration.seconds(30),
        timeout: Duration.seconds(5),
        healthyThresholdCount: 2,
        unhealthyThresholdCount: 3,
      },
    },
  );

  // Create target groups for port 8888 (API) and 8889 (MCP) for engine APIs and MCPs reverse proxy
  const engineApisTargetGroup = new elb.ApplicationTargetGroup(
    target,
    'mat-engine-apis-target-group',
    {
      vpc: network.vpc,
      port: 8888,
      protocol: elb.ApplicationProtocol.HTTP,
      targets: [target],
      healthCheck: {
        port: '8888',
        path: '/ping',
        interval: Duration.seconds(30),
        timeout: Duration.seconds(5),
        healthyThresholdCount: 2,
        unhealthyThresholdCount: 3,
      },
    },
  );

  const cognitoAction = {
    userPool: authentication.userPool,
    userPoolDomain: authentication.userPoolDomain,
    userPoolClient: authentication.userPoolClient,
    scope: 'openid email',
    sessionTimeout: Duration.days(7),
  };

  // Create HTTPS listener with default action (frontend)
  const httpsListener = network.loadBalancer.alb.addListener('https-listener', {
    port: 443,
    certificates: [network.tlsCertificate],
    defaultAction: new elbActions.AuthenticateCognitoAction({
      ...cognitoAction,
      next: elb.ListenerAction.forward([frontendTargetGroup]),
    }),
  });

  // ALB listener rules are evaluated in priority order (lower number = first).
  // WebSocket rules must come before their parent path rules because
  // WebSocket upgrade requests can't do Cognito auth.

  // Priority 10: Backend API routes (/api and /api/*)
  httpsListener.addAction('backend-api-action', {
    priority: 10,
    conditions: [elb.ListenerCondition.pathPatterns(['/api', '/api/*'])],
    action: new elbActions.AuthenticateCognitoAction({
      ...cognitoAction,
      next: elb.ListenerAction.forward([backendTargetGroup]),
    }),
  });

  // Priority 20: Backend WebSocket
  httpsListener.addAction('backend-ws-action', {
    priority: 20,
    conditions: [elb.ListenerCondition.pathPatterns(['/wss', '/wss/*'])],
    action: new elbActions.AuthenticateCognitoAction({
      ...cognitoAction,
      next: elb.ListenerAction.forward([backendTargetGroup]),
    }),
  });

  // Priority 30: Kiro-agent WebSocket — must be before /invocations/*
  httpsListener.addAction('agent-ws-action', {
    priority: 30,
    conditions: [
      elb.ListenerCondition.pathPatterns([
        '/invocations/wss',
        '/invocations/wss/*',
      ]),
    ],
    action: new elbActions.AuthenticateCognitoAction({
      ...cognitoAction,
      next: elb.ListenerAction.forward([agentTargetGroup]),
    }),
  });

  // Priority 40: Kiro-agent HTTP API routes (/invocations and /invocations/*)
  httpsListener.addAction('chat-action', {
    priority: 40,
    conditions: [
      elb.ListenerCondition.pathPatterns(['/invocations', '/invocations/*']),
    ],
    action: new elbActions.AuthenticateCognitoAction({
      ...cognitoAction,
      next: elb.ListenerAction.forward([agentTargetGroup]),
    }),
  });

  // Priority 50: Engine APIs routes (/registered-engines/*)
  httpsListener.addAction('engine-apis-action', {
    priority: 50,
    conditions: [elb.ListenerCondition.pathPatterns(['/registered-engines/*'])],
    action: new elbActions.AuthenticateCognitoAction({
      ...cognitoAction,
      next: elb.ListenerAction.forward([engineApisTargetGroup]),
    }),
  });

  if (target instanceof AutoScalingGroup) {
    if (dataStorage === 'efs') {
      // A draining instance deregisters itself from these target groups before
      // it stops serving (see mat-drain.sh), scoped to exactly these ARNs.
      //
      // Register is granted alongside Deregister because the lease handoff must
      // be able to *undo* a partial deregistration: if it deregisters from one
      // group and then fails on another, abandoning the attempt would otherwise
      // leave the instance out of that first group while still holding the
      // write lease — the one state the handoff exists to prevent. Describe
      // lets it confirm the result rather than assume it.
      target.role.addToPrincipalPolicy(
        new iam.PolicyStatement({
          effect: iam.Effect.ALLOW,
          actions: [
            'elasticloadbalancing:DeregisterTargets',
            'elasticloadbalancing:RegisterTargets',
          ],
          resources: [
            backendTargetGroup.targetGroupArn,
            frontendTargetGroup.targetGroupArn,
            agentTargetGroup.targetGroupArn,
            engineApisTargetGroup.targetGroupArn,
          ],
        }),
      );

      // Separate, and unscoped, because DescribeTargetHealth does not support
      // resource-level permissions: scoping it to the target-group ARNs means
      // IAM never matches it and the call fails with AccessDenied — which would
      // silently defeat the handoff's confirmation step, the one thing standing
      // between a failed deregistration and releasing the lease anyway.
      target.role.addToPrincipalPolicy(
        new iam.PolicyStatement({
          effect: iam.Effect.ALLOW,
          actions: ['elasticloadbalancing:DescribeTargetHealth'],
          resources: ['*'],
        }),
      );
    } else {
      // EBS mode: instances raise and remove the maintenance-page rule on the
      // HTTPS listener across the cutover window (see mat-maintenance-*.sh).
      target.role.addToPrincipalPolicy(
        new iam.PolicyStatement({
          effect: iam.Effect.ALLOW,
          actions: ['elasticloadbalancing:CreateRule'],
          resources: [httpsListener.listenerArn],
        }),
      );
      // Rule ARNs only exist once created, so scope DeleteRule to rules on
      // this listener: a rule ARN is the listener ARN with `listener/`
      // replaced by `listener-rule/` plus a rule-id suffix.
      const listenerRulesArn = Fn.join('', [
        Fn.select(0, Fn.split(':listener/', httpsListener.listenerArn)),
        ':listener-rule/',
        Fn.select(1, Fn.split(':listener/', httpsListener.listenerArn)),
        '/*',
      ]);
      target.role.addToPrincipalPolicy(
        new iam.PolicyStatement({
          effect: iam.Effect.ALLOW,
          actions: ['elasticloadbalancing:DeleteRule'],
          resources: [listenerRulesArn],
        }),
      );
    }
  }

  return {
    frontend: frontendTargetGroup,
    backend: backendTargetGroup,
    agent: agentTargetGroup,
    engineApis: engineApisTargetGroup,
  };
}
