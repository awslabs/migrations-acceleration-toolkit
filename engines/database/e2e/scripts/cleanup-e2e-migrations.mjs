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
 *   --keep-from <file>    spare the migration ids listed in a failed-migrations.log,
 *                         so a sweep after a failed run keeps that run's failures
 *                         inspectable while still clearing earlier leftovers.
 *                         An ABSENT file is fine (a green run writes none, so
 *                         there is nothing to protect); an unreadable, empty or
 *                         unparseable one ABORTS the sweep rather than risk
 *                         deleting the evidence it was meant to keep.
 *   --min-age <minutes>   only sweep migrations that started more than this long
 *                         ago. This is the protection that does NOT rely on the
 *                         keep-list having been written: a job that is cancelled,
 *                         times out, or loses its worker mid-test never records
 *                         anything, so only an age guard keeps the current run's
 *                         migrations safe. Anything that cannot be dated is kept
 *                         (and reported). Pass a value comfortably longer than
 *                         one suite run.
 *   --dry-run             list matches, make no changes
 */

import { chromium } from '@playwright/test';
import { readFileSync } from 'node:fs';

// ── args ──────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const prefixIdx = args.indexOf('--prefix');
const PREFIX = prefixIdx >= 0 ? args[prefixIdx + 1] : 'e2e-';
const keepFromIdx = args.indexOf('--keep-from');
const KEEP_FROM = keepFromIdx >= 0 ? args[keepFromIdx + 1] : undefined;
const minAgeIdx = args.indexOf('--min-age');

/** Abort with a clean message rather than a stack — this runs in CI logs. */
function fail(message) {
  console.error(`[cleanup-e2e] ${message}`);
  process.exit(1);
}

// A flag with no value would otherwise read as "keep nothing" and sweep the very
// migrations it was meant to protect.
if (keepFromIdx >= 0 && (!KEEP_FROM || KEEP_FROM.startsWith('--'))) {
  fail('--keep-from needs a file path.');
}

/**
 * Minutes from `--min-age`, validated as a STRING before conversion.
 *
 * `Number('')` and `Number('  ')` are **0**, not NaN, so a shell line like
 * `--min-age "$E2E_MIN_AGE"` with the variable unset would have passed a
 * numeric-only check and silently disabled the age guard — sweeping the current
 * run's migrations, including those of a cancelled or timed-out job that never
 * wrote a keep-list. Those are exactly what the flag exists to protect, so every
 * way of saying "nothing useful" is rejected instead: missing, empty,
 * whitespace, another flag, non-numeric, negative, and an explicit 0 (omit the
 * flag if you really want no age guard).
 */
function resolveMinAge() {
  if (minAgeIdx < 0) return 0;

  const raw = args[minAgeIdx + 1];
  if (raw === undefined || raw.trim() === '' || raw.startsWith('--')) {
    fail(
      '--min-age needs a number of minutes (an empty value would silently ' +
        'disable the age guard; omit the flag instead).',
    );
  }

  const minutes = Number(raw);
  if (!Number.isFinite(minutes) || minutes <= 0) {
    fail(
      `--min-age must be a positive number of minutes (got "${raw}"). Omit the ` +
        'flag to sweep without an age guard.',
    );
  }
  return minutes;
}

const MIN_AGE_MIN = resolveMinAge();

/**
 * Migration ids to spare, read from the suite's `failed-migrations.log`
 * (`name=<n>\tid=<uuid>\treason=<...>` per line).
 *
 * This is what lets the sweep run after a FAILED run instead of only a green
 * one. The old "green runs only" gate assumed a failing run's leftovers would be
 * swept by the next green run — but once the suite started failing every time
 * (every `e2e-deployed` run since the RBAC commit c3a9399e), the sweep simply
 * never ran again and `e2e-*` migrations piled up on the instance for a month.
 * Keeping just the CURRENT run's failures preserves the reason the gate existed
 * — the migration that actually failed stays inspectable — without letting
 * every previous run's leftovers accumulate forever.
 *
 * Read failures are NOT all equal, and conflating them is destructive:
 *
 * - **absent** is the normal green-run case. The suite only writes the log when a
 *   test fails, and CI passes `--keep-from` unconditionally, so "no file" means
 *   "nothing failed, nothing to protect" — sweep everything.
 * - **unreadable, or present-but-unparseable** means we cannot tell *which*
 *   migrations were meant to survive (a permissions error, a directory, a
 *   half-written file, a race with the step that writes it). Falling back to an
 *   empty keep-list there would delete the failed run's evidence — the one thing
 *   this flag exists to preserve — so refuse to sweep at all instead.
 *
 * Ids are lower-cased here and at the comparison: the match is case-insensitive,
 * so a log and an API that disagree on UUID case must still line up.
 */
function readKeepList(path) {
  if (!path) return new Set();

  let content;
  try {
    content = readFileSync(path, 'utf-8');
  } catch (err) {
    if (err?.code === 'ENOENT') {
      log(
        `no keep-list at ${path} — nothing failed this run; sweeping all matches.`,
      );
      return new Set();
    }
    fail(
      `--keep-from ${path} could not be read (${err?.code ?? err?.message}); ` +
        `refusing to sweep, because the failed migrations it protects would be deleted.`,
    );
  }

  // Validate EVERY line, not just "did anything parse at all".
  //
  // The writer (src/fixtures.ts) appends exactly one entry per line, each
  // containing `id=<uuid>` and terminated with `\n`. So any non-empty line
  // without an id, or a file that does not end on a line boundary, means we are
  // looking at a partial write — and quietly keeping the ids that *did* parse
  // would delete the migration named on the broken line. That is the precise
  // evidence this flag exists to protect, so refuse the whole sweep instead.
  const lines = content.split('\n');

  // A well-formed file's final split element is '' (the text after the last
  // `\n`). Anything else is an entry cut off mid-write.
  if (lines.pop() !== '') {
    fail(
      `--keep-from ${path} does not end on a line boundary, so its last entry ` +
        `was written only partially; refusing to sweep rather than delete the ` +
        `migration it names.`,
    );
  }

  const ids = [];
  for (const [index, line] of lines.entries()) {
    if (line.trim() === '') continue;
    const id = line.match(/\bid=([0-9a-f-]{36})\b/i)?.[1];
    if (!id) {
      fail(
        `--keep-from ${path} line ${index + 1} has no \`id=<uuid>\`: ` +
          `"${line.slice(0, 120)}". Refusing to sweep rather than delete a ` +
          `migration this line may have been protecting.`,
      );
    }
    ids.push(id.toLowerCase());
  }

  // The file EXISTS (absence was handled above and returned early), so it was
  // created because a test failed — `appendFileSync` creates and writes in one
  // call, and the writer only runs when the failing test actually created
  // migrations. An existing file yielding no ids therefore means the write was
  // lost or the file was truncated, which is the same "present-but-unparseable"
  // case as the checks above, not the green-run case. Treating it as "keep
  // nothing" would delete the very migrations the failed run recorded.
  if (ids.length === 0) {
    fail(
      `--keep-from ${path} exists but lists no migration ids; it is only ` +
        `written when a test fails, so an empty one means the record was lost. ` +
        `Refusing to sweep rather than delete the failed run's migrations.`,
    );
  }

  return new Set(ids);
}

const KEEP_IDS = readKeepList(KEEP_FROM);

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

/**
 * How long one tRPC call may take.
 *
 * Playwright's 30s default is not enough here. `migrations.delete` cancels and
 * removes a migration server-side, and on the deployed instance one of eight
 * deletes took longer than that and failed with `apiRequestContext.post:
 * Timeout 30000ms exceeded` — so the sweep reported `7/8 deleted` and exited 1,
 * which is what turned the whole `E2E database engine` job red in run
 * 43985746185 even though the sweep had done almost all of its work. A single
 * slow delete is not a reason to fail CI, and it is not the 403 the diagnostic
 * below guesses at either.
 */
const REQUEST_TIMEOUT_MS = 90_000;

// ── tRPC helpers (plain batch protocol; NO superjson {json:} wrapper) ────────
async function trpcGet(page, proc, input) {
  const q = encodeURIComponent(JSON.stringify({ 0: input }));
  const res = await page.request.get(
    `${baseUrl}/api/${proc}?batch=1&input=${q}`,
    { timeout: REQUEST_TIMEOUT_MS },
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
    timeout: REQUEST_TIMEOUT_MS,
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
        out.push({
          migrationId,
          name: m.name ?? '',
          status: m.status,
          // `migrations.list` is bound to `listExecutionInstances`
          // (packages/backend/src/router.ts), whose rows carry `startedAt`. But
          // `listMigrations` exists too and returns migration *entities* dated
          // with `createdAt`/`updatedAt` instead — and the `data.migrations`
          // fallback above means this script would happily consume that shape.
          // Date whichever field is present, so a shape change cannot silently
          // make every migration undateable and stall the sweep.
          startedAt: m.startedAt ?? m.createdAt ?? m.updatedAt,
        });
      }
    }
    const total = typeof data?.total === 'number' ? data.total : out.length;
    if (items.length < PAGE_SIZE || out.length >= total) break;
  }
  return out;
}

const TERMINAL = new Set(['cancelled', 'completed', 'failed', 'terminated']);

async function cancel(page, m) {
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

async function remove(page, m) {
  return trpcPost(page, 'migrations.delete', { migrationId: m.migrationId });
}

/**
 * Cancel (if not already terminal) then delete a migration via the API.
 *
 * The status on a `migrations.list` row is the **execution instance**'s, but
 * `migrations.delete` refuses on the **migration entity**'s — and the two
 * genuinely diverge: a workflow that ran to its end leaves the instance
 * `terminated` while the entity is still `running`, so the TERMINAL shortcut
 * below skipped the cancel and the delete came back 400 "Cannot delete a
 * migration that is still running. Cancel it first." Rather than guess which
 * status governs, let the server tell us: if the delete is refused for that
 * reason, cancel and delete again.
 */
async function cancelAndDelete(page, m) {
  if (!TERMINAL.has((m.status ?? '').toLowerCase())) await cancel(page, m);

  let d = await remove(page, m);
  if (!d.ok && /cancel it first|still running/i.test(JSON.stringify(d.body))) {
    await cancel(page, m);
    d = await remove(page, m);
  }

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
  const prefixed = all.filter((m) => m.name.startsWith(PREFIX));

  // Collapse execution rows to the MIGRATION they belong to before deciding
  // anything.
  //
  // `migrations.list` returns one row per *execution instance*, and a migration
  // owns several: `createMigration` starts the assessment workflow, `startWave`
  // starts an execution-phase one, and `startExecutionInstance` another
  // (packages/backend/src/procedures/migrations/migrations.ts) — all mapped back
  // to the same `migrationId`, which is also why cancel/delete key on that
  // rather than the instance id.
  //
  // Judging rows individually was therefore unsafe in exactly the case the age
  // guard exists for: a migration with an OLD assessment execution and a FRESH
  // one from the current run had its old row pass the cutoff, and
  // `cancelAndDelete` removes the whole migration — taking the current run's
  // work with it. Grouping first also stops a multi-execution migration being
  // cancelled and deleted once per row.
  const byMigration = new Map();
  for (const row of prefixed) {
    const id = String(row.migrationId);
    const group = byMigration.get(id);
    if (group) group.rows.push(row);
    else byMigration.set(id, { migrationId: row.migrationId, rows: [row] });
  }

  // Age guard — the protection that does NOT depend on anything having been
  // recorded. `--keep-from` only covers migrations the fixture teardown managed
  // to write down, and a job that is cancelled, times out, or loses its worker
  // mid-test never gets that far: its migrations exist but are unlisted, and a
  // sweep that trusted the (absent) log would delete the very evidence the
  // failure needs. Dating each migration instead means the current run's work is
  // safe however the job died, while everything from earlier runs is still
  // cleaned — which is what keeps the accumulation loop broken.
  const cutoff = Date.now() - MIN_AGE_MIN * 60_000;
  const listed = [];
  const tooYoung = [];
  const undateable = [];
  const matches = [];

  for (const group of byMigration.values()) {
    // Any row representative is fine for the name/status we log and the
    // terminal-status shortcut; the id is what cancel/delete act on.
    const newest = group.rows.reduce((a, b) =>
      (a.startedAt ?? '') >= (b.startedAt ?? '') ? a : b,
    );
    const m = { ...newest, migrationId: group.migrationId };

    if (KEEP_IDS.has(String(group.migrationId).toLowerCase())) {
      listed.push(m);
      continue;
    }

    if (MIN_AGE_MIN > 0) {
      const dates = group.rows.map((r) => Date.parse(r.startedAt ?? ''));
      // Undateable anywhere in the group ⇒ keep the whole migration: we cannot
      // show every one of its executions is old. Surfaced below, never silent.
      if (dates.some((d) => Number.isNaN(d))) {
        undateable.push(m);
        continue;
      }
      // The NEWEST execution decides. An old one alongside a current one must
      // not make the migration sweepable.
      if (Math.max(...dates) > cutoff) {
        tooYoung.push(m);
        continue;
      }
    }

    matches.push(m);
  }

  log(
    `found ${all.length} execution row(s); ${prefixed.length} match name ` +
      `prefix "${PREFIX}" across ${byMigration.size} migration(s)` +
      (KEEP_FROM ? `; ${listed.length} listed in ${KEEP_FROM}` : '') +
      (MIN_AGE_MIN > 0
        ? `; ${tooYoung.length} younger than ${MIN_AGE_MIN}min`
        : '') +
      `; ${matches.length} migration(s) to sweep.`,
  );
  if (undateable.length > 0) {
    console.error(
      `[cleanup-e2e] ${undateable.length} migration(s) have no usable timestamp ` +
        `and were KEPT rather than dated — they will never be swept while that ` +
        `is true: ${undateable.map((m) => m.migrationId).join(', ')}`,
    );
  }
  matches.forEach((m) => log(`  • ${m.name} (${m.migrationId}) [${m.status}]`));

  if (dryRun) {
    log('--dry-run: no changes made.');
  } else {
    // Stop at the first permission refusal instead of attempting every
    // migration.
    //
    // `platform:migration.delete` is a property of the signed-in user, not of
    // any one migration: if the first delete is refused for lack of it, so is
    // every other, and grinding through a month's backlog one migration at a
    // time (2-4 tRPC calls each) is both pointless and actively harmful. In CI
    // this runs inside `after_script`, which has a single
    // `RUNNER_AFTER_SCRIPT_TIMEOUT` budget shared with the result-posting and
    // Slack steps — so a long doomed loop gets killed partway and the
    // diagnostic below, the whole reason the step is no longer silenced, never
    // prints. Failing fast is what guarantees the operator sees the cause.
    let refusedForPermission = false;
    let attempted = 0;
    for (const m of matches) {
      attempted++;
      try {
        await cancelAndDelete(page, m);
        log(`deleted ${m.name} (${m.migrationId})`);
      } catch (err) {
        failures++;
        const message = String(err?.message ?? err);
        console.error(
          `[cleanup-e2e] FAILED to delete ${m.name} (${m.migrationId}): ${message}`,
        );
        if (/\b403\b|FORBIDDEN|UNAUTHORIZED/i.test(message)) {
          refusedForPermission = true;
          console.error(
            `[cleanup-e2e] that refusal is a permission problem, not a ` +
              `per-migration one — stopping after ${attempted}/${matches.length} ` +
              `rather than repeating it ${matches.length - attempted} more ` +
              `time(s) and risking the after_script timeout before the ` +
              `diagnostic below prints.`,
          );
          break;
        }
      }
    }
    log(
      `done — ${attempted - failures}/${attempted} deleted` +
        (refusedForPermission
          ? ` (stopped early; ${matches.length - attempted} not attempted)`
          : '') +
        '.',
    );

    // Say the quiet part out loud. `migrations.delete` is a GLOBAL action
    // (`platform:migration.delete`) that only a system-scoped role grants, and
    // the e2e user is deliberately a plain signed-in user — so if it has not
    // been granted such a role, EVERY delete here is refused and the instance
    // keeps accumulating `${PREFIX}*` migrations. CI runs this with `|| true`,
    // which would otherwise hide that completely: the job log would show a
    // cleanup step that "ran" while nothing was ever removed. Name the cause
    // and the remedy once, so a silent leak cannot masquerade as a clean run.
    if (failures > 0) {
      console.error(
        `[cleanup-e2e] ${failures}/${matches.length} migration(s) were NOT deleted — ` +
          `the instance is still accumulating them. If the errors above are ` +
          `403/FORBIDDEN, the signed-in user (${mode === 'deployed' ? process.env.MAT_E2E_USERNAME : 'local user'}) ` +
          `lacks the global \`platform:migration.delete\` permission: grant it a ` +
          `system-scoped role such as "Migration Manager". Cancelling alone leaves ` +
          `the migrations in place.`,
      );
    }
  }
} finally {
  await browser.close();
}
process.exit(failures > 0 ? 1 : 0);
