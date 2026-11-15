/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { Alert, Box, Header, Spinner } from '@cloudscape-design/components';
import {
  Board,
  BoardItem,
  type BoardProps,
} from '@cloudscape-design/board-components';
import { type ReactNode, useMemo, useState } from 'react';
import { useQueries } from '@tanstack/react-query';

import { useBackend } from '../../hooks/useBackend';
import { MetricChart } from '../MetricChart';
import { MetricTable } from '../MetricChart/MetricTable';
import {
  bucketAxis,
  scopeWidget,
  widgetSpan,
  type Dashboard,
  type DashboardWidget,
  type TimeRange,
} from '../../routes/dashboards.helpers';
import { groupDimensionNames } from '../../routes/metric-builder.helpers';

// board-components ships no default i18n, so these required strings are supplied
// explicitly.
const BOARD_I18N = {
  liveAnnouncementDndStarted: () => '',
  liveAnnouncementDndItemReordered: () => '',
  liveAnnouncementDndItemResized: () => '',
  liveAnnouncementDndItemInserted: () => '',
  liveAnnouncementDndCommitted: () => '',
  liveAnnouncementDndDiscarded: () => '',
  liveAnnouncementItemRemoved: () => '',
  navigationAriaLabel: 'Dashboard widgets',
  navigationAriaDescription: '',
  navigationItemAriaLabel: (
    item: { data?: { widget?: { title?: string } } } | null,
  ) => item?.data?.widget?.title ?? 'Widget',
};

const BOARD_ITEM_I18N = {
  dragHandleAriaLabel: 'Drag handle',
  dragHandleAriaDescription: '',
  resizeHandleAriaLabel: 'Resize handle',
  resizeHandleAriaDescription: '',
};

interface BoardItemData {
  widget: DashboardWidget;
}

type DashboardBoardItem = BoardProps.Item<BoardItemData>;

function toBoardItems(dashboard: Dashboard): DashboardBoardItem[] {
  return dashboard.widgets.map((widget, index) => {
    const { columnSpan, rowSpan } = widgetSpan(widget);
    return { id: String(index), columnSpan, rowSpan, data: { widget } };
  });
}

// The widgets carried by the board items in their current order, with the board's
// resized spans folded back into each widget's width/height. Vertical position is
// left to the board's auto-flow, so `x`/`y` are not persisted.
function boardItemsToWidgets(
  items: readonly DashboardBoardItem[],
): DashboardWidget[] {
  return items.map(({ columnSpan, rowSpan, data }) => ({
    ...data.widget,
    width: columnSpan,
    height: rowSpan,
  }));
}

/**
 * Renders a dashboard: applies its scope (and an optional timescale `override`)
 * to each widget and fans out one `getMetricData` query per widget onto a
 * drag/resizable board.
 *
 * Read-only by default (drag/resize is in-session only). When `onWidgetsChange`
 * is supplied the board is editable: reorder/resize are reported back with the
 * updated widgets, and `renderItemSettings` can add a per-widget actions menu.
 */
export function DashboardView({
  dashboard,
  override,
  onWidgetsChange,
  renderItemSettings,
}: {
  dashboard: Dashboard;
  override?: TimeRange;
  onWidgetsChange?: (widgets: DashboardWidget[]) => void;
  renderItemSettings?: (widgetIndex: number) => ReactNode;
}) {
  const api = useBackend();

  // Board layout is stateful so drag/resize persists in-session; re-seeded
  // whenever the dashboard content changes (add/remove/edit/reorder from a
  // parent), keyed by a signature of the widgets.
  const [boardItems, setBoardItems] = useState<DashboardBoardItem[]>(() =>
    toBoardItems(dashboard),
  );
  const seedKey = useMemo(
    () => `${dashboard.name}:${JSON.stringify(dashboard.widgets)}`,
    [dashboard],
  );
  const [seenKey, setSeenKey] = useState(seedKey);
  if (seedKey !== seenKey) {
    setBoardItems(toBoardItems(dashboard));
    setSeenKey(seedKey);
  }

  // Scope and query each widget in board order so results align with the items
  // the board renders, independent of the dashboard's own widget order.
  const scoped = useMemo(
    () =>
      boardItems.map((item) =>
        scopeWidget(dashboard, item.data.widget, override),
      ),
    [boardItems, dashboard, override],
  );

  const results = useQueries({
    queries: scoped.map((widget) => ({
      // The helper types `metrics` loosely (decoupled from backend types); the
      // shape is correct at runtime and the backend re-validates it via Zod.
      ...api.resources.getMetricData.queryOptions({ widget: widget as never }),
    })),
  });

  const byId = useMemo(
    () =>
      new Map(
        boardItems.map((item, position) => [
          item.id,
          { scoped: scoped[position], result: results[position], position },
        ]),
      ),
    [boardItems, scoped, results],
  );

  return (
    <Board<BoardItemData>
      items={boardItems}
      renderItem={(item) => {
        const { widget } = item.data;
        const entry = byId.get(item.id);
        const result = entry?.result;
        // Use the scoped widget's resolved range (includes any override) so a
        // timeSeries chart spans the full requested window.
        const scopedWgt = entry?.scoped;
        const xDomain =
          scopedWgt?.view === 'timeSeries' && scopedWgt.timeRange
            ? bucketAxis(scopedWgt.timeRange)
            : undefined;
        return (
          <BoardItem
            header={
              <Header>
                {widget.title ?? `Widget ${(entry?.position ?? 0) + 1}`}
              </Header>
            }
            settings={
              entry !== undefined
                ? renderItemSettings?.(entry.position)
                : undefined
            }
            i18nStrings={BOARD_ITEM_I18N}
          >
            {result?.isPending ? (
              <Box textAlign="center" padding="l">
                <Spinner />
              </Box>
            ) : result?.isError ? (
              <Alert type="error">
                {result.error instanceof Error
                  ? result.error.message
                  : 'Failed to load widget'}
              </Alert>
            ) : widget.view === 'table' ? (
              <MetricTable
                series={result?.data?.series ?? []}
                dimensionNames={groupDimensionNames(widget)}
              />
            ) : (
              <MetricChart
                view={widget.view}
                series={result?.data?.series ?? []}
                xDomain={xDomain}
                fitHeight
              />
            )}
          </BoardItem>
        );
      }}
      onItemsChange={({ detail }) => {
        const items = detail.items as DashboardBoardItem[];
        setBoardItems(items);
        onWidgetsChange?.(boardItemsToWidgets(items));
      }}
      i18nStrings={BOARD_I18N}
      empty={<Box textAlign="center">No widgets</Box>}
    />
  );
}
