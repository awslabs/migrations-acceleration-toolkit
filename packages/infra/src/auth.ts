/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as cr from 'aws-cdk-lib/custom-resources';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as path from 'path';

import { CustomResource, Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';

import { CfnOutput } from 'aws-cdk-lib/core';
import { Construct } from 'constructs';
import { NagSuppressions } from 'cdk-nag';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface AuthenticationProps {
  cognitoUserPoolDomain?: string;
  cognitoUserPoolId?: string;
  removalPolicy?: RemovalPolicy;
  adminUserEmail: string;
  domainName?: string;
  /**
   * The ALB's auto-generated DNS name. Used as the public callback/logout URL
   * when no hosted zone (and thus no friendly domain) is configured.
   */
  albDomainName: string;
}

export interface MatAuthentication {
  userPool: cognito.IUserPool;
  userPoolDomain: cognito.IUserPoolDomain;
  userPoolClient: cognito.IUserPoolClient;
}

export function createAuthentication(
  scope: Construct,
  props: AuthenticationProps,
): MatAuthentication {
  let userPool: cognito.IUserPool;
  let userPoolDomain: cognito.IUserPoolDomain;

  if (props.cognitoUserPoolDomain && props.cognitoUserPoolId) {
    userPool = cognito.UserPool.fromUserPoolId(
      scope,
      'mat-user-pool',
      props.cognitoUserPoolId,
    );

    userPoolDomain = cognito.UserPoolDomain.fromDomainName(
      scope,
      'mat-user-pool-domain',
      props.cognitoUserPoolDomain,
    );
  } else {
    userPool = new cognito.UserPool(scope, 'mat-user-pool', {
      userPoolName: 'mat-user-pool',
      autoVerify: { email: true, phone: false },
      removalPolicy: props.removalPolicy ?? RemovalPolicy.DESTROY,
      selfSignUpEnabled: false,
      signInAliases: {
        username: true,
      },
      signInCaseSensitive: false,
      standardAttributes: {
        email: {
          required: true,
          mutable: true,
        },
      },
      passwordPolicy: {
        minLength: 8,
        requireLowercase: true,
        requireUppercase: true,
        requireDigits: true,
        requireSymbols: true,
      },
    });
    userPoolDomain = userPool.addDomain('mat-user-pool-domain', {
      cognitoDomain: {
        domainPrefix: `mat-auth-${Stack.of(scope).account}-${
          Stack.of(scope).region
        }`,
      },
      managedLoginVersion: cognito.ManagedLoginVersion.NEWER_MANAGED_LOGIN,
    });
  }

  if (!props.adminUserEmail) {
    throw new Error('adminUserEmail is required in cdk.context.json');
  }

  const adminGroup = new cognito.UserPoolGroup(scope, 'admin-group', {
    userPool,
    groupName: 'mat-admins',
  });

  const user = new cognito.CfnUserPoolUser(scope, 'admin-user', {
    userPoolId: userPool.userPoolId,
    username: props.adminUserEmail,
    userAttributes: [
      { name: 'email', value: props.adminUserEmail },
      { name: 'email_verified', value: 'true' },
    ],
  });

  new cognito.CfnUserPoolUserToGroupAttachment(scope, 'admin-user-group', {
    groupName: adminGroup.groupName,
    username: user.username!,
    userPoolId: userPool.userPoolId,
  });

  // Build callback and logout URLs
  const callbackUrls = [
    'http://localhost:3000/callback',
    'http://localhost:4200/callback',
  ];
  const logoutUrls = ['http://localhost:3000', 'http://localhost:4200'];

  // Add domain-based URLs if domain name is provided
  if (props.domainName) {
    callbackUrls.push(
      `https://${props.domainName}/oauth2/idpresponse`,
      `https://${props.domainName}`,
    );
    logoutUrls.push(`https://${props.domainName}`);
  }

  const userPoolClient = userPool.addClient('alb-client', {
    authFlows: {
      adminUserPassword: true,
      userSrp: true,
    },
    generateSecret: true,
    supportedIdentityProviders: [
      cognito.UserPoolClientIdentityProvider.COGNITO,
    ],
    preventUserExistenceErrors: true,
    oAuth: {
      flows: { authorizationCodeGrant: true },
      scopes: [cognito.OAuthScope.OPENID, cognito.OAuthScope.EMAIL],
      callbackUrls,
      logoutUrls,
    },
  });

  if (!props.cognitoUserPoolDomain && !props.cognitoUserPoolId) {
    new cognito.CfnManagedLoginBranding(scope, 'mat-cognito-branding', {
      userPoolId: userPool.userPoolId,
      clientId: userPoolClient.userPoolClientId,
      useCognitoProvidedValues: true,
    }).node.addDependency(userPool, userPoolClient, userPoolDomain);
  }

  // When MAT is deployed without a hosted zone, the only public URL is the
  // ALB's auto-generated DNS name, which isn't known until the ALB exists.
  // The ALB's HTTPS listener authenticates against this client, so embedding
  // the ALB DNS name in the client's callback/logout URLs at synth time would
  // create a circular dependency. A Lambda-backed custom resource patches the
  // URLs out-of-band once both resources exist.
  const setCallbackFn = new lambda.Function(scope, 'set-callback-lambda', {
    // AwsSolutions-L1 wants the newest runtime aws-cdk-lib knows for the
    // family, so this tracks that rather than pinning an older LTS. The handler
    // is CommonJS and uses only the runtime-bundled AWS SDK v3, so it carries
    // across Node majors unchanged.
    runtime: lambda.Runtime.NODEJS_26_X,
    handler: 'index.handler',
    code: lambda.Code.fromAsset(path.join(__dirname, 'set-callback-lambda')),
    timeout: Duration.minutes(5),
  });

  setCallbackFn.addToRolePolicy(
    new iam.PolicyStatement({
      actions: [
        'cognito-idp:DescribeUserPoolClient',
        'cognito-idp:UpdateUserPoolClient',
      ],
      resources: [userPool.userPoolArn],
    }),
  );

  const setCallbackProvider = new cr.Provider(scope, 'set-callback-provider', {
    onEventHandler: setCallbackFn,
  });

  new CustomResource(scope, 'set-callback-resource', {
    serviceToken: setCallbackProvider.serviceToken,
    properties: {
      hasHostedZone: props.domainName ? 'true' : 'false',
      hostedZoneDomain: props.domainName ?? '',
      albDomainName: props.albDomainName,
      userPoolId: userPool.userPoolId,
      userPoolClientId: userPoolClient.userPoolClientId,
      baseCallbackUrls: JSON.stringify(callbackUrls),
      baseLogoutUrls: JSON.stringify(logoutUrls),
    },
  });

  NagSuppressions.addResourceSuppressions(
    setCallbackFn,
    [
      {
        id: 'AwsSolutions-IAM4',
        reason:
          'The set-callback Lambda uses the AWS managed basic execution role for CloudWatch logging.',
      },
    ],
    true,
  );

  NagSuppressions.addResourceSuppressions(
    setCallbackProvider,
    [
      {
        id: 'AwsSolutions-IAM4',
        reason:
          'The custom resource provider uses the AWS managed basic execution role for CloudWatch logging.',
      },
      {
        id: 'AwsSolutions-IAM5',
        reason:
          'The custom resource provider framework requires wildcard permissions to invoke the onEvent handler.',
      },
      {
        id: 'AwsSolutions-L1',
        reason:
          'The custom resource provider framework Lambda runtime is managed by CDK.',
      },
    ],
    true,
  );

  // The access-control e2e suite creates its test users in this pool.
  new CfnOutput(scope, 'user-pool-id-output', { value: userPool.userPoolId });

  return { userPool, userPoolClient, userPoolDomain };
}
