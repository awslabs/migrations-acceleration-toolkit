/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  groupByDatabase,
  serverFailureMarkdown,
  type IDatabaseMessage,
} from './failure-markdown.js';
import type { IServerResult } from './server-result.js';

const GIB = 1024 ** 3;

export interface IFinding extends IDatabaseMessage {
  readonly blocks: boolean;
}

export const problem = (message: string, databaseName?: string): IFinding => ({
  blocks: true,
  message,
  ...(databaseName ? { databaseName } : {}),
});
export const warning = (message: string, databaseName?: string): IFinding => ({
  ...problem(message, databaseName),
  blocks: false,
});

export function unless(ok: boolean, finding: IFinding): IFinding[] {
  return ok ? [] : [finding];
}

/**
 * Failed with the server's problems, if it has any, and its warnings under
 * them; the databases a finding is the same for share it.
 */
export function serverResult(
  dbIdentifier: string,
  findings: IFinding[],
): IServerResult {
  const problems = findings.filter((finding) => finding.blocks);
  const warnings = groupByDatabase(
    findings.filter((finding) => !finding.blocks),
  );
  if (problems.length > 0) {
    return {
      dbIdentifier,
      failure: serverFailureMarkdown(problems, warnings),
    };
  }
  return { dbIdentifier, ...(warnings.length > 0 ? { warnings } : {}) };
}

export function gib(bytes: number): string {
  return `${(bytes / GIB).toFixed(1)} GiB`;
}
