/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import * as ec2 from 'aws-cdk-lib/aws-ec2';

import { CfnOutput, RemovalPolicy, Stack, StackProps } from 'aws-cdk-lib';
import {
  ChatAgentKind,
  DataStorageMode,
  createEc2Hosting,
} from '../ec2-hosting.js';
import { DockerImage, EngineDockerImage } from '../docker-image.js';
import { createNetwork, createTargetGroups } from '../network.js';

import { Construct } from 'constructs';
import { NagSuppressions } from 'cdk-nag';
import { createAuthentication } from '../auth.js';
import { fileURLToPath } from 'url';
import path from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const workspaceRoot = path.join(__dirname, '..', '..', '..', '..');

// Defaults mirror the fallbacks in deploy.sh's read_cdk_context.
const DEFAULT_INSTANCE_CLASS = ec2.InstanceClass.T4G;
const DEFAULT_INSTANCE_SIZE = ec2.InstanceSize.LARGE;
const DEFAULT_EBS_VOLUME_SIZE = 100;

// The instanceClass/instanceSize stored in cdk.context.json by deploy.sh are
// the raw AWS strings (e.g. "t4g", "large", "2xlarge"), which match the CDK
// enum values 1:1. Resolve by reverse-looking-up the enum so invalid values
// fail fast at synth instead of producing a bad InstanceType.
function resolveInstanceClass(value?: string): ec2.InstanceClass {
  if (!value) return DEFAULT_INSTANCE_CLASS;
  const match = Object.values(ec2.InstanceClass).find((v) => v === value);
  if (!match) {
    throw new Error(`Unsupported instanceClass in cdk.context.json: ${value}`);
  }
  return match;
}

function resolveInstanceSize(value?: string): ec2.InstanceSize {
  if (!value) return DEFAULT_INSTANCE_SIZE;
  const match = Object.values(ec2.InstanceSize).find((v) => v === value);
  if (!match) {
    throw new Error(`Unsupported instanceSize in cdk.context.json: ${value}`);
  }
  return match;
}

function resolveEbsVolumeSize(value?: string): number {
  if (!value) return DEFAULT_EBS_VOLUME_SIZE;
  const size = Number(value);
  if (!Number.isInteger(size) || size <= 0) {
    throw new Error(`Invalid ebsVolumeSize in cdk.context.json: ${value}`);
  }
  return size;
}

// EBS (single-writer volume, brief maintenance page during deploys) is the
// default; EFS (shared file system, zero-downtime deploys) is opt-in.
function resolveDataStorage(value?: string): DataStorageMode {
  if (!value) return 'ebs';
  if (value !== 'ebs' && value !== 'efs') {
    throw new Error(`Unsupported dataStorage in cdk.context.json: ${value}`);
  }
  return value;
}

// kiro (kiro-cli + Kiro API key) is the default; strands (Strands Agents on
// Bedrock with the instance role) is opt-in.
function resolveChatAgent(value?: string): ChatAgentKind {
  if (!value) return 'strands';
  if (value !== 'kiro' && value !== 'strands') {
    throw new Error(`Unsupported chatAgent in cdk.context.json: ${value}`);
  }
  return value;
}

export interface ApplicationStackProps extends StackProps {
  adminUserEmail: string;
  cognitoUserPoolDomain?: string;
  cognitoUserPoolId?: string;
  /** SNS topic the SQLite corruption alarms notify, when one is supplied. */
  alarmTopicArn?: string;
  removalPolicy?: RemovalPolicy;
  hostedZoneId?: string;
  hostedZoneName?: string;
  domainName?: string;
  tlsCertificateArn?: string;
  instanceClass?: string;
  instanceSize?: string;
  ebsVolumeSize?: string;
  dataStorage?: string;
  /** Chat agent runtime to deploy: `kiro` (default) or `strands`. */
  chatAgent?: string;
  /** Bedrock model / inference-profile id for the `strands` chat agent. */
  chatModel?: string;
}
export class ApplicationStack extends Stack {
  constructor(scope: Construct, id: string, props: ApplicationStackProps) {
    super(scope, id, props);
    const dockerImageDir = path.join(__dirname, '..', 'docker-image');

    // Versions are forwarded from CI via env (see scripts/compute-versions.sh).
    // For local synth without CI, fall back to "latest" so the deploy still works.
    const platformVersion = process.env.MAT_PLATFORM_VERSION ?? 'latest';
    const coreEngineVersion = process.env.MAT_ENGINE_CORE_VERSION ?? 'latest';
    const dbEngineVersion = process.env.MAT_ENGINE_DATABASE_VERSION ?? 'latest';
    const gitCommit = process.env.MAT_GIT_COMMIT_SHORT ?? '';
    const buildTimestamp = process.env.MAT_BUILD_TIMESTAMP ?? '';

    const matDockerImage = new DockerImage(this, 'mat-docker-image', {
      name: 'mat',
      directory: dockerImageDir,
      file: 'Dockerfile.platform',
      tag: platformVersion,
      buildArgs: {
        MAT_PLATFORM_VERSION: platformVersion,
        MAT_GIT_COMMIT_SHORT: gitCommit,
        MAT_BUILD_TIMESTAMP: buildTimestamp,
      },
      removalPolicy: props.removalPolicy ?? RemovalPolicy.DESTROY,
      extraHashPaths: [
        path.join(workspaceRoot, 'dist/packages/frontend/bundle'),
        path.join(workspaceRoot, 'dist/packages/backend/bundle'),
      ],
    });

    const kiroDockerImage = new DockerImage(this, 'kiro-docker-image', {
      name: 'kiro-agent',
      directory: dockerImageDir,
      file: 'Dockerfile.kiro-agent',
      tag: platformVersion,
      buildArgs: {
        MAT_PLATFORM_VERSION: platformVersion,
        MAT_GIT_COMMIT_SHORT: gitCommit,
      },
      removalPolicy: props.removalPolicy ?? RemovalPolicy.DESTROY,
      extraHashPaths: [
        path.join(workspaceRoot, 'dist/packages/kiro-agent/bundle'),
        path.join(workspaceRoot, 'packages/kiro-agent/chat-agent.json'),
      ],
    });

    // Strands Agents chat agent on Amazon Bedrock — the BYO-LLM alternative
    // to the kiro agent. Both images are built and published; `chatAgent`
    // selects which one the instance runs.
    const strandsDockerImage = new DockerImage(this, 'strands-docker-image', {
      name: 'strands-agent',
      directory: dockerImageDir,
      file: 'Dockerfile.strands-agent',
      tag: platformVersion,
      buildArgs: {
        MAT_PLATFORM_VERSION: platformVersion,
        MAT_GIT_COMMIT_SHORT: gitCommit,
      },
      removalPolicy: props.removalPolicy ?? RemovalPolicy.DESTROY,
      extraHashPaths: [
        path.join(workspaceRoot, 'dist/packages/strands-agent/bundle'),
      ],
    });

    const dbEngineDir = path.join(workspaceRoot, 'engines', 'database');
    const databaseEngineImage = new EngineDockerImage(
      this,
      'database-engine-image',
      {
        name: 'database-engine',
        directory: dbEngineDir,
        file: 'Dockerfile',
        tag: dbEngineVersion,
        buildArgs: {
          MAT_ENGINE_DATABASE_VERSION: dbEngineVersion,
          MAT_GIT_COMMIT_SHORT: gitCommit,
        },
        removalPolicy: props.removalPolicy ?? RemovalPolicy.DESTROY,
      },
    );

    // The core engine's Dockerfile lives at engines/core/engine/Dockerfile and
    // uses `COPY --from=workspace` for its bundles (wired via docker-wrapper.sh
    // which injects --build-context workspace=<root>). Since the bundles live
    // outside the build context, include them in extraHashPaths so CDK detects
    // bundle changes and rebuilds.
    const coreEngineDir = path.join(workspaceRoot, 'engines', 'core', 'engine');
    const coreEngineImage = new EngineDockerImage(this, 'core-engine-image', {
      name: 'core-engine',
      directory: coreEngineDir,
      file: 'Dockerfile',
      tag: coreEngineVersion,
      buildArgs: {
        MAT_ENGINE_CORE_VERSION: coreEngineVersion,
        MAT_GIT_COMMIT_SHORT: gitCommit,
      },
      removalPolicy: props.removalPolicy ?? RemovalPolicy.DESTROY,
      extraHashPaths: [
        path.join(workspaceRoot, 'dist/engines/core/api/bundle'),
        path.join(workspaceRoot, 'dist/engines/core/mcp-server/bundle'),
        path.join(workspaceRoot, 'dist/engines/core/pilet/bundle'),
        path.join(workspaceRoot, 'engines/core/api/src/workflows'),
      ],
    });

    const dataStorage = resolveDataStorage(props.dataStorage);

    const network = createNetwork(this, {
      hostedZoneId: props.hostedZoneId,
      hostedZoneName: props.hostedZoneName,
      tlsCertificateArn: props.tlsCertificateArn,
      domainName: props.domainName,
    });

    // Construct domain name from hosted zone
    const domainName = props.hostedZoneName
      ? `${props.domainName || 'mat'}.${props.hostedZoneName}`
      : undefined;

    const auth = createAuthentication(this, {
      removalPolicy: props.removalPolicy ?? RemovalPolicy.DESTROY,
      cognitoUserPoolDomain: props.cognitoUserPoolDomain,
      cognitoUserPoolId: props.cognitoUserPoolId,
      adminUserEmail: props.adminUserEmail,
      domainName,
      albDomainName: network.loadBalancer.alb.loadBalancerDnsName,
    });

    const hosting = createEc2Hosting(this, {
      vpc: network.vpc,
      albSecurityGroup: network.loadBalancer.securityGroup,
      removalPolicy: props?.removalPolicy ?? RemovalPolicy.DESTROY,
      instanceClass: resolveInstanceClass(props.instanceClass),
      instanceSize: resolveInstanceSize(props.instanceSize),
      ebsVolumeSize: resolveEbsVolumeSize(props.ebsVolumeSize),
      dataStorage,
      chatAgent: resolveChatAgent(props.chatAgent),
      chatModel: props.chatModel,
      serviceImages: {
        mat: {
          name: 'mat',
          dockerImage: matDockerImage,
        },
        'kiro-agent': {
          name: 'kiro-agent',
          dockerImage: kiroDockerImage,
        },
        'strands-agent': {
          name: 'strands-agent',
          dockerImage: strandsDockerImage,
        },
        'database-engine': {
          name: 'database-engine',
          dockerImage: databaseEngineImage,
        },
        'core-engine': {
          name: 'core-engine',
          dockerImage: coreEngineImage,
        },
      },
      awsRegion: this.region,
      // The backend lists this pool to offer users a role can be granted to
      // (decision O2); the matching IAM grant is below.
      cognitoUserPoolId: auth.userPool.userPoolId,
      alarmTopicArn: props.alarmTopicArn,
      // Must carry the scheme: the backend concatenates this into the engine
      // URLs it hands the browser, and a scheme-less value reads as a relative
      // URL there, so every engine pilet fetch resolves against the current
      // page and silently 404s into the SPA's index.html.
      publicBaseUrl: props.hostedZoneName
        ? `https://${props.domainName || 'mat'}.${props.hostedZoneName}`
        : `https://${network.loadBalancer.alb.loadBalancerDnsName}`,
    });

    // Reading the user directory is a new AWS call for the instance role, so it
    // needs granting explicitly — a missing permission would otherwise surface as
    // an AccessDenied that degrades role management to "users seen before" (O2).
    auth.userPool.grant(hosting.serviceRole, 'cognito-idp:ListUsers');

    createTargetGroups(network, hosting.service, auth, dataStorage);

    new CfnOutput(this, 'mat-url', {
      value: domainName
        ? `https://${domainName}`
        : network.loadBalancer.alb.loadBalancerDnsName,
    });

    NagSuppressions.addStackSuppressions(this, [
      {
        id: 'AwsSolutions-IAM4',
        reason:
          'AWS managed policies are acceptable for this workload. These policies are maintained by AWS and provide standard permissions for common use cases.',
      },
    ]);

    NagSuppressions.addResourceSuppressionsByPath(this, '/mat/vpc/Resource', [
      {
        id: 'AwsSolutions-VPC7',
        reason:
          'VPC Flow Logs are not enabled by default. Enabling flow logs is a customer decision based on their operational and compliance requirements.',
      },
    ]);

    NagSuppressions.addResourceSuppressionsByPath(
      this,
      '/mat/mat-alb/Resource',
      [
        {
          id: 'AwsSolutions-ELB2',
          reason:
            'ALB access logs are not enabled by default. Enabling access logs is a customer decision based on their operational and compliance requirements.',
        },
      ],
    );

    NagSuppressions.addResourceSuppressionsByPath(
      this,
      '/mat/alb-security-group/Resource',
      [
        {
          id: 'AwsSolutions-EC23',
          reason: 'The ALB security group allows inbound internet access.',
        },
      ],
    );

    NagSuppressions.addResourceSuppressionsByPath(this, '/mat/mat-asg/ASG', [
      {
        id: 'AwsSolutions-AS3',
        reason:
          'ASG scaling event notifications are not configured by default. This is subject to customer preferences and their operational requirements.',
      },
    ]);

    NagSuppressions.addResourceSuppressionsByPath(
      this,
      '/mat/mat-user-pool/Resource',
      [
        {
          id: 'AwsSolutions-COG3',
          reason:
            'Cognito AdvancedSecurityMode is not enforced by default. This is subject to customer preferences and their security requirements.',
        },
        {
          id: 'AwsSolutions-COG8',
          // COG8 is COG3's successor: AWS replaced AdvancedSecurityMode with
          // the Lite/Essentials/Plus feature plan, and cdk-nag added the new
          // rule alongside the old one. The decision above is unchanged — the
          // Plus tier is a paid upgrade, so it stays a customer choice.
          reason:
            'The Cognito user pool feature plan is not raised to Plus by default. Plus is a paid tier, so enabling it is subject to customer preferences and their security requirements.',
        },
      ],
    );

    NagSuppressions.addResourceSuppressionsByPath(
      this,
      '/mat/Custom::CDKECRDeploymentbd07c930edb94112a20f03f096f53666512MiB/ServiceRole/DefaultPolicy/Resource',
      [
        {
          id: 'AwsSolutions-IAM5',
          reason:
            'ECR deployment custom resource requires broad permissions to copy images between registries. This is a CDK-managed construct with limited scope.',
        },
      ],
    );

    NagSuppressions.addResourceSuppressionsByPath(
      this,
      '/mat/mat-asg/InstanceRole/DefaultPolicy/Resource',
      [
        {
          id: 'AwsSolutions-IAM5',
          reason:
            'ASG instance role needs wildcard permissions for CloudWatch log writes, resource group tagging, and RDS/EC2/autoscaling describe operations, which do not support resource-level scoping. The sts:AssumeRole grant for execution Data Migration is scoped by role-name prefix (arn:aws:iam::*:role/mat-migration-executor-*) and never to all roles; only the account segment is a wildcard, because the customer account to migrate into is entered per migration at runtime and is not known at deploy time.',
        },
      ],
    );
  }
}
