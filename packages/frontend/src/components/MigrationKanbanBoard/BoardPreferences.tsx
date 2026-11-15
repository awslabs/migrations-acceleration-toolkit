/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * BoardPreferences — Cloudscape CollectionPreferences trigger (cog icon) for the
 * task board. Column visibility uses the native visibleContent preference;
 * board-specific view options live in the custom preference slot.
 */

import {
  CollectionPreferences,
  SpaceBetween,
  Toggle,
} from '@cloudscape-design/components';
import { useTranslation } from 'react-i18next';
import { BOARD_COLUMNS } from './types';
import type { BoardColumnId, BoardViewPreferences } from './types';

interface BoardPreferencesProps {
  preferences: BoardViewPreferences;
  columnLabels: Record<BoardColumnId, string>;
  onConfirm: (next: BoardViewPreferences) => void;
}

interface CustomToggles {
  showConditional: boolean;
  openInSidePanel: boolean;
}

export function BoardPreferences({
  preferences,
  columnLabels,
  onConfirm,
}: BoardPreferencesProps) {
  const { t } = useTranslation('migrations');

  return (
    <CollectionPreferences
      preferences={{
        visibleContent: preferences.visibleColumns,
        custom: {
          showConditional: preferences.showConditional,
          openInSidePanel: preferences.openInSidePanel,
        },
      }}
      onConfirm={({ detail }) => {
        const custom = detail.custom as CustomToggles;
        onConfirm({
          showConditional: custom.showConditional,
          openInSidePanel: custom.openInSidePanel,
          visibleColumns: (detail.visibleContent ?? []) as BoardColumnId[],
        });
      }}
      visibleContentPreference={{
        title: t('taskBoard.prefs.columnsHeading'),
        options: [
          {
            label: t('taskBoard.prefs.columnsGroup'),
            options: BOARD_COLUMNS.map((col) => ({
              id: col.id,
              label: columnLabels[col.id],
            })),
          },
        ],
      }}
      customPreference={(value: CustomToggles, setValue) => (
        <SpaceBetween size="s">
          <Toggle
            checked={value.showConditional}
            onChange={({ detail }) =>
              setValue({ ...value, showConditional: detail.checked })
            }
          >
            {t('taskBoard.showConditional')}
          </Toggle>
          <Toggle
            checked={value.openInSidePanel}
            onChange={({ detail }) =>
              setValue({ ...value, openInSidePanel: detail.checked })
            }
          >
            {t('taskBoard.openInSidePanel')}
          </Toggle>
        </SpaceBetween>
      )}
    />
  );
}
