/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/*
 *
 * Cancel + delete every migration on the target instance whose NAME starts with
 * "e2e-" (the prefix all e2e specs use). Use it to sweep up migrations left
 * behind by failed/aborted runs, or to reset the instance.
 *
 * It authenticates the same way the suite does (deployed mode: Cognito Hosted-UI
 * login with MAT_E2E_USERNAME / MAT_E2E_PASSWORD; local mode: no login), then
 * works entirely through the backend tRPC API (migrations.list → migrations.update
 * to cancel → migrations.delete). The API is used rather than the UI because it
 * is fast for bulk cleanup and works on migrations whose detail page won't render
 * (orphaned/half-finished runs).
 *
 * IMPORTANT: migrations.list returns *execution* rows carrying BOTH `instanceId`
 * and `migrationId`; the update/delete/get procedures are keyed on `migrationId`.
 *
 * Usage (from engines/database/e2e):
 *   MAT_E2E_MODE=deployed MAT_E2E_BASE_URL=https://<host> \
 *   MAT_E2E_USERNAME=<user> MAT_E2E_PASSWORD=<pass> \
 *   node scripts/cleanup-e2e-migrations.mjs [--prefix e2e-] [--dry-run]
 *
 * Env / flags:
 *   MAT_E2E_MODE          local | deployed  (default local)
 *   MAT_E2E_BASE_URL      app origin (default http://localhost:9000)
 *   MAT_E2E_USERNAME/PASSWORD   Cognito creds (deployed mode)
 *   PLAYWRIGHT_CHROMIUM_PATH    full chromium path in restricted envs
 *   --prefix <str>        name prefix to match (default "e2e-")
 *   --dry-run             list matches, make no changes
 */

import { chromium } from '@playwright/test';

// ── args ──────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const prefixIdx = args.indexOf('--prefix');
const PREFIX = prefixIdx >= 0 ? args[prefixIdx + 1] : 'e2e-';

const mode = process.env.MAT_E2E_MODE ?? 'local';
const baseUrl = (
  process.env.MAT_E2E_BASE_URL ?? 'http://localhost:9000'
).replace(/\/+$/, '');
const origin = new URL(baseUrl).origin;

function log(...m) {
  console.log('[cleanup-e2e]', ...m);
}

// ── Cognito Hosted-UI login (deployed mode) — mirrors src/pages/LoginPage ────
async function login(page, username, password) {
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  const user = page
    .locator(
      'input[name="username"], input[type="email"], input[autocomplete="username"]',
    )
    .first();
  const pass = page
    .locator('input[type="password"], input[name="password"]')
    .first();
  await user.waitFor({ state: 'visible', timeout: 60_000 });
  await user.fill(username);
  await pass.fill(password);
  await page
    .getByRole('button', { name: /sign in|log in|submit|continue/i })
    .first()
    .click();
  await page.waitForURL((u) => u.origin === origin, { timeout: 90_000 });
}

// ── tRPC helpers (plain batch protocol; NO superjson {json:} wrapper) ────────
async function trpcGet(page, proc, input) {
  const q = encodeURIComponent(JSON.stringify({ 0: input }));
  const res = await page.request.get(
    `${baseUrl}/api/${proc}?batch=1&input=${q}`,
  );
  const body = await res.json().catch(() => null);
  return {
    ok: res.ok(),
    status: res.status(),
    data: body?.[0]?.result?.data,
    body,
  };
}
async function trpcPost(page, proc, input) {
  const res = await page.request.post(`${baseUrl}/api/${proc}?batch=1`, {
    headers: { 'content-type': 'application/json' },
    data: { 0: input },
  });
  const body = await res.json().catch(() => null);
  return {
    ok: res.ok(),
    status: res.status(),
    data: body?.[0]?.result?.data,
    body,
  };
}

// Server caps the page size at 100; paginate to collect them all.
const PAGE_SIZE = 100;

async function listMigrations(page) {
  const out = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { ok, status, data, body } = await trpcGet(page, 'migrations.list', {
      limit: PAGE_SIZE,
      offset,
    });
    if (!ok) {
      throw new Error(
        `migrations.list failed: HTTP ${status} — is the session authenticated? ` +
          `Body: ${JSON.stringify(body).slice(0, 200)}`,
      );
    }
    const items = data?.executions ?? data?.migrations ?? [];
    for (const m of items) {
      // Cancel/delete are keyed on migrationId, not the execution instanceId.
      const migrationId = m.migrationId ?? m.id;
      if (migrationId) {
        out.push({ migrationId, name: m.name ?? '', status: m.status });
      }
    }
    const total = typeof data?.total === 'number' ? data.total : out.length;
    if (items.length < PAGE_SIZE || out.length >= total) break;
  }
  return out;
}

const TERMINAL = new Set(['cancelled', 'completed', 'failed', 'terminated']);

/** Cancel (if not already terminal) then delete a migration via the API. */
async function cancelAndDelete(page, m) {
  if (!TERMINAL.has((m.status ?? '').toLowerCase())) {
    const c = await trpcPost(page, 'migrations.update', {
      migrationId: m.migrationId,
      status: 'cancelled',
      statusReason: 'e2e cleanup',
    });
    if (!c.ok) {
      throw new Error(
        `cancel failed: HTTP ${c.status} ${JSON.stringify(c.body).slice(0, 160)}`,
      );
    }
  }
  const d = await trpcPost(page, 'migrations.delete', {
    migrationId: m.migrationId,
  });
  if (!d.ok || d.data?.success !== true) {
    throw new Error(
      `delete failed: HTTP ${d.status} ${JSON.stringify(d.body).slice(0, 160)}`,
    );
  }
}

// ── main ─────────────────────────────────────────────────────────────────
const browser = await chromium.launch(
  process.env.PLAYWRIGHT_CHROMIUM_PATH
    ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH }
    : {},
);
let failures = 0;
try {
  const context = await browser.newContext();
  const page = await context.newPage();

  if (mode === 'deployed') {
    const username = process.env.MAT_E2E_USERNAME;
    const password = process.env.MAT_E2E_PASSWORD;
    if (!username || !password) {
      throw new Error(
        'deployed mode needs MAT_E2E_USERNAME and MAT_E2E_PASSWORD.',
      );
    }
    log(`logging in to ${baseUrl} as ${username}...`);
    await login(page, username, password);
  } else {
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  }

  const all = await listMigrations(page);
  const matches = all.filter((m) => m.name.startsWith(PREFIX));
  log(
    `found ${all.length} migrations; ${matches.length} match name prefix "${PREFIX}".`,
  );
  matches.forEach((m) => log(`  • ${m.name} (${m.migrationId}) [${m.status}]`));

  if (dryRun) {
    log('--dry-run: no changes made.');
  } else {
    for (const m of matches) {
      try {
        await cancelAndDelete(page, m);
        log(`deleted ${m.name} (${m.migrationId})`);
      } catch (err) {
        failures++;
        console.error(
          `[cleanup-e2e] FAILED to delete ${m.name} (${m.migrationId}): ${
            err?.message ?? err
          }`,
        );
      }
    }
    log(`done — ${matches.length - failures}/${matches.length} deleted.`);
  }
} finally {
  await browser.close();
}
process.exit(failures > 0 ? 1 : 0);
