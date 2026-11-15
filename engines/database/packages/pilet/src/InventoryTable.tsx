/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Shared read-only inventory table component used by Discovery and ReviewInventory.
 * Renders inventory data in a multi-tab format with a shared header.
 */
import React from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import Table from '@cloudscape-design/components/table';
import Tabs from '@cloudscape-design/components/tabs';
import Header from '@cloudscape-design/components/header';
import HelpPanel from '@cloudscape-design/components/help-panel';
import Box from '@cloudscape-design/components/box';
import Badge from '@cloudscape-design/components/badge';
import Button from '@cloudscape-design/components/button';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Popover from '@cloudscape-design/components/popover';
import Icon from '@cloudscape-design/components/icon';
import type { IRevisionHistory } from '@mat/engine-database-api';
import { useEngineDatabaseApi } from './api-client';
import {
  FIELDS,
  VISIBLE_COLUMNS,
  SQLSERVER_FIELDS,
  getAnnotationFieldKeys,
  getKnownFieldKeysForEngine,
  getTabColumnsForEngine,
  detectSourceEngine,
  type InventoryRecord,
  type FieldDef,
  type SourceEngine,
} from './inventory-fields';
import {
  FieldHistoryPanel,
  wrapCellWithHistory,
  useFieldHistorySelection,
  type OnFieldClickFn,
  type OnResolveConflictFn,
} from './FieldHistoryPanel';

export interface InventoryTableProps {
  /** Table title */
  title: string;
  /** Description shown under the title */
  description?: string;
  /** Inventory records to display */
  records: InventoryRecord[];
  /** Whether the table data is loading */
  loading?: boolean;
  /** Actions to render in the header (buttons etc.) */
  headerActions?: React.ReactNode;
  /** Empty state content when no records */
  emptyContent?: React.ReactNode;
  /** Callback when edit is clicked on a row. If omitted, no edit column is shown. */
  onEditRecord?: (index: number) => void;
  /** Columns to display. Defaults to VISIBLE_COLUMNS. */
  visibleColumns?: (keyof InventoryRecord)[];
  /** Revision history for displaying edit indicators and field history popovers. */
  revisionHistory?: IRevisionHistory;
  /** Callback for resolving field conflicts. */
  onResolveConflict?: OnResolveConflictFn;
  /**
   * Source engine to use for column/tab selection when there are no records yet
   * (e.g. the empty discovery page). Once records exist the engine is detected
   * from the data instead. Defaults to Oracle when both are absent.
   */
  engineOverride?: SourceEngine;
  /**
   * Shows the platform's info drawer with the given content. Supplied by the
   * shell through the task's extension params; when it is absent (an older
   * shell) the tab info icons are left off rather than rendered dead.
   */
  openHelpPanel?: (content: React.ReactNode) => void;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Column header that shows an info tooltip with the field's purpose. Clicking
 * the info icon opens a popover. The description text matches the "Purpose"
 * column of the downloadable field-description file (both come from the
 * engine's field docs).
 */
export const HeaderWithTooltip: React.FC<{
  label: string;
  description?: string;
}> = ({ label, description }) => {
  if (!description) return <>{label}</>;
  return (
    <span>
      {label}{' '}
      <Popover
        header={label}
        size="medium"
        position="top"
        triggerType="custom"
        dismissButton={false}
        renderWithPortal
        content={description}
      >
        <span
          role="button"
          tabIndex={0}
          aria-label={description}
          style={{
            cursor: 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            verticalAlign: 'middle',
          }}
        >
          <Icon name="status-info" size="small" />
        </span>
      </Popover>
    </span>
  );
};

/**
 * A tab title with an info icon that opens that tab's help in the platform's
 * info drawer.
 *
 * The icon is a plain span rather than a Button because it sits inside the tab's
 * own trigger, and nesting a button in a button is invalid markup. Selecting the
 * tab is left to bubble up; only the panel is opened here.
 */
const TabLabelWithInfo: React.FC<{
  label: string;
  ariaLabel: string;
  onOpenHelp: () => void;
}> = ({ label, ariaLabel, onOpenHelp }) => (
  <SpaceBetween direction="horizontal" size="xxs">
    <span>{label}</span>
    <span
      role="button"
      tabIndex={-1}
      aria-label={ariaLabel}
      onClick={onOpenHelp}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onOpenHelp();
        }
      }}
      style={{ cursor: 'pointer' }}
    >
      <Icon name="status-info" variant="link" size="small" />
    </span>
  </SpaceBetween>
);

function buildActionColumn(
  records: InventoryRecord[],
  onEditRecord: (index: number) => void,
  t: (key: string) => string,
) {
  return {
    id: 'actions',
    header: t('common.actions'),
    cell: (item: InventoryRecord) => {
      const idx = records.indexOf(item);
      return (
        <Button
          iconName="edit"
          variant="icon"
          onClick={() => onEditRecord(idx)}
          ariaLabel={t('common.editRecordAriaLabel')}
        />
      );
    },
  };
}

function buildDbIdentifierColumn(
  t: (key: string) => string,
  records: InventoryRecord[],
  revisionHistory: IRevisionHistory | undefined,
  onFieldClick: OnFieldClickFn | undefined,
  fields: FieldDef[],
  descriptions: Record<string, string>,
) {
  const field = fields.find((f) => f.key === 'dbIdentifier')!;
  return {
    id: 'dbIdentifier',
    header: (
      <HeaderWithTooltip
        label={t(field.labelKey)}
        description={descriptions.dbIdentifier}
      />
    ),
    cell: (item: InventoryRecord) => {
      const idx = records.indexOf(item);
      const content = item.dbIdentifier || '-';
      return wrapCellWithHistory(
        content,
        'dbIdentifier',
        idx,
        revisionHistory,
        onFieldClick,
      );
    },
  };
}

function buildFieldColumn(
  key: keyof InventoryRecord,
  field: FieldDef,
  t: (key: string) => string,
  records: InventoryRecord[],
  revisionHistory: IRevisionHistory | undefined,
  onFieldClick: OnFieldClickFn | undefined,
  description?: string,
) {
  return {
    id: key as string,
    header: (
      <HeaderWithTooltip label={t(field.labelKey)} description={description} />
    ),
    cell: (item: InventoryRecord) => {
      const idx = records.indexOf(item);
      const val = item[key];
      let content: React.ReactNode;
      if (val == null) {
        content = '-';
      } else if (key === 'tags') {
        const tagArr = Array.isArray(val)
          ? (val as string[])
          : typeof val === 'string'
            ? val
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean)
            : [];
        if (tagArr.length === 0) {
          content = '-';
        } else {
          content = (
            <SpaceBetween direction="horizontal" size="xxs">
              {tagArr.map((tag, tagIdx) => (
                <Badge key={tagIdx}>{tag}</Badge>
              ))}
            </SpaceBetween>
          );
        }
      } else if (field.type === 'boolean') {
        content = val ? t('common.yes') : t('common.no');
      } else if (field.type === 'list') {
        content = Array.isArray(val)
          ? (val as string[]).join(', ') || t('common.none')
          : String(val);
      } else {
        content = typeof val === 'number' ? String(val) : (val as string);
      }
      return wrapCellWithHistory(
        content,
        key as string,
        idx,
        revisionHistory,
        onFieldClick,
      );
    },
  };
}

function buildFieldColumns(
  columns: (keyof InventoryRecord | string)[],
  visibleSet: Set<string>,
  t: (key: string) => string,
  records: InventoryRecord[],
  revisionHistory: IRevisionHistory | undefined,
  onFieldClick: OnFieldClickFn | undefined,
  fields: FieldDef[],
  descriptions: Record<string, string>,
) {
  return columns
    .filter((key) => visibleSet.has(key as string) && key !== 'dbIdentifier')
    .map((key) => {
      const field = fields.find((f) => f.key === key);
      if (!field) return null;
      return buildFieldColumn(
        key as keyof InventoryRecord,
        field,
        t,
        records,
        revisionHistory,
        onFieldClick,
        descriptions[key as string],
      );
    })
    .filter(Boolean) as ReturnType<typeof buildFieldColumn>[];
}

function buildAnnotationColumns(
  annotationKeys: string[],
  records: InventoryRecord[],
  revisionHistory: IRevisionHistory | undefined,
  onFieldClick: OnFieldClickFn | undefined,
) {
  return annotationKeys.map((key) => ({
    id: `annotation-${key}`,
    header: <HeaderWithTooltip label={key} />,
    cell: (item: InventoryRecord) => {
      const idx = records.indexOf(item);
      const val = (item as Record<string, unknown>)[key];
      const content = val != null ? String(val) : '-';
      return wrapCellWithHistory(
        content,
        key,
        idx,
        revisionHistory,
        onFieldClick,
      );
    },
  }));
}

// ─── Component ───────────────────────────────────────────────────────────────

const InventoryTable: React.FC<InventoryTableProps> = ({
  title,
  description,
  records,
  loading,
  headerActions,
  emptyContent,
  onEditRecord,
  visibleColumns = VISIBLE_COLUMNS,
  revisionHistory,
  onResolveConflict,
  engineOverride,
  openHelpPanel,
}) => {
  const { t, i18n } = useTranslation('engine-database');
  const api = useEngineDatabaseApi();
  const { historySelection, handleFieldClick, dismissHistory } =
    useFieldHistorySelection();

  const onFieldClick = revisionHistory ? handleFieldClick : undefined;

  // Prefer the engine detected from loaded records; before any records exist
  // fall back to the caller-supplied workflow engine so the empty page shows
  // the correct columns/tabs (defaulting to Oracle when neither is available).
  const sourceEngine = React.useMemo(
    () =>
      records.length > 0
        ? detectSourceEngine(records)
        : (engineOverride ?? 'oracle'),
    [records, engineOverride],
  );
  const activeFields = sourceEngine === 'sqlserver' ? SQLSERVER_FIELDS : FIELDS;

  // Per-field purpose text for the column-header tooltips. Sourced from the
  // engine so it matches the downloadable field-description file exactly.
  const fieldDocsQuery = useQuery({
    ...api.discovery.getFieldDocs.queryOptions({ engine: sourceEngine }),
    staleTime: Infinity,
  });
  const fieldDescriptions = fieldDocsQuery.data?.purposes ?? {};

  const annotationKeys = React.useMemo(
    () =>
      getAnnotationFieldKeys(records, getKnownFieldKeysForEngine(sourceEngine)),
    [records, sourceEngine],
  );

  const visibleSet = React.useMemo(
    () => new Set<string>(visibleColumns as string[]),
    [visibleColumns],
  );

  const emptyState = emptyContent || (
    <Box textAlign="center" color="inherit" padding="l">
      <Box variant="p" color="inherit">
        <b>{t('inventoryTable.noInventoryData')}</b>
      </Box>
    </Box>
  );

  const actionCol = onEditRecord
    ? [buildActionColumn(records, onEditRecord, t)]
    : [];
  const idCol = buildDbIdentifierColumn(
    t,
    records,
    revisionHistory,
    onFieldClick,
    activeFields,
    fieldDescriptions,
  );

  const makeTable = (extraColumns: ReturnType<typeof buildFieldColumns>) => (
    <Table
      loading={loading}
      loadingText={t('inventoryTable.loadingText')}
      columnDefinitions={[...actionCol, idCol, ...extraColumns]}
      items={records}
      empty={emptyState}
    />
  );

  // A tab's title carries an info icon when the shell has given us somewhere to
  // put the help; without that hook the title is just its text. `helpKey` names
  // both the title and its help text, so the two cannot drift apart.
  const tabLabel = (helpKey: string): React.ReactNode => {
    const label = t(`inventoryTable.tabs.${helpKey}`);
    if (!openHelpPanel) return label;
    return (
      <TabLabelWithInfo
        label={label}
        ariaLabel={t('inventoryTable.tabInfoAriaLabel', { name: label })}
        onOpenHelp={() =>
          openHelpPanel(
            <HelpPanel header={<h2>{label}</h2>}>
              <p>{t(`inventoryTable.tabHelp.${helpKey}.body`)}</p>
              <p>{t(`inventoryTable.tabHelp.${helpKey}.why`)}</p>
            </HelpPanel>,
          )
        }
      />
    );
  };

  const activeTabColumns = getTabColumnsForEngine(sourceEngine);
  const tabs = Object.entries(activeTabColumns).map(([id, columns]) => ({
    id,
    label: tabLabel(id),
    content: makeTable(
      buildFieldColumns(
        columns,
        visibleSet,
        t,
        records,
        revisionHistory,
        onFieldClick,
        activeFields,
        fieldDescriptions,
      ),
    ),
  }));

  if (annotationKeys.length > 0) {
    tabs.push({
      id: 'annotation-data',
      label: tabLabel('annotationData'),
      content: makeTable(
        buildAnnotationColumns(
          annotationKeys,
          records,
          revisionHistory,
          onFieldClick,
        ),
      ),
    });
  }

  return (
    <SpaceBetween size="xs">
      <Header variant="h2" description={description} actions={headerActions}>
        {title}
      </Header>
      {/*
       * Before any inventory exists the tabs and column headers describe
       * nothing — they read as a promise of data that is not there, and they
       * crowd out the upload/collect actions that are the only thing to do on
       * the page. So an empty inventory is a blank slate: the empty state
       * alone, with the tabs and columns arriving with the data they describe.
       * The table is kept (rather than the empty state rendered bare) for its
       * frame and its loading state.
       */}
      {records.length > 0 ? (
        <Tabs key={i18n.language} tabs={tabs} />
      ) : (
        <Table
          loading={loading}
          loadingText={t('inventoryTable.loadingText')}
          columnDefinitions={[]}
          items={[]}
          empty={emptyState}
        />
      )}
      {revisionHistory && (
        <FieldHistoryPanel
          selection={historySelection}
          revisionHistory={revisionHistory}
          onDismiss={dismissHistory}
          onResolveConflict={onResolveConflict}
        />
      )}
    </SpaceBetween>
  );
};

export default InventoryTable;
