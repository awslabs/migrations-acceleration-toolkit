/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'fs';

import { fileURLToPath } from 'url';
import path from 'path';

const here = path.dirname(fileURLToPath(import.meta.url));
const userDataDir = path.join(here, 'user-data');

/**
 * EC2's hard cap on the raw text of an instance's user data.
 *
 * Exceeding it fails the **launch-template update**, not the synth — so `cdk
 * synth` passes, `cdk diff` passes, the stack starts updating, and then rolls
 * back with `InvalidUserData.Malformed`. That is how this was found: hardening
 * the lease-handoff script across review grew it to ~37 KB, over the limit for
 * the whole of user data by itself, and the deploy failed after the diff had
 * been reviewed and approved.
 *
 * `createEc2Hosting` now refuses at synth if the rendered user data could
 * exceed this. This test is the cheaper, earlier guard on the same risk: it
 * catches a *script* growing past the point where embedding it is viable,
 * without synthesizing a stack (which needs Docker image assets).
 */
const EC2_USER_DATA_LIMIT_BYTES = 16 * 1024;

/**
 * The largest a user-data file may be and still be a candidate for embedding.
 *
 * Deliberately a small fraction of the limit: user data also carries the Docker
 * install, the ECR logins, `mat-backend.sh`, `mat-chat-agent.sh` and several
 * systemd units, and those are not optional. Anything bigger belongs in S3 via
 * `stagedScript`, which is where the four shell scripts now live.
 */
const EMBEDDABLE_LIMIT_BYTES = 2 * 1024;

/**
 * How much of the 16 KB the embedded assets may claim between them.
 *
 * The rest of user data — Docker install, two ECR logins, `mat-backend.sh`,
 * `mat-chat-agent.sh`, their systemd units, the EFS mount loop — measured
 * ~12.3 KB resolved on the dev stack, so this is the room that is actually
 * left, not a round number.
 */
const EMBEDDED_TOTAL_LIMIT_BYTES = 3 * 1024;

/** Files shipped from S3 at boot rather than embedded in user data. */
const STAGED_FROM_S3 = new Set([
  'mat-lease-handoff.sh',
  'mat-drain.sh',
  'mat-maintenance-on.sh',
  'mat-maintenance-off.sh',
  'mat-nfs-latency.sh',
  // A systemd unit, not a script, but staged for the same reason: the shared
  // `mat_fetch` helper makes a staged file cost ~100 bytes of user data, which
  // is less than this unit's ~500 bytes of content.
  'mat-maintenance.service',
]);

describe('user-data assets', () => {
  const files = readdirSync(userDataDir).filter(
    (f) => f.endsWith('.sh') || f.endsWith('.service'),
  );

  it('has assets to check', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  // The embedded ones are what spend the 16 KB budget, so they are the ones
  // that have to stay small.
  it.each(files.filter((f) => !STAGED_FROM_S3.has(f)))(
    '%s is small enough to embed in user data',
    (file) => {
      const bytes = readFileSync(path.join(userDataDir, file)).length;
      expect(
        bytes,
        `${file} is ${bytes} bytes. Ship it from S3 with stagedScript() ` +
          `instead of embedding it — see the comment on this limit.`,
      ).toBeLessThanOrEqual(EMBEDDABLE_LIMIT_BYTES);
    },
  );

  // The embedded files *together* have to leave room for everything user data
  // carries besides them — the Docker install, two ECR logins, mat-backend.sh,
  // mat-chat-agent.sh and their units, which is the larger share. A per-file
  // limit alone would not catch five new small units adding up.
  //
  // No equivalent assertion for the staged files: the point of shipping them
  // from S3 is that their size stops mattering, which is why the handoff script
  // can be ~37 KB — larger than the entire user-data limit — without a problem.
  it('leaves room in user data for everything that is not an asset', () => {
    const embedded = files.filter((f) => !STAGED_FROM_S3.has(f));
    const total = embedded.reduce(
      (sum, f) => sum + readFileSync(path.join(userDataDir, f)).length,
      0,
    );
    expect(
      total,
      `embedded user-data assets total ${total} bytes: ${embedded.join(', ')}`,
    ).toBeLessThanOrEqual(EMBEDDED_TOTAL_LIMIT_BYTES);
  });

  // Guards the premise of `stagedScript`: it substitutes at synth time and
  // uploads the result, so a placeholder left unsubstituted would ship to the
  // instance verbatim. Every `{{TOKEN}}` in a staged file must be one the
  // caller provides — asserted here by listing them, so adding a placeholder
  // without wiring it up fails loudly rather than at boot.
  it.each([...STAGED_FROM_S3])(
    '%s declares only known placeholders',
    (file) => {
      const body = readFileSync(path.join(userDataDir, file), 'utf-8');
      const found = new Set(
        [...body.matchAll(/\{\{([A-Z_]+)\}\}/g)].map((m) => m[1]),
      );
      const known = new Set([
        'REGION',
        'DRAIN_SECONDS',
        'POLL_SECONDS',
        'REQUEST_TTL_SECONDS',
        'RELEASE_SETTLE_SECONDS',
        'RELEASE_REFRESH_SECONDS',
        'CHAT_AGENT_CONTAINER',
        'PRIORITY',
        'INTERVAL_SECONDS',
        'MAINTENANCE_ACTION_JSON',
      ]);
      const unknown = [...found].filter((f) => !known.has(f));
      expect(unknown, `unwired placeholders in ${file}`).toEqual([]);
    },
  );
});
