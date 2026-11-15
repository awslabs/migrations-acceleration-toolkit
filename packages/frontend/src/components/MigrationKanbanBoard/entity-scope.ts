/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { XmlTaskElement } from '../../utils/bpmn-xml-utils';
import type { BoardTask } from './types';

/**
 * How many of `entityIds` a `mat:entityFilter` selects: `field=value` or
 * `field!=value`, compared as strings against each entity's metadata. No
 * filter selects every entity.
 */
export function countFilteredEntities(
  entityIds: readonly string[],
  entityMetadata: Record<string, Record<string, unknown>>,
  filter?: string,
): number {
  if (!filter) return entityIds.length;
  const negate = filter.includes('!=');
  const [field, value] = filter.split(negate ? '!=' : '=');
  return entityIds.filter((id) => {
    const matches = String(entityMetadata[id]?.[field] ?? '') === value;
    return negate ? !matches : matches;
  }).length;
}

/**
 * Whether an entity excluded at `excludedAt` was already off the wave when
 * `card` started. A card that has not started counts no excluded entity; one
 * that started counts those excluded after it, since it acted on them. A card
 * run more than once is judged by its last run.
 */
function excludedBefore(excludedAt: string, card: BoardTask): boolean {
  if (!card.startedAt) return true;
  return Date.parse(excludedAt) < Date.parse(card.startedAt);
}

/**
 * A wave's cards with the entities each task is for: a task for none of them
 * is dropped while it has not run (the workflow's gateways route around it),
 * and every other card carries the count. A card that ran is kept whatever
 * its count, so the board never hides what happened. `excludedEntities` (id →
 * when excluded) leaves out of each card the entities excluded before it
 * started.
 */
export function applyEntityScope(
  cards: BoardTask[],
  entityIds: readonly string[],
  taskDefs: readonly XmlTaskElement[],
  entityMetadata: Record<string, Record<string, unknown>>,
  excludedEntities: Readonly<Record<string, string>> = {},
): BoardTask[] {
  const defById = new Map(taskDefs.map((def) => [def.id, def]));
  return cards.flatMap((card) => {
    const def = defById.get(card.elementId);
    const count = countFilteredEntities(
      entityIds.filter((id) => {
        const excludedAt = excludedEntities[id];
        return excludedAt === undefined || !excludedBefore(excludedAt, card);
      }),
      entityMetadata,
      def?.entityFilter,
    );
    const hasRun = card.status !== 'backlog' && card.status !== 'skipped';
    if (def?.entityFilter && count === 0 && !hasRun) return [];
    return [
      {
        ...card,
        entityCount: count,
        ...(def?.entityFilterLabel
          ? { entityScopeLabel: def.entityFilterLabel }
          : {}),
      },
    ];
  });
}
