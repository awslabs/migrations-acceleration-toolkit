/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import ColumnLayout from '@cloudscape-design/components/column-layout';
import Container from '@cloudscape-design/components/container';
import Header from '@cloudscape-design/components/header';
import Modal from '@cloudscape-design/components/modal';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Badge from '@cloudscape-design/components/badge';
import Tabs from '@cloudscape-design/components/tabs';

import type { IRevisionHistory } from '@mat/engine-database-api';
import AssessmentStatusIndicator from './AssessmentStatusIndicator';
import {
  RECOMMENDATION_COLUMNS,
  getAnnotationFieldKeys,
  getFieldGroupsForEngine,
  getFieldsForEngine,
  getKnownFieldKeysForEngine,
  getTabColumnsForEngine,
  parseBooleanFieldValue,
  type FieldDef,
  type FieldGroup,
  type InventoryRecord,
  type SourceEngine,
} from './inventory-fields';
import { useFieldTranslations } from './useFieldTranslations';
import FieldHistoryPopover from './FieldHistoryPopover';
import { getFieldHistoryBg } from './FieldHistoryPanel';

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Look up a FieldDef by key within the provided fields array */
function getFieldDef(
  key: keyof InventoryRecord,
  fields: FieldDef[],
): FieldDef | undefined {
  return fields.find((f) => f.key === key);
}

/** Format a raw value for display */
function formatValue(
  field: FieldDef,
  value: unknown,
  t: (key: string) => string,
): React.ReactNode {
  if (value === undefined || value === null || value === '') return '-';

  if (field.key === 'assessmentStatus') {
    return <AssessmentStatusIndicator status={String(value)} />;
  }

  if (field.key === 'assessmentErrorCode') {
    const code = String(value);
    return <Badge color="red">{code.replace(/_/g, ' ')}</Badge>;
  }

  if (field.type === 'boolean') {
    const parsed = parseBooleanFieldValue(value);
    if (parsed === true) return t('common.yes');
    if (parsed === false) return t('common.no');
    return String(value);
  }

  if (field.type === 'enum' && field.options) {
    const option = field.options.find((o) => o.value === value);
    return option ? option.label : String(value);
  }

  if (field.type === 'list') {
    if (Array.isArray(value)) {
      return value.length > 0 ? value.join(', ') : '-';
    }
    return String(value);
  }

  return String(value);
}

// ─── Read-only Group Renderer ────────────────────────────────────────────────

interface ReadOnlyFieldGroupSectionProps {
  group: FieldGroup;
  visibleFields: FieldDef[];
  record: InventoryRecord;
  revisionHistory?: IRevisionHistory;
  recordIndex?: number;
  dbIdentifier?: string;
}

/**
 * Renders a single Container section with a header and the fields
 * laid out in a ColumnLayout matching the group's column count,
 * displaying read-only label/value pairs.
 */
const ReadOnlyFieldGroupSection: React.FC<ReadOnlyFieldGroupSectionProps> = ({
  group,
  visibleFields,
  record,
  revisionHistory,
  recordIndex,
  dbIdentifier,
}) => {
  const { t } = useTranslation('engine-database');
  const { getLabel, getGroupTitle, getGroupDescription } =
    useFieldTranslations();

  if (visibleFields.length === 0) return null;

  const columns = group.columns ?? 1;

  const fieldElements = visibleFields.map((field) => {
    const bg = getFieldHistoryBg(
      revisionHistory,
      recordIndex ?? -1,
      field.key,
      dbIdentifier,
    );
    return (
      <div key={field.key}>
        <Box variant="awsui-key-label">
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
            }}
          >
            {getLabel(field)}
            {revisionHistory && recordIndex !== undefined && (
              <FieldHistoryPopover
                fieldKey={field.key}
                recordIndex={recordIndex}
                revisionHistory={revisionHistory}
                dbIdentifier={dbIdentifier}
              />
            )}
          </div>
        </Box>
        <div
          style={
            bg
              ? {
                  backgroundColor: bg,
                  borderRadius: '4px',
                  padding: '2px 6px',
                  display: 'inline-block',
                }
              : undefined
          }
        >
          {formatValue(field, record[field.key], t)}
        </div>
      </div>
    );
  });

  const content =
    columns > 1 ? (
      <ColumnLayout columns={columns}>{fieldElements}</ColumnLayout>
    ) : (
      <SpaceBetween size="m">{fieldElements}</SpaceBetween>
    );

  return (
    <Container
      header={
        <Header description={getGroupDescription(group)} variant="h2">
          {getGroupTitle(group)}
        </Header>
      }
    >
      {content}
    </Container>
  );
};

// ─── View Inventory Modal ────────────────────────────────────────────────────

export interface ViewInventoryModalProps {
  /** Whether the modal is visible */
  visible: boolean;
  /** The record to display (null when hidden) */
  record: InventoryRecord | null;
  /** Which field keys to display. Only these will be shown. */
  displayFields: (keyof InventoryRecord)[];
  /** Source database engine type — controls which tabs and fields are shown */
  sourceEngine?: SourceEngine;
  /** Modal header title override */
  header?: string;
  /** Called when the user dismisses the modal */
  onDismiss: () => void;
  /** Revision history for displaying edit indicators and field history popovers. */
  revisionHistory?: IRevisionHistory;
  /** Index of the record in the inventory list, used for revision history lookups. */
  recordIndex?: number;
}

const ViewInventoryModal: React.FC<ViewInventoryModalProps> = ({
  visible,
  record,
  displayFields,
  sourceEngine = 'oracle',
  header,
  onDismiss,
  revisionHistory,
  recordIndex,
}) => {
  const { t, i18n } = useTranslation('engine-database');

  const activeFields = useMemo(
    () => getFieldsForEngine(sourceEngine),
    [sourceEngine],
  );
  const activeFieldGroups = useMemo(
    () => getFieldGroupsForEngine(sourceEngine),
    [sourceEngine],
  );
  const activeTabColumns = useMemo(
    () => getTabColumnsForEngine(sourceEngine),
    [sourceEngine],
  );
  const activeKnownKeys = useMemo(
    () => getKnownFieldKeysForEngine(sourceEngine),
    [sourceEngine],
  );

  const displaySet = useMemo(
    () => new Set<string>(displayFields as string[]),
    [displayFields],
  );

  const annotationKeys = useMemo(
    () => (record ? getAnnotationFieldKeys([record], activeKnownKeys) : []),
    [record, activeKnownKeys],
  );

  const getGroupsForColumns = (columnKeys: readonly string[]) => {
    const colSet = new Set<string>(columnKeys);
    const result: { group: FieldGroup; fields: FieldDef[] }[] = [];
    for (const group of activeFieldGroups) {
      const fields = group.fields
        .filter(
          (key) => colSet.has(key as string) && displaySet.has(key as string),
        )
        .map((key) => getFieldDef(key, activeFields))
        .filter((f): f is FieldDef => f !== undefined);
      if (fields.length > 0) {
        result.push({ group, fields });
      }
    }
    return result;
  };

  const renderGroups = (groups: { group: FieldGroup; fields: FieldDef[] }[]) =>
    record ? (
      <SpaceBetween size="l">
        {groups.map(({ group, fields }) => (
          <ReadOnlyFieldGroupSection
            key={group.titleKey}
            group={group}
            visibleFields={fields}
            record={record}
            revisionHistory={revisionHistory}
            recordIndex={recordIndex}
            dbIdentifier={record?.dbIdentifier}
          />
        ))}
      </SpaceBetween>
    ) : null;

  const recGroups = getGroupsForColumns(RECOMMENDATION_COLUMNS);

  const tabs: { id: string; label: string; content: React.ReactNode }[] =
    Object.entries(activeTabColumns).map(([id, columns]) => ({
      id,
      label: t(`inventoryTable.tabs.${id}`),
      content: renderGroups(getGroupsForColumns(columns)),
    }));

  if (annotationKeys.length > 0 && record) {
    tabs.push({
      id: 'annotation-data',
      label: t('inventoryTable.tabs.annotationData'),
      content: (
        <Container
          header={
            <Header
              description={t('viewModal.annotationsDescription')}
              variant="h2"
            >
              {t('viewModal.annotations')}
            </Header>
          }
        >
          <ColumnLayout columns={2}>
            {annotationKeys.map((key) => {
              const bg = getFieldHistoryBg(
                revisionHistory,
                recordIndex ?? -1,
                key,
                record?.dbIdentifier,
              );
              return (
                <div key={key}>
                  <Box variant="awsui-key-label">
                    <div
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '4px',
                      }}
                    >
                      {key}
                      {revisionHistory && recordIndex !== undefined && (
                        <FieldHistoryPopover
                          fieldKey={key}
                          recordIndex={recordIndex}
                          revisionHistory={revisionHistory}
                          dbIdentifier={record?.dbIdentifier}
                        />
                      )}
                    </div>
                  </Box>
                  <div
                    style={
                      bg
                        ? {
                            backgroundColor: bg,
                            borderRadius: '4px',
                            padding: '2px 6px',
                            display: 'inline-block',
                          }
                        : undefined
                    }
                  >
                    {String((record as Record<string, unknown>)[key] ?? '-')}
                  </div>
                </div>
              );
            })}
          </ColumnLayout>
        </Container>
      ),
    });
  }

  if (recGroups.length > 0 && record?.assessmentStatus === 'success') {
    tabs.push({
      id: 'recommendations',
      label: t('editModal.tabs.recommendations'),
      content: renderGroups(recGroups),
    });
  }

  return (
    <Modal
      visible={visible}
      onDismiss={onDismiss}
      header={`${header ?? t('viewModal.defaultHeader')}${record?.dbIdentifier ? ` — ${record.dbIdentifier}` : ''}`}
      size="max"
      footer={
        <Box float="right">
          <Button variant="primary" onClick={onDismiss}>
            {t('common.close')}
          </Button>
        </Box>
      }
    >
      {record && <Tabs key={i18n.language} tabs={tabs} />}
    </Modal>
  );
};

export default ViewInventoryModal;
