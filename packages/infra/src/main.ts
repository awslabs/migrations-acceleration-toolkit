/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import * as cdk from 'aws-cdk-lib';

import { App } from ':mat/common-constructs';
import { ApplicationStack } from './stacks/application-stack.js';
import { AwsSolutionsChecks } from 'cdk-nag';

const app = new App();

// Use this to deploy your own sandbox environment (assumes your CLI credentials)
new ApplicationStack(app, 'mat', {
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION,
  },
  removalPolicy:
    app?.node.tryGetContext('removalPolicy') ?? cdk.RemovalPolicy.DESTROY,
  adminUserEmail: app?.node.tryGetContext('adminUserEmail') ?? '',
  cognitoUserPoolDomain: app?.node.tryGetContext('cognitoUserPoolDomain'),
  cognitoUserPoolId: app?.node.tryGetContext('cognitoUserPoolId'),
  hostedZoneId: app?.node.tryGetContext('hostedZoneId'),
  hostedZoneName: app?.node.tryGetContext('hostedZoneName'),
  domainName: app?.node.tryGetContext('domainName'),
  tlsCertificateArn: app?.node.tryGetContext('tlsCertificateArn'),
  instanceClass: app?.node.tryGetContext('instanceClass'),
  instanceSize: app?.node.tryGetContext('instanceSize'),
  ebsVolumeSize: app?.node.tryGetContext('ebsVolumeSize'),
  dataStorage: app?.node.tryGetContext('dataStorage'),
  chatAgent: app?.node.tryGetContext('chatAgent'),
  chatModel: app?.node.tryGetContext('chatModel'),
  alarmTopicArn: app?.node.tryGetContext('alarmTopicArn'),
});

cdk.Aspects.of(app).add(new AwsSolutionsChecks({ verbose: true }));

cdk.Tags.of(app).add('mat', '0.1');

app.synth();
