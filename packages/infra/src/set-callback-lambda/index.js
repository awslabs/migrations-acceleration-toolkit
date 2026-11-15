/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/*
 * Custom-resource handler that patches the Cognito user pool client's
 * callback/logout URLs with the deployment's public base URL.
 *
 * This is needed because, when MAT is deployed WITHOUT a Route53 hosted zone,
 * the only public URL is the Application Load Balancer's auto-generated DNS
 * name, which is not known until the ALB is created. The ALB's HTTPS listener
 * uses the user pool client for Cognito authentication, so wiring the ALB DNS
 * name straight into the client at synth time would create a circular
 * dependency (ALB listener -> client -> ALB). This Lambda breaks that cycle by
 * setting the URLs out-of-band once both resources exist.
 */
const {
  CognitoIdentityProviderClient,
  DescribeUserPoolClientCommand,
  UpdateUserPoolClientCommand,
} = require('@aws-sdk/client-cognito-identity-provider');

const parseList = (value) => {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const unique = (values) => [...new Set(values.filter(Boolean))];

exports.handler = async (event) => {
  console.log('Event:', JSON.stringify(event, null, 2));

  // Only patch the client on Create/Update; nothing to undo on Delete.
  if (event.RequestType !== 'Create' && event.RequestType !== 'Update') {
    return {
      PhysicalResourceId: event.PhysicalResourceId || 'SetCallbackResource',
      Data: {},
    };
  }

  const {
    hasHostedZone,
    hostedZoneDomain,
    albDomainName,
    userPoolId,
    userPoolClientId,
    baseCallbackUrls,
    baseLogoutUrls,
  } = event.ResourceProperties;

  if (!userPoolId || !userPoolClientId) {
    throw new Error(
      'Missing required parameters: userPoolId and userPoolClientId are required',
    );
  }

  const useHostedZone = hasHostedZone === 'true' && hostedZoneDomain;

  // Without a hosted zone the public URL is the ALB DNS name, so it must be
  // present. Guard explicitly: calling .toLowerCase() on an undefined
  // albDomainName would throw and leave the custom resource without a
  // response, hanging the CloudFormation stack.
  if (!useHostedZone && !albDomainName) {
    throw new Error(
      'albDomainName is required when no hosted zone domain is provided',
    );
  }

  // When a hosted zone is configured the public URL is the friendly domain;
  // otherwise fall back to the ALB's auto-generated DNS name.
  const baseUrl = useHostedZone
    ? `https://${hostedZoneDomain}`
    : `https://${albDomainName.toLowerCase()}`;

  const callbackUrls = unique([
    ...parseList(baseCallbackUrls),
    `${baseUrl}/oauth2/idpresponse`,
  ]);
  const logoutUrls = unique([...parseList(baseLogoutUrls), baseUrl]);

  console.log('Setting callback URLs to:', JSON.stringify(callbackUrls));
  console.log('Setting logout URLs to:', JSON.stringify(logoutUrls));

  const client = new CognitoIdentityProviderClient({
    region: process.env.AWS_REGION,
  });

  // Read the current client config so we preserve every setting we are not
  // explicitly changing (UpdateUserPoolClient replaces the whole client).
  const { UserPoolClient: current } = await client.send(
    new DescribeUserPoolClientCommand({
      UserPoolId: userPoolId,
      ClientId: userPoolClientId,
    }),
  );

  await client.send(
    new UpdateUserPoolClientCommand({
      UserPoolId: userPoolId,
      ClientId: userPoolClientId,
      ClientName: current.ClientName,
      RefreshTokenValidity: current.RefreshTokenValidity,
      AccessTokenValidity: current.AccessTokenValidity,
      IdTokenValidity: current.IdTokenValidity,
      TokenValidityUnits: current.TokenValidityUnits,
      ReadAttributes: current.ReadAttributes,
      WriteAttributes: current.WriteAttributes,
      ExplicitAuthFlows: current.ExplicitAuthFlows,
      SupportedIdentityProviders: current.SupportedIdentityProviders,
      CallbackURLs: callbackUrls,
      LogoutURLs: logoutUrls,
      DefaultRedirectURI: current.DefaultRedirectURI,
      AllowedOAuthFlows: current.AllowedOAuthFlows,
      AllowedOAuthScopes: current.AllowedOAuthScopes,
      AllowedOAuthFlowsUserPoolClient: current.AllowedOAuthFlowsUserPoolClient,
      AnalyticsConfiguration: current.AnalyticsConfiguration,
      PreventUserExistenceErrors: current.PreventUserExistenceErrors,
      EnableTokenRevocation: current.EnableTokenRevocation,
      EnablePropagateAdditionalUserContextData:
        current.EnablePropagateAdditionalUserContextData,
      AuthSessionValidity: current.AuthSessionValidity,
    }),
  );

  console.log('User pool client updated successfully');

  return {
    PhysicalResourceId: 'SetCallbackResource',
    Data: { BaseUrl: baseUrl },
  };
};
