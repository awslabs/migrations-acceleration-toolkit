/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * useBoardFilter — owns the task board's PropertyFilter state and derives the
 * set of task ids that pass the active filter. Card-level only; wave (swimlane)
 * visibility is handled separately by the board.
 */

import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PropertyFilterProps } from '@cloudscape-design/components';
import type { BoardTask, BoardTaskStatus } from './types';
import { TYPE_CATEGORY } from './types';
import {
  matchesFilterOperator,
  normalizeFilterValue,
} from '../../utils/filter-match';

const FILTERABLE_STATUSES: BoardTaskStatus[] = [
  'actionRequired',
  'inProgress',
  'backlog',
  'completed',
  'failed',
  'skipped',
];

function taskValueForProperty(task: BoardTask, propertyKey: string): string {
  switch (propertyKey) {
    case 'name':
      return task.name;
    case 'category':
      return TYPE_CATEGORY[task.elementType] ?? '';
    case 'engine':
      return task.engineName ?? '';
    case 'status':
      return task.status;
    default:
      return '';
  }
}

function matchesToken(
  task: BoardTask,
  token: PropertyFilterProps.Token,
): boolean {
  const { propertyKey, operator, value } = token;

  if (!propertyKey) {
    return normalizeFilterValue(task.name).includes(
      normalizeFilterValue(String(value)),
    );
  }

  return matchesFilterOperator(
    taskValueForProperty(task, propertyKey),
    operator,
    String(value),
  );
}

interface UseBoardFilterResult {
  query: PropertyFilterProps.Query;
  setQuery: (query: PropertyFilterProps.Query) => void;
  filteringProperties: PropertyFilterProps.FilteringProperty[];
  filteringOptions: PropertyFilterProps.FilteringOption[];
  filteredTaskIds: Set<string>;
  hasActiveFilter: boolean;
}

export function useBoardFilter(
  tasks: BoardTask[],
  showConditional: boolean,
): UseBoardFilterResult {
  const { t } = useTranslation('migrations');
  const [query, setQuery] = useState<PropertyFilterProps.Query>({
    tokens: [],
    operation: 'and',
  });

  const filteringProperties = useMemo<PropertyFilterProps.FilteringProperty[]>(
    () => [
      {
        key: 'name',
        propertyLabel: t('taskBoard.filter.name'),
        groupValuesLabel: t('taskBoard.filter.nameValues'),
        operators: [':', '!:', '=', '!='],
      },
      {
        key: 'category',
        propertyLabel: t('taskBoard.filter.category'),
        groupValuesLabel: t('taskBoard.filter.categoryValues'),
        operators: ['=', '!='],
      },
      {
        key: 'status',
        propertyLabel: t('taskBoard.filter.status'),
        groupValuesLabel: t('taskBoard.filter.statusValues'),
        operators: ['=', '!='],
      },
      {
        key: 'engine',
        propertyLabel: t('taskBoard.filter.engine'),
        groupValuesLabel: t('taskBoard.filter.engineValues'),
        operators: ['=', '!='],
      },
    ],
    [t],
  );

  const filteringOptions = useMemo<
    PropertyFilterProps.FilteringOption[]
  >(() => {
    const options: PropertyFilterProps.FilteringOption[] = [
      {
        propertyKey: 'category',
        value: 'automated',
        label: t('taskBoard.category.automated'),
      },
      {
        propertyKey: 'category',
        value: 'manual',
        label: t('taskBoard.category.manual'),
      },
      ...FILTERABLE_STATUSES.map((status) => ({
        propertyKey: 'status',
        value: status,
        label: t(`taskBoard.column.${status}`),
      })),
    ];

    const engines = new Set<string>();
    for (const task of tasks) {
      if (task.engineName) engines.add(task.engineName);
    }
    for (const engine of [...engines].sort()) {
      options.push({ propertyKey: 'engine', value: engine, label: engine });
    }

    return options;
  }, [tasks, t]);

  const filteredTaskIds = useMemo(() => {
    const matching = new Set<string>();
    const tokens = query.tokens ?? [];

    for (const task of tasks) {
      if (!showConditional && task.isConditional && task.status === 'backlog') {
        continue;
      }
      const passesTokens =
        tokens.length === 0 ||
        (query.operation === 'or'
          ? tokens.some((token) => matchesToken(task, token))
          : tokens.every((token) => matchesToken(task, token)));
      if (!passesTokens) continue;
      matching.add(task.id);
    }
    return matching;
  }, [tasks, query, showConditional]);

  const hasActiveFilter = (query.tokens ?? []).length > 0 || !showConditional;

  return {
    query,
    setQuery,
    filteringProperties,
    filteringOptions,
    filteredTaskIds,
    hasActiveFilter,
  };
}
