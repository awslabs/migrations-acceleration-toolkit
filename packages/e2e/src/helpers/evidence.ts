/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { Page } from '@playwright/test';

/**
 * Evidence capture for a coverage review.
 *
 * Playwright already keeps screenshots and traces for *failures*; a reviewer asking "what
 * does this suite actually cover?" needs the opposite — the state each passing assertion
 * looked at. So every UI path saves a named screenshot, and every API-level claim appends
 * the call, the caller and the answer to a log. Together they are the report.
 *
 * Off by default (`MAT_E2E_EVIDENCE=1` to enable), because a normal run should not pay for
 * screenshots nobody reads.
 */

const enabled = process.env.MAT_E2E_EVIDENCE === '1';

function evidenceDir(): string {
  const base = process.env.MAT_E2E_ARTIFACT_DIR ?? 'test-results';
  return resolve(base, 'evidence');
}

/** Screenshot the current page under a stable, sortable name. */
export async function shot(page: Page, name: string): Promise<void> {
  if (!enabled) return;
  const path = resolve(evidenceDir(), `${name}.png`);
  mkdirSync(dirname(path), { recursive: true });
  // Full page: a reviewer wants the nav and the content together, and these pages are
  // short.
  await page.screenshot({ path, fullPage: true });
}

/**
 * Record an API-level claim: who called what, what came back, and what it demonstrates.
 * One JSON object per line, so the report can be regenerated from it.
 */
export function record(entry: {
  /** Cast member key. */
  who: string;
  /** Procedure path. */
  call: string;
  /** HTTP status the caller got. */
  status: number;
  /** The error message, when refused. */
  error?: string;
  /** What this line is evidence *of*, in one sentence. */
  shows: string;
}): void {
  if (!enabled) return;
  const path = resolve(evidenceDir(), 'api-calls.jsonl');
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify(entry)}\n`);
}
