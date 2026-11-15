/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { initTRPC } from '@trpc/server';

type User = {
  username: string;
  email?: string;
  claims: Record<string, unknown>;
  groups: string[];
};

type IJwtContext = {
  authenticatedUser?: User;
};

const createJwtPlugin = () => {
  const t = initTRPC
    .context<{ request?: { headers: Record<string, unknown>; url?: string } }>()
    .create();

  return t.procedure.use(async (opts) => {
    let authenticatedUser: User | undefined = undefined;

    try {
      const accessToken = opts.ctx.request?.headers?.[
        'x-amzn-oidc-accesstoken'
      ] as string;
      const oidcDataToken = opts.ctx.request?.headers?.[
        'x-amzn-oidc-data'
      ] as string;

      if (accessToken && oidcDataToken) {
        const accessTokenValue = JSON.parse(
          Buffer.from(accessToken.split('.')[1], 'base64').toString(),
        );
        const oidcDataTokenValue = JSON.parse(
          Buffer.from(oidcDataToken.split('.')[1], 'base64').toString(),
        );

        authenticatedUser = {
          username: accessTokenValue.username,
          email: oidcDataTokenValue.email,
          claims: accessTokenValue,
          groups: accessTokenValue['cognito:groups'] ?? [],
        };
      }
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
    } catch (_error) {
      // If we can't parse the JWT, we just continue with an unauthenticated user
    }

    const response = await opts.next({
      ctx: { ...opts.ctx, authenticatedUser },
    });

    return response;
  });
};

export { createJwtPlugin };
export type { User, IJwtContext };
