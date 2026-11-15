/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { IS_AWS_DEPLOYMENT } from ':mat/common';
import { TRPCError } from '@trpc/server';
import { publicProcedure } from '../../init.js';
import { z } from 'zod';
import {
  effectivePermissions,
  rememberUser,
  resolvePrincipal,
  systemRoleNames,
} from '../../authz/decide.js';
import {
  ALL_PERMISSIONS,
  expandGlobalPermissions,
} from '../../authz/catalogue.js';

/**
 * The caller's identity plus what they may do platform-wide, so the frontend can
 * avoid offering actions the backend would deny (design §9). Enforcement is
 * server-side; this is only what the UI needs to gate itself.
 *
 * `permissions` is the **global** effective set. Migration-scoped permissions are
 * per-migration and are fetched by the migration pages separately.
 */
const CurrentUserSchema = z.object({
  name: z.string(),
  email: z.string().optional(),
  claims: z.record(z.string(), z.unknown()),
  groups: z.array(z.string()),
  /** Names of the system roles held, directly or via a Cognito group. */
  systemRoles: z.array(z.string()),
  /**
   * The caller's effective global permissions as **concrete keys** — wildcards are
   * expanded server-side, so the UI can test membership without reimplementing the
   * matcher (design §9).
   */
  permissions: z.array(z.string()),
});

export const getCurrentUser = publicProcedure
  .output(CurrentUserSchema)
  .query(async ({ ctx }) => {
    if (!IS_AWS_DEPLOYMENT) {
      // R2: local mode has no authentication and its single user is the
      // system-wide admin, so it holds the super-user wildcards and no role.
      return {
        name: 'Local user',
        claims: {},
        groups: [],
        systemRoles: [],
        // Expanded like every other caller's, so the UI applies one rule rather
        // than special-casing the local user's wildcards.
        permissions: expandGlobalPermissions(ALL_PERMISSIONS),
      };
    }

    if (!ctx.authenticatedUser) {
      throw new TRPCError({ code: 'UNAUTHORIZED' });
    }

    const principal = resolvePrincipal(ctx);
    rememberUser(principal);

    // A permission database that cannot be read must not make the app unusable
    // for its own sake: report no roles and let the (server-side) checks decide.
    // Stage 4's plugin is what fails closed on the endpoints that matter.
    let systemRoles: string[] = [];
    let permissions: string[] = [];
    try {
      systemRoles = systemRoleNames(principal);
      // Concrete keys, not wildcards: the UI tests membership and needs no
      // matcher of its own (see expandGlobalPermissions).
      permissions = expandGlobalPermissions(
        await effectivePermissions(principal),
      );
    } catch (err) {
      console.error('[Authz] Could not resolve the caller’s permissions:', err);
    }

    return {
      name: ctx.authenticatedUser.username,
      claims: ctx.authenticatedUser.userClaims,
      email: ctx.authenticatedUser.email,
      groups:
        (ctx.authenticatedUser.userClaims?.['cognito:groups'] as string[]) ??
        [],
      systemRoles,
      permissions,
    };
  });

export const logOut = publicProcedure.mutation(async ({ ctx }) => {
  const { request, response, authenticatedUser } = ctx;

  if (!authenticatedUser) {
    return;
  }

  const issuer = authenticatedUser.userClaims.iss as string;

  if (!issuer) {
    return;
  }

  const cookiesToClear = [
    'AWSELBAuthSessionCookie-0',
    'AWSELBAuthSessionCookie-1',
  ];

  cookiesToClear.forEach((x) =>
    response.appendHeader(
      'Set-Cookie',
      `${x}=; Max-Age=-1; Path=/; HttpOnly; Secure; SameSite=Strict`,
    ),
  );

  const oidcConfig = await fetch(`${issuer}/.well-known/openid-configuration`);
  const logoutUrl = ((await oidcConfig.json()) as Record<string, unknown>)
    .end_session_endpoint;

  const redirectUri = `https://${request?.headers?.host}`;

  const redirectUrl = `${logoutUrl}?client_id=${authenticatedUser.userClaims.client_id}&redirect_uri=${redirectUri}&response_type=code`;

  return { redirectUrl };
});
