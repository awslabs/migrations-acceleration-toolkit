/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { initTRPC } from '@trpc/server';

export interface User {
  username: string;
  email: string;
  userClaims: Record<string, unknown>;
  isAdmin: boolean;
}

export interface IJwtContext {
  authenticatedUser?: User;
}

/**
 * tRPC middleware plugin that extracts the authenticated user from ALB Cognito headers.
 *
 * Permissive: if the token is missing or invalid, the request continues with
 * `authenticatedUser` set to `undefined`. The ALB is the auth boundary — any
 * request reaching the backend from outside has already been authenticated by
 * Cognito. Internal callers (MCP server, kiro-agent) on the Docker network
 * don't carry a JWT and are trusted implicitly.
 */
/**
 * The user the ALB's headers describe, or undefined when they are absent or unparsable.
 *
 * Extracted from the plugin below so that non-tRPC entry points — the engine-gateway
 * authorization endpoint, which Traefik calls with the original request's headers — read
 * identity exactly the same way. Two copies of this parsing would be two chances to
 * disagree about who the caller is.
 */
export function userFromHeaders(
  headers: Record<string, unknown> | undefined,
): User | undefined {
  try {
    const accessToken = headers?.['x-amzn-oidc-accesstoken'];
    const oidcData = headers?.['x-amzn-oidc-data'];
    if (typeof accessToken !== 'string' || typeof oidcData !== 'string') {
      return undefined;
    }

    const token = JSON.parse(
      Buffer.from(accessToken.split('.')[1], 'base64').toString(),
    );
    const oidcDataToken = JSON.parse(
      Buffer.from(oidcData.split('.')[1], 'base64').toString(),
    );

    return {
      username: token['username'],
      email: oidcDataToken['email'],
      userClaims: token,
      isAdmin: token['cognito:groups']?.includes('mat-admins') ?? false,
    };
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
  } catch (_error) {
    // Unparsable headers mean no identity, never a partial one.
    return undefined;
  }
}

export const createJwtPlugin = () => {
  const t = initTRPC

    .context<{
      request?: { headers: Record<string, any>; url?: string };
    }>()
    .create();
  return t.procedure.use(async (opts) => {
    return opts.next({
      ctx: {
        ...opts.ctx,
        authenticatedUser: userFromHeaders(opts.ctx.request?.headers),
      },
    });
  });
};
