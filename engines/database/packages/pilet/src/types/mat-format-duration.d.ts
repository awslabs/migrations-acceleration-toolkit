/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/** Shared by the shell (`piral.tsx`'s shareDependencies); the Platform's own
 * `packages/frontend/src/utils/format-duration.ts`. */
declare module '@mat/format-duration' {
  export function formatDuration(
    startedAt: string | Date,
    finishedAt?: string | Date | null,
  ): string;
}
