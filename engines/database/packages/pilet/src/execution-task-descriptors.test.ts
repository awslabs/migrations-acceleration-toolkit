/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Guards the three-way agreement that makes an execution task page render at
 * all: the engine's task metadata, this pilet's descriptor table, and the i18n
 * keys the task components look up. A silent mismatch leaves a task page blank,
 * and only at runtime, mid-cutover.
 *
 * The engine metadata is read as source text rather than imported: this package
 * depends on `@mat/engine-database-api` only for `AppRouter` types, and
 * `EXECUTION_TASK_METADATA` is an internal module that is not re-exported from
 * its index. Reading the file keeps the check honest without either widening the
 * engine's public surface or requiring it to be built first.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

import {
  EXECUTION_TASK_DESCRIPTORS,
  executionTaskPosition,
  executionTaskSlot,
} from './execution-task-descriptors';
import enTranslations from './i18n/locales/en/engine-database.json';

const HERE = dirname(fileURLToPath(import.meta.url));

const METADATA_PATH = join(
  HERE,
  '../../api/src/procedures/execution-task-metadata.ts',
);

const BPMN_PATHS = ['oracle.execution.bpmn', 'sqlserver.execution.bpmn'].map(
  (fileName) => join(HERE, '../../api/src/workflows', fileName),
);
const [ORACLE_BPMN_PATH] = BPMN_PATHS;

const LOCALES = ['ja', 'de', 'es', 'ko', 'zh-CN', 'zh-TW'] as const;

const SHORT_ID_TASKS = EXECUTION_TASK_DESCRIPTORS.filter((d) => d.shortId);

/** `{ name: '…', type: 'user' | 'async', …}` entries from the engine's table. */
function readEngineMetadata(): { name: string; type: string }[] {
  const source = readFileSync(METADATA_PATH, 'utf8');
  const body = source.slice(source.indexOf('EXECUTION_TASK_METADATA'));
  const entries: { name: string; type: string }[] = [];
  const pattern = /name:\s*'([A-Za-z0-9]+)',\s*\n\s*type:\s*'(user|async)'/g;
  let match = pattern.exec(body);
  while (match !== null) {
    entries.push({ name: match[1], type: match[2] });
    match = pattern.exec(body);
  }
  return entries;
}

/**
 * The labelled BPMN activities, read as source text for the same reason the
 * engine metadata is: the workflow is an engine-internal asset, and parsing the
 * attributes we care about keeps the check from needing a moddle parse.
 */
function readBpmnActivities(): IBpmnActivity[] {
  const source = BPMN_PATHS.map((path) => readFileSync(path, 'utf8')).join(
    '\n',
  );
  const activities: IBpmnActivity[] = [];
  const pattern = /<bpmn:(user|send|receive|service)Task\s([^>]*)>/g;
  let match = pattern.exec(source);
  while (match !== null) {
    const attributes = match[2];
    const labelKey = /mat:labelKey="([^"]+)"/.exec(attributes)?.[1];
    if (labelKey) {
      activities.push({
        id: /\bid="([^"]+)"/.exec(attributes)![1],
        isCompletion: match[1] === 'receive',
        taskName:
          /(?:implementation="|messageRef="Message_)mat-database:([A-Za-z0-9]+)/.exec(
            attributes,
          )?.[1],
        labelKey,
      });
    }
    match = pattern.exec(source);
  }
  return activities;
}

interface IBpmnActivity {
  readonly id: string;
  readonly isCompletion: boolean;
  readonly taskName?: string;
  readonly labelKey: string;
}

type TaskI18n = Record<string, unknown>;

function localeExecutionTask(locale: string): {
  user?: Record<string, unknown>;
  async?: Record<string, unknown>;
  stage?: Record<string, unknown>;
  position?: Record<string, unknown>;
  glossary?: Record<string, unknown>;
  tasks?: Record<string, TaskI18n>;
} {
  const path = join(HERE, `../locales/${locale}/engine-database.json`);
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as {
    executionTask?: {
      user?: Record<string, unknown>;
      async?: Record<string, unknown>;
      stage?: Record<string, unknown>;
      position?: Record<string, unknown>;
      glossary?: Record<string, unknown>;
      tasks?: Record<string, TaskI18n>;
    };
  };
  return parsed.executionTask ?? {};
}

function taskI18n(locale: string): Record<string, TaskI18n> {
  return localeExecutionTask(locale).tasks ?? {};
}

const EN_EXECUTION_TASK = (
  enTranslations as unknown as {
    executionTask: {
      user: Record<string, unknown>;
      async: Record<string, unknown>;
      stage: Record<string, unknown>;
      position: Record<string, unknown>;
      glossary: Record<string, unknown>;
      tasks: Record<string, TaskI18n>;
    };
  }
).executionTask;

const EN_TASKS = EN_EXECUTION_TASK.tasks;

/** The shared (non-per-task) keys the two task components actually render. */
const SHARED_KEYS = {
  user: [
    'completedMessage',
    'autoProceeded',
    'stateMissing',
    'dbaRunsThis',
    'proceedFailed',
    'lastAttemptFailed',
    'inputHeader',
  ],
  async: [
    'matRunsThis',
    'runningHeader',
    'runningMessage',
    'completedHeader',
    'completedMessage',
    'failedHeader',
    'failedNoMessage',
    'importStartedWarning',
    'recoveryHeader',
    'recoveryRetry',
    'recoveryRerunWave',
    'stateUnavailable',
    'stateUnavailableDetail',
    'status',
  ],
  /** Stage names, rendered by the caption line and the glossary's Stage column. */
  stage: [...new Set(EXECUTION_TASK_DESCRIPTORS.map(({ stage }) => stage))],
  /** The caption line under each task's headline. */
  position: ['stageStep', 'conditional', 'internalId'],
  glossary: [
    'title',
    'description',
    'scheme',
    'numbering',
    'columnId',
    'columnAction',
    'columnRunner',
    'columnStage',
    'columnAlwaysRuns',
    'runnerYou',
    'runnerMat',
    'conditionalYes',
    'conditionalNo',
  ],
} as const;

describe('execution task descriptors vs. engine metadata', () => {
  const metadata = readEngineMetadata();

  it('parses the engine metadata table', () => {
    // Sanity check on the regex itself: a silently-empty parse would make every
    // assertion below vacuously true.
    expect(metadata.length).toBe(34);
  });

  it('covers exactly the tasks the engine declares, in the same order', () => {
    expect(EXECUTION_TASK_DESCRIPTORS.map((d) => d.name)).toEqual(
      metadata.map((m) => m.name),
    );
  });

  it('agrees with the engine on user vs. async', () => {
    // A user task rendered as async loses its Proceed button, stranding the
    // migration; an async task rendered as user offers a Proceed that has no
    // procedure behind it.
    for (const descriptor of EXECUTION_TASK_DESCRIPTORS) {
      const engine = metadata.find((m) => m.name === descriptor.name);
      expect(engine, descriptor.name).toBeDefined();
      expect(engine?.type, descriptor.name).toBe(descriptor.type);
    }
  });

  it('never asks an async task for user input', () => {
    // Async tasks have no `proceed` procedure, so a decision on an async
    // descriptor would render a control that cannot submit.
    for (const descriptor of EXECUTION_TASK_DESCRIPTORS) {
      if (descriptor.type !== 'async') continue;
      expect(descriptor.decision, descriptor.name).toBeUndefined();
    }
  });

  it('builds the slot name the engine advertises', () => {
    expect(executionTaskSlot('ua1DbaQuiesce')).toBe(
      'mat-database:ua1DbaQuiesce',
    );
  });
});

describe('execution task position indicators', () => {
  it('gives each task with a short id a distinct one, naming its BPMN activity', () => {
    // The short id is the handle for cross-referencing BPMN element ids and
    // issue reports; two tasks sharing one, or one no element has, would send
    // a reader to the wrong step or to none.
    const bpmn = BPMN_PATHS.map((path) => readFileSync(path, 'utf8')).join(
      '\n',
    );
    const shortIds = SHORT_ID_TASKS.map((d) => d.shortId);
    expect(new Set(shortIds).size).toBe(shortIds.length);
    for (const shortId of shortIds) {
      expect(bpmn).toContain(`id="Activity_${shortId}"`);
    }
  });

  it('numbers each stage 1..n with no gaps or repeats', () => {
    // A gap here reproduces, inside the fix, exactly the defect it is fixing:
    // "Step 4 of 5" with no step 3 is precisely how the UA1/AA1 numbering came
    // to mislead.
    const byStage = new Map<string, number[]>();
    for (const { stage, stageStep } of EXECUTION_TASK_DESCRIPTORS) {
      if (stageStep === undefined) continue;
      const steps = byStage.get(stage) ?? [];
      steps.push(stageStep);
      byStage.set(stage, steps);
    }
    for (const [stage, steps] of byStage) {
      expect(
        [...steps].sort((a, b) => a - b),
        stage,
      ).toEqual(steps.map((_, i) => i + 1));
    }
  });

  it('reports a position within the stage total', () => {
    for (const descriptor of EXECUTION_TASK_DESCRIPTORS) {
      const position = executionTaskPosition(descriptor);
      if (!position) continue;
      expect(position.step, descriptor.name).toBeGreaterThanOrEqual(1);
      expect(position.step, descriptor.name).toBeLessThanOrEqual(
        position.total,
      );
    }
  });
});

describe('BPMN label keys', () => {
  const activities = readBpmnActivities();

  it('parses the workflow labelKeys', () => {
    // Sanity check on the regex: Oracle's 16 activities + 6 completion receive
    // tasks, and SQL Server's 23 activities + 6.
    expect(activities.length).toBe(51);
  });

  it('resolves every labelKey to a defined English string', () => {
    // An unresolved key falls back to the BPMN `name` in the UI, so this would
    // not throw at runtime — it would just quietly leave the board and the task
    // header in English for every non-English user.
    for (const { id, labelKey } of activities) {
      const path = labelKey.replace(/^engine-database:/, '');
      expect(path, id).not.toBe(labelKey);
      const value = path
        .split('.')
        .reduce<unknown>(
          (node, segment) =>
            node && typeof node === 'object'
              ? (node as Record<string, unknown>)[segment]
              : undefined,
          enTranslations as unknown,
        );
      expect(typeof value, `${id} → ${labelKey}`).toBe('string');
    }
  });

  it('points each task activity at its own header, or a header for the step it retries', () => {
    for (const descriptor of EXECUTION_TASK_DESCRIPTORS) {
      const runs = activities.filter(
        (activity) =>
          activity.taskName === descriptor.name && !activity.isCompletion,
      );
      expect(runs.length, descriptor.name).toBeGreaterThan(0);
      for (const activity of runs) {
        expect(activity.labelKey, activity.id).toMatch(
          new RegExp(
            `^engine-database:executionTask\\.tasks\\.${descriptor.name}\\.(header|stepHeaders\\.\\w+)$`,
          ),
        );
      }
    }
  });

  it('shows each async task as one card, named after the task', () => {
    // An async task is a send task and the receive task that waits for its
    // result. The send half completes as soon as the request is sent, so its
    // card read "completed" while the work itself had failed. The board shows
    // the receive half only, under the task's own name.
    const source = BPMN_PATHS.map((path) => readFileSync(path, 'utf8')).join(
      '\n',
    );
    for (const descriptor of EXECUTION_TASK_DESCRIPTORS) {
      if (descriptor.type !== 'async') continue;
      const halves = activities.filter(
        (activity) => activity.taskName === descriptor.name,
      );
      expect(
        halves.filter((activity) => activity.isCompletion).length,
        descriptor.name,
      ).toBeGreaterThan(0);
      for (const activity of halves) {
        if (activity.isCompletion) {
          expect(activity.labelKey, activity.id).toBe(
            `engine-database:executionTask.tasks.${descriptor.name}.header`,
          );
        } else {
          expect(
            new RegExp(
              `<bpmn:sendTask\\s+id="${activity.id}"[^>]*mat:boardHidden="true"`,
            ).test(source),
            activity.id,
          ).toBe(true);
        }
      }
    }
  });
});

// Stage 5-1: the board hides a wave's card for a Path none of its databases
// is on, from the BPMN's `mat:entityFilter`. It is written by hand, so it is
// held to the stages here, which say the same thing for the task pages.
describe('BPMN entity filters', () => {
  const source = readFileSync(ORACLE_BPMN_PATH, 'utf8');
  const attribute = (activityId: string, name: string) =>
    new RegExp(
      `<bpmn:(?:user|send|receive|service)Task\\s+id="${activityId}"[^>]*?${name}="([^"]+)"`,
    ).exec(source)?.[1];
  const PATH_B = 'recMigrationStrategy=oracle-data-pump-and-aws-dms';
  const PATH_A = 'recMigrationStrategy!=oracle-data-pump-and-aws-dms';

  it("scopes each task's cards to the Path its stage is for", () => {
    for (const descriptor of SHORT_ID_TASKS) {
      const expected =
        descriptor.stage === 'oraclePathA'
          ? [PATH_A, 'DataPump']
          : descriptor.stage === 'oraclePathB'
            ? [PATH_B, 'DataPump + DMS']
            : [undefined, undefined];
      const ids = [`Activity_${descriptor.shortId}`];
      if (descriptor.type === 'async')
        ids.push(`Activity_${descriptor.shortId}c`);
      for (const id of ids) {
        expect(
          [
            attribute(id, 'mat:entityFilter'),
            attribute(id, 'mat:entityFilterLabel'),
          ],
          id,
        ).toEqual(expected);
      }
    }
  });

  it('hides every roster count from the board', () => {
    const counts = [
      ...source.matchAll(
        /<bpmn:serviceTask\s+id="([^"]+)"[^>]*?implementation="mat-database:waveRosterSummary"/g,
      ),
    ].map((m) => m[1]);
    expect(counts.length).toBeGreaterThan(0);
    for (const id of counts) {
      expect(attribute(id, 'mat:boardHidden'), id).toBe('true');
    }
  });
});

describe('execution task i18n coverage', () => {
  it('defines exactly the shared keys the components render', () => {
    // Pinned rather than merely checked for presence: a key that survives here
    // after the component stops rendering it is a translated string nobody will
    // ever see, in seven files.
    expect(Object.keys(EN_EXECUTION_TASK.user).sort()).toEqual(
      [...SHARED_KEYS.user].sort(),
    );
    expect(Object.keys(EN_EXECUTION_TASK.async).sort()).toEqual(
      [...SHARED_KEYS.async].sort(),
    );
    expect(Object.keys(EN_EXECUTION_TASK.stage).sort()).toEqual(
      [...SHARED_KEYS.stage].sort(),
    );
    expect(Object.keys(EN_EXECUTION_TASK.position).sort()).toEqual(
      [...SHARED_KEYS.position].sort(),
    );
    expect(Object.keys(EN_EXECUTION_TASK.glossary).sort()).toEqual(
      [...SHARED_KEYS.glossary].sort(),
    );
  });

  it('names a stage string for every stage the table uses', () => {
    for (const descriptor of EXECUTION_TASK_DESCRIPTORS) {
      expect(
        EN_EXECUTION_TASK.stage[descriptor.stage],
        descriptor.stage,
      ).toBeTruthy();
    }
  });

  /**
   * The failure alert has to name the control that recovers a dead wave, because
   * nothing else does: the button on the platform's task board is labelled
   * "Re-run wave" (frontend `migrations.json` → `taskBoard.rerunWave`) with no
   * explanation of what it restarts or that a `failed` wave is even eligible.
   *
   * Asserted as a literal rather than read from the frontend's locale on
   * purpose — the engine is a pluggable pilet and should not reach across into
   * the platform's file layout to run its tests. The cost is that renaming the
   * button will not fail here, so the label is repeated in this comment for
   * whoever greps for it.
   */
  it('points a failed async task at the control that restarts the wave', () => {
    expect(EN_EXECUTION_TASK.async.recoveryRerunWave).toContain('Re-run wave');
    expect(EN_EXECUTION_TASK.async.recoveryRerunWave).toContain('Failed');
    // The retry path is the *first* failure's answer and must stay distinct from
    // it: proceeding through the preceding user task, not restarting the wave.
    expect(EN_EXECUTION_TASK.async.recoveryRetry).toContain('Proceed');
  });

  it('interpolates the caption line rather than hard-coding a count', () => {
    // "Step 3 of 5 in DataPump only" is only true while the placeholders are present;
    // a translation that dropped them would state a fixed position for every
    // task.
    expect(EN_EXECUTION_TASK.position.stageStep).toContain('{{step}}');
    expect(EN_EXECUTION_TASK.position.stageStep).toContain('{{total}}');
    expect(EN_EXECUTION_TASK.position.stageStep).toContain('{{stage}}');
    expect(EN_EXECUTION_TASK.position.internalId).toContain('{{id}}');
  });

  it('has an English header for every task', () => {
    for (const descriptor of EXECUTION_TASK_DESCRIPTORS) {
      expect(EN_TASKS[descriptor.name]?.header, descriptor.name).toBeTruthy();
    }
  });

  it.each([['en'], ...LOCALES.map((l) => [l])])(
    'leads every %s header with the action, not the internal id',
    (locale) => {
      // The defect this table exists to fix: a header of "UA1 — Quiesce the
      // source application" makes the headline an identifier that means nothing
      // to a first-time reader, and the id already appears in the caption.
      const tasks = locale === 'en' ? EN_TASKS : taskI18n(locale);
      for (const descriptor of SHORT_ID_TASKS) {
        const header = String(tasks[descriptor.name]?.header ?? '');
        expect(header, `${locale}/${descriptor.name}`).not.toMatch(
          new RegExp(`^${descriptor.shortId}\\b`, 'i'),
        );
      }
    },
  );

  it('has the decision labels each decision control renders', () => {
    for (const descriptor of EXECUTION_TASK_DESCRIPTORS) {
      const entry = EN_TASKS[descriptor.name] ?? {};
      if (descriptor.decision?.kind === 'checkbox') {
        expect(entry.decisionLabel, descriptor.name).toBeTruthy();
        expect(entry.decisionDescription, descriptor.name).toBeTruthy();
      }
      if (descriptor.decision?.kind === 'choice') {
        expect(entry.decisionPrimary, descriptor.name).toBeTruthy();
        expect(entry.decisionSecondary, descriptor.name).toBeTruthy();
      }
    }
  });

  it('defines no per-task keys the components or the BPMN never look up', () => {
    // Anything else is dead weight that reads like a translated string nobody
    // sees.
    const bpmnKeys = readBpmnActivities().map(({ labelKey }) =>
      labelKey.replace(/^engine-database:executionTask\.tasks\./, ''),
    );
    for (const [name, entry] of Object.entries(EN_TASKS)) {
      const descriptor = EXECUTION_TASK_DESCRIPTORS.find(
        (d) => d.name === name,
      );
      expect(descriptor, name).toBeDefined();
      const allowed = new Set(['header']);
      if (bpmnKeys.some((key) => key.startsWith(`${name}.stepHeaders.`))) {
        allowed.add('stepHeaders');
        expect(Object.keys(entry.stepHeaders as object).sort(), name).toEqual(
          bpmnKeys
            .filter((key) => key.startsWith(`${name}.stepHeaders.`))
            .map((key) => key.slice(`${name}.stepHeaders.`.length))
            .sort(),
        );
      }
      if (descriptor?.decision?.kind === 'checkbox') {
        allowed.add('decisionLabel').add('decisionDescription');
      }
      if (descriptor?.decision?.kind === 'choice') {
        allowed.add('decisionPrimary').add('decisionSecondary');
      }
      expect(Object.keys(entry).sort(), name).toEqual([...allowed].sort());
    }
  });

  it.each(LOCALES)('has the same keys in %s as in English', (locale) => {
    // Non-English locales are fetched at runtime from the engine, so a missing
    // key surfaces as a raw key string like
    // "executionTask.tasks.a2ImportToRds.header" on the task page.
    const block = localeExecutionTask(locale);
    expect(Object.keys(block.user ?? {}).sort(), locale).toEqual(
      [...SHARED_KEYS.user].sort(),
    );
    expect(Object.keys(block.async ?? {}).sort(), locale).toEqual(
      [...SHARED_KEYS.async].sort(),
    );
    expect(Object.keys(block.stage ?? {}).sort(), `${locale}/stage`).toEqual(
      [...SHARED_KEYS.stage].sort(),
    );
    expect(
      Object.keys(block.position ?? {}).sort(),
      `${locale}/position`,
    ).toEqual([...SHARED_KEYS.position].sort());
    expect(
      Object.keys(block.glossary ?? {}).sort(),
      `${locale}/glossary`,
    ).toEqual([...SHARED_KEYS.glossary].sort());
    expect(
      Object.keys(
        (block.async?.status as Record<string, unknown> | undefined) ?? {},
      ).sort(),
      `${locale}/status`,
    ).toEqual(['completed', 'failed', 'pending', 'running']);

    for (const placeholder of ['{{step}}', '{{total}}', '{{stage}}']) {
      expect(
        String(block.position?.stageStep ?? ''),
        `${locale}/position.stageStep`,
      ).toContain(placeholder);
    }
    expect(
      String(block.position?.internalId ?? ''),
      `${locale}/position.internalId`,
    ).toContain('{{id}}');

    const tasks = taskI18n(locale);
    expect(Object.keys(tasks).sort()).toEqual(Object.keys(EN_TASKS).sort());
    for (const [name, entry] of Object.entries(EN_TASKS)) {
      expect(
        Object.keys(tasks[name] ?? {}).sort(),
        `${locale}/${name}`,
      ).toEqual(Object.keys(entry).sort());
      if (entry.stepHeaders) {
        expect(
          Object.keys(tasks[name]?.stepHeaders as object).sort(),
          `${locale}/${name}.stepHeaders`,
        ).toEqual(Object.keys(entry.stepHeaders as object).sort());
      }
    }
  });
});

/** Every leaf key under an i18n block, dotted (`column.database`). */
function leafKeys(block: unknown, prefix = ''): string[] {
  if (typeof block !== 'object' || block === null) return [];
  return Object.entries(block as Record<string, unknown>)
    .flatMap(([key, value]) =>
      typeof value === 'object' && value !== null
        ? leafKeys(value, `${prefix}${key}.`)
        : [`${prefix}${key}`],
    )
    .sort();
}

/** The `executionTask.databases` keys WaveDatabaseTable and the Async Task
 * page's database table render. */
const DATABASE_KEYS = [
  'header',
  'description',
  'descriptionCompleted',
  'asyncHeader',
  ...[
    'database',
    'path',
    'mode',
    'status',
    'previous',
    'decision',
    'attempts',
    'elapsed',
    'message',
  ].map((k) => `column.${k}`),
  'path.A',
  'path.B',
  'path.mat-backs-up',
  'path.you-back-up',
  'path.other',
  'mode.hybrid',
  'mode.dba',
  ...[
    'applies',
    'applied',
    'retrying',
    'notOnPath',
    'notDue',
    'excluded',
    'excludedAt',
  ].map((k) => `status.${k}`),
  ...['pending', 'running', 'succeeded', 'failed', 'skipped'].map(
    (k) => `stepStatus.${k}`,
  ),
  ...['completed', 'retry', 'excluded', 'refresh', 'waive'].map(
    (k) => `decision.${k}`,
  ),
  'refreshNote',
  'refreshWaitNote',
  'decisionFor',
  'choose',
  'importStarted',
  ...[
    'header',
    'body',
    'leftBehindHeader',
    'targetLoaded',
    'cdcRunning',
    'sqlServerTargetLoaded',
    'sqlServerJobRunning',
    'reasonLabel',
    'reasonDescription',
    'confirm',
    'cancel',
  ].map((k) => `exclude.${k}`),
  ...['warningHeader', 'warning', 'endedHeader', 'ended'].map(
    (k) => `waveEmpty.${k}`,
  ),
].sort();

/** Placeholders each string must keep, or the database it names goes missing. */
const DATABASE_PLACEHOLDERS: Record<string, string> = {
  decisionFor: '{{db}}',
  refreshNote: '{{dbs}}',
  'exclude.header': '{{db}}',
  'exclude.body': '{{db}}',
  'status.retrying': '{{step}}',
  'status.excludedAt': '{{step}}',
};

function databasesBlock(locale: string): unknown {
  return executionTaskBlock(locale, 'databases');
}

function executionTaskBlock(
  locale: string,
  name: 'databases' | 'validation',
): unknown {
  const path = join(HERE, `../locales/${locale}/engine-database.json`);
  return (
    JSON.parse(readFileSync(path, 'utf8')) as {
      executionTask?: Record<string, unknown>;
    }
  ).executionTask?.[name];
}

/** The comparison results shown on UA3 and on the comparison's own page. */
const VALIDATION_KINDS = [
  'rowCount',
  'checksum',
  'checksumNotComputed',
  'sequenceMissing',
  'sequenceNotRestarted',
  'identity',
  'pk',
];
const VALIDATION_KEYS = [
  ...['result', 'name', 'detail'].map((k) => `column.${k}`),
  'none',
  ...['passed', 'unverified', 'failed'].map((k) => `verdict.${k}`),
  ...[...VALIDATION_KINDS, 'identityRecordMissing'].map((k) => `count.${k}`),
  ...VALIDATION_KINDS.map((k) => `kind.${k}`),
  ...[
    'sourceTarget',
    'sequenceMissing',
    'sequenceNotRestarted',
    'identityMissing',
    'identityKind',
    'identityNextTaken',
    'pkDuplicates',
    'pkUnread',
    'pkDisabled',
    'pkIndexInvalid',
  ].map((k) => `detail.${k}`),
  'matched',
  'detailsHeader',
  ...[
    'header',
    'sequencesNotRestarted',
    'identityNextTaken',
    'identityRecordMissing',
  ].map((k) => `hazards.${k}`),
  ...['header', 'body', 'more', 'confirm', 'cancel'].map((k) => `confirm.${k}`),
].sort();

const VALIDATION_PLACEHOLDERS: Record<string, string[]> = {
  'detail.sourceTarget': ['{{source}}', '{{target}}'],
  'detail.sequenceNotRestarted': ['{{source}}', '{{target}}'],
  'detail.identityKind': ['{{actual}}', '{{recorded}}'],
  'detail.identityNextTaken': ['{{next}}', '{{max}}'],
  'detail.pkDuplicates': ['{{count}}'],
  matched: ['{{tables}}', '{{sequences}}', '{{identity}}'],
  'hazards.sequencesNotRestarted': ['{{db}}', '{{names}}'],
  'hazards.identityNextTaken': ['{{db}}', '{{names}}'],
  'hazards.identityRecordMissing': ['{{db}}'],
  'confirm.header': ['{{db}}'],
  'confirm.body': [],
  'confirm.more': ['{{count}}'],
  ...Object.fromEntries(
    VALIDATION_KINDS.map((k) => [`count.${k}`, ['{{count}}']]),
  ),
};

const lookup = (block: unknown, dotted: string): unknown =>
  dotted
    .split('.')
    .reduce<unknown>(
      (node, key) => (node as Record<string, unknown> | undefined)?.[key],
      block,
    );

describe('execution task database table i18n', () => {
  const en = (EN_EXECUTION_TASK as unknown as { databases: unknown }).databases;

  it('defines exactly the keys the database tables render', () => {
    expect(leafKeys(en)).toEqual(DATABASE_KEYS);
  });

  it.each(['en', ...LOCALES])('keeps the placeholders in %s', (locale) => {
    const block = locale === 'en' ? en : databasesBlock(locale);
    for (const [key, placeholder] of Object.entries(DATABASE_PLACEHOLDERS)) {
      expect(String(lookup(block, key)), `${locale}/${key}`).toContain(
        placeholder,
      );
    }
  });

  it.each(LOCALES)(
    'has the same database table keys in %s as in English',
    (locale) => {
      expect(leafKeys(databasesBlock(locale))).toEqual(DATABASE_KEYS);
    },
  );
});

describe('execution task comparison result i18n', () => {
  const en = (EN_EXECUTION_TASK as unknown as { validation: unknown })
    .validation;

  it('defines exactly the keys the comparison results render', () => {
    expect(leafKeys(en)).toEqual(VALIDATION_KEYS);
  });

  it.each(LOCALES)(
    'has the same comparison keys in %s as in English',
    (locale) => {
      expect(leafKeys(executionTaskBlock(locale, 'validation'))).toEqual(
        VALIDATION_KEYS,
      );
    },
  );

  it.each(['en', ...LOCALES])('keeps the placeholders in %s', (locale) => {
    const block =
      locale === 'en' ? en : executionTaskBlock(locale, 'validation');
    for (const [key, placeholders] of Object.entries(VALIDATION_PLACEHOLDERS)) {
      for (const placeholder of placeholders) {
        expect(String(lookup(block, key)), `${locale}/${key}`).toContain(
          placeholder,
        );
      }
    }
  });
});
