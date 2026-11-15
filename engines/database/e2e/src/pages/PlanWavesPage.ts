/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { expect, type Page } from '@playwright/test';

/** The wave plan as the platform actually holds it. */
export interface WavePlanState {
  /**
   * The migration's phase. Anything past `assessment` proves the platform's
   * assessment-completion listener has run — it sets `planning` in both of its
   * branches, including the one where everything was excluded and no wave plan
   * is created at all. Without that check, an empty expectation is satisfied by
   * the pre-listener state, where nothing has been populated yet.
   */
  phase?: string;
  /** Every entity on the migration (what wave planning may draw from). */
  entityIds: string[];
  /** Every entity assigned to a wave, across all waves. */
  plannedEntityIds: string[];
  waves: { name: string; status?: string; entityIds: string[] }[];
}

/**
 * The platform's "Plan waves" page — the first thing downstream of a finalized
 * assessment, and so where an excluded database must be shown to have left the
 * migration.
 *
 * The plan is read from the migration API, not scraped from the table. The
 * rendered rows cannot prove what is or isn't in the plan:
 *   - each wave's table paginates at 10 rows (`ENTITIES_PAGE_SIZE` in
 *     `plan-waves.tsx`), so anything past the first page is simply not in the
 *     DOM — an absence check would pass for an entity sitting on page 2;
 *   - the per-row `data-entity-id` lives on the drag handle, which is only
 *     rendered while a wave is still `planned`, so a started wave has no
 *     per-row ids at all.
 * Reading the API gives the complete list regardless of paging, wave status or
 * what happens to be on screen. `page.request` shares the browser context, so
 * the call carries the same session as the UI (needed in deployed mode).
 */
/**
 * Phases that mean the assessment-completion listener has finished populating
 * the migration. `planning` is what it sets; `startWave` then moves the
 * migration to `executing` (`migrations.ts` — "advance phase to executing if it
 * was in planning"), so pinning the poll to `planning` alone would make every
 * assertion after a wave has started wait out its full timeout and fail on a
 * plan that is perfectly correct.
 */
const PHASES_AFTER_ASSESSMENT = ['planning', 'executing'];

/** Shape a `getMigration` payload into {@link WavePlanState}. */
function toPlanState(migration: {
  phase?: string;
  entities?: { id: string }[];
  wavePlan?: {
    waves?: { name: string; status?: string; entityIds?: string[] }[];
  };
}): WavePlanState {
  const waves = migration.wavePlan?.waves ?? [];
  return {
    phase: migration.phase,
    entityIds: (migration.entities ?? []).map((e) => e.id),
    plannedEntityIds: waves.flatMap((w) => w.entityIds ?? []),
    waves: waves.map((w) => ({
      name: w.name,
      status: w.status,
      entityIds: w.entityIds ?? [],
    })),
  };
}

export class PlanWavesPage {
  constructor(private readonly page: Page) {}

  async goto(migrationId: string): Promise<void> {
    await this.page.goto(`/migrations/${migrationId}/plan-waves`, {
      waitUntil: 'domcontentloaded',
    });
    await expect(
      this.page.getByRole('heading', { name: /plan waves/i }).first(),
    ).toBeVisible({ timeout: 90_000 });
  }

  /**
   * The plan state as the backend holds it, or null when it could not be read.
   *
   * Used inside polls. An `expect` in a poll callback throws out of the
   * generator, and Playwright only retries when the *matcher* fails — not when
   * the callback throws — so one non-2xx blip while the assessment-completion
   * listener is still writing would abort the poll with its whole timeout
   * unspent. A failed read has to read as "not yet", which is what null does.
   */
  private async planStateOrNull(
    migrationId: string,
  ): Promise<WavePlanState | null> {
    try {
      const input = encodeURIComponent(JSON.stringify({ migrationId }));
      const response = await this.page.request.get(
        `/api/migrations.getMigration?input=${input}`,
      );
      if (!response.ok()) return null;
      // tRPC wraps the payload, and `getMigration` returns `{ migration }`.
      const migration = (await response.json())?.result?.data?.migration;
      if (!migration || migration.id !== migrationId) return null;
      return toPlanState(migration);
    } catch {
      return null;
    }
  }

  /**
   * The plan state, asserting the read succeeded. For direct use by a spec;
   * inside a poll use {@link planStateOrNull} instead.
   */
  async planState(migrationId: string): Promise<WavePlanState> {
    const input = encodeURIComponent(JSON.stringify({ migrationId }));
    const response = await this.page.request.get(
      `/api/migrations.getMigration?input=${input}`,
    );
    expect(
      response.ok(),
      `migrations.getMigration responded ${response.status()}`,
    ).toBeTruthy();
    const migration = (await response.json())?.result?.data?.migration;
    expect(
      migration?.id,
      `migrations.getMigration returned no migration for ${migrationId}`,
    ).toBe(migrationId);
    return toPlanState(migration);
  }

  /**
   * Assert exactly which databases wave planning was handed.
   *
   * Polled, because the wave plan is created by the platform's
   * assessment-completion listener a moment after the engine's submit callback
   * returns — a single read can land before it exists.
   *
   * `absent` is then checked against the state the poll settled on (not a fresh
   * read, which could differ), and against the migration's whole entity list as
   * well as the wave plan: an excluded database should not be on the migration
   * at all, which is a stronger claim than merely being unassigned.
   */
  async expectPlannedEntities(opts: {
    migrationId: string;
    expected: string[];
    absent?: string[];
  }): Promise<WavePlanState> {
    const { migrationId, expected, absent = [] } = opts;
    // Kept from inside the poll so the `absent` checks and the returned value
    // are the state that actually satisfied `expected`. Reading again after the
    // poll would assert against a state nothing had checked — the listener may
    // still be writing, or the plan may have been re-saved in between.
    //
    // Whether the listener has run is part of the compared value, not just the
    // ids: before it runs, `entities` and `wavePlan` are both empty, so an
    // `expected` of [] — every database excluded — would be satisfied by a
    // migration it had not touched yet and the `absent` checks would prove
    // nothing. The phase is the marker because the listener sets it in both of
    // its branches, including the one where no wave plan is created at all —
    // and any phase past `assessment` counts, so this keeps working once a wave
    // has started.
    let settled: WavePlanState | undefined;
    await expect
      .poll(
        async () => {
          // Null on a failed read, which cannot equal the expected object, so
          // the poll simply tries again rather than aborting.
          const state = await this.planStateOrNull(migrationId);
          if (!state) return null;
          settled = state;
          return {
            listenerDone: PHASES_AFTER_ASSESSMENT.includes(state.phase ?? ''),
            plannedEntityIds: state.plannedEntityIds.slice().sort(),
          };
        },
        { timeout: 120_000, intervals: [1000, 2000, 5000] },
      )
      .toEqual({
        listenerDone: true,
        plannedEntityIds: expected.slice().sort(),
      });

    const plan = settled!;
    for (const id of absent) {
      expect(
        plan.plannedEntityIds,
        `${id} was excluded on review but is assigned to a wave`,
      ).not.toContain(id);
      expect(
        plan.entityIds,
        `${id} was excluded on review but is still an entity on the migration`,
      ).not.toContain(id);
    }
    return plan;
  }

  /**
   * The entity count each wave's heading shows, in wave order.
   *
   * `plan-waves.tsx` renders that count from the full `entityIds` length, so
   * unlike the row table it is not paginated and is safe to read. Headings are
   * matched by their trailing `(n)` rather than by wave name: a name goes into
   * a locator as text the caller does not control, and `Wave 1` is a prefix of
   * `Wave 10`, so name matching resolves to several headings (a strict-mode
   * failure) or to the wrong one — before even considering names carrying
   * regex metacharacters, like `Wave 1 (pilot)`.
   */
  async renderedWaveEntityCounts(): Promise<number[]> {
    const texts = await this.page.getByRole('heading').allInnerTexts();
    return texts
      .map((text) => /\((\d+)\)\s*$/.exec(text.trim()))
      .filter((match): match is RegExpExecArray => match !== null)
      .map((match) => Number(match[1]));
  }

  /**
   * Assert the page *shows* each wave holding the given number of databases.
   *
   * The UI-level counterpart to {@link expectPlannedEntities}, which is what
   * proves membership; this only checks the page agrees with it.
   */
  async expectRenderedWaveCounts(counts: number[]): Promise<void> {
    await expect
      .poll(() => this.renderedWaveEntityCounts(), {
        timeout: 90_000,
        intervals: [500, 1000, 2000],
      })
      .toEqual(counts);
  }
}
