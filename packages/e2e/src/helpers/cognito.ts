/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  AdminAddUserToGroupCommand,
  AdminCreateUserCommand,
  AdminSetUserPasswordCommand,
  CognitoIdentityProviderClient,
  UsernameExistsException,
} from '@aws-sdk/client-cognito-identity-provider';

import type { CastMember } from './cast';

/**
 * Creates the cast in the Cognito user pool, idempotently.
 *
 * The users are left in place between runs on purpose: creating them is slow, the
 * passwords are fixed and known to this suite, and a stable cast makes a failure
 * reproducible by logging in as the same user by hand. Their *MAT roles* are re-seeded
 * every run (see seed.ts), which is what the specs actually depend on.
 */
export async function ensureCognitoUsers(opts: {
  userPoolId: string;
  region: string;
  password: string;
  cast: readonly CastMember[];
}): Promise<void> {
  const cognito = new CognitoIdentityProviderClient({ region: opts.region });

  for (const member of opts.cast) {
    try {
      await cognito.send(
        new AdminCreateUserCommand({
          UserPoolId: opts.userPoolId,
          Username: member.username,
          // No email is ever sent: these are fixtures, and a real invitation to a
          // fabricated address would bounce around someone's inbox.
          MessageAction: 'SUPPRESS',
          UserAttributes: [
            { Name: 'email', Value: member.username },
            { Name: 'email_verified', Value: 'true' },
          ],
        }),
      );
    } catch (error) {
      if (!(error instanceof UsernameExistsException)) throw error;
    }

    // Set (or reset) the password permanently, so there is no force-change prompt and a
    // re-run works even if a previous run left the user in FORCE_CHANGE_PASSWORD.
    await cognito.send(
      new AdminSetUserPasswordCommand({
        UserPoolId: opts.userPoolId,
        Username: member.username,
        Password: opts.password,
        Permanent: true,
      }),
    );

    for (const group of member.groups) {
      await cognito.send(
        new AdminAddUserToGroupCommand({
          UserPoolId: opts.userPoolId,
          Username: member.username,
          GroupName: group,
        }),
      );
    }
  }
}
