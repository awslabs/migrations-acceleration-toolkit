/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import path from 'path';

/**
 * The root data directory for MAT.
 *
 * Controlled by the `MAT_DATA_DIR` environment variable.
 * Defaults to `/tmp/mat` for local development.
 * In deployed containers this should be set to a persistent path (e.g. `/data/mat`).
 */
export const MAT_DATA_DIR: string = process.env.MAT_DATA_DIR || '/tmp/mat';

/**
 * Resolve a sub-path relative to the MAT data directory.
 *
 * @example
 * ```ts
 * matDataPath('workflows')        // => '/tmp/mat/workflows'
 * matDataPath('chat', 'sessions') // => '/tmp/mat/chat/sessions'
 * ```
 */
export function matDataPath(...segments: string[]): string {
  return path.join(MAT_DATA_DIR, ...segments);
}
