/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Who owns a chat transcript.
 *
 * Transcripts are stored per user so nobody can list or read someone else's
 * conversations. The folder key is the Cognito `sub` claim: a UUID that never
 * changes for a user (a username can) and that is safe as a path segment.
 *
 * Local development has no ALB and therefore no identity, so everything belongs
 * to one `local` user. A deployed request without an identity is rejected
 * rather than filed under a shared bucket, which would recreate the leak.
 */
import { IS_AWS_DEPLOYMENT, type User } from ':mat/common';
import { TRPCError } from '@trpc/server';
import { SAFE_SESSION_ID } from './session-id.js';

export const LOCAL_USER_KEY = 'local';

/** Header the agent sends its own UI-action MCP server, so queued actions land under the right user. */
export const CHAT_USER_HEADER = 'x-mat-chat-user';

export function chatUserKey(user: User | undefined): string {
  if (!IS_AWS_DEPLOYMENT) {
    return LOCAL_USER_KEY;
  }
  const sub = user?.userClaims['sub'];
  // The key sits next to the session id on disk, so it obeys the same rules.
  const isUsableKey = typeof sub === 'string' && SAFE_SESSION_ID.test(sub);
  if (!isUsableKey) {
    throw new TRPCError({
      code: 'UNAUTHORIZED',
      message: 'Chat requires an authenticated user',
    });
  }
  return sub;
}
