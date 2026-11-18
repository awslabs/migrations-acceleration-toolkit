/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { useState, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import Alert from '@cloudscape-design/components/alert';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import ColumnLayout from '@cloudscape-design/components/column-layout';
import Container from '@cloudscape-design/components/container';
import FormField from '@cloudscape-design/components/form-field';
import Header from '@cloudscape-design/components/header';
import Input from '@cloudscape-design/components/input';
import Modal from '@cloudscape-design/components/modal';
import RadioGroup from '@cloudscape-design/components/radio-group';
import Select from '@cloudscape-design/components/select';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Tabs from '@cloudscape-design/components/tabs';
import TagEditor, {
  type TagEditorProps,
} from '@cloudscape-design/components/tag-editor';
import Textarea from '@cloudscape-design/components/textarea';

import type { IRevisionHistory } from '@mat/engine-database-api';
import { isTargetVpcCidr } from '@mat/engine-database-api/dist/schema/execution-settings.js';
import {
  COLLECTOR_ONLY_FIELDS,
  findTypedText,
  getAnnotationFieldKeys,
  getFieldGroupsForEngine,
  getFieldsForEngine,
  getKnownFieldKeysForEngine,
  getTabColumnsForEngine,
  isBooleanFieldValueTruthy,
  parseBooleanFieldValue,
  typedListTextOf,
  validateAnnotationFieldName,
  type FieldDef,
  type FieldGroup,
  type ITypedListText,
  type InventoryRecord,
  type SourceEngine,
} from './inventory-fields';
import { useFieldTranslations } from './useFieldTranslations';
import AwsRegionSelect from './AwsRegionSelect';
import FieldHistoryPopover from './FieldHistoryPopover';
import {
  getFieldHistoryBg,
  type OnResolveConflictFn,
} from './FieldHistoryPanel';

/** Local state entry for an annotation field in the Edit modal */
interface AnnotationFieldEntry {
  key: string;
  value: string;
  isNew: boolean;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Look up a FieldDef by key within the provided fields array */
function getFieldDef(
  key: keyof InventoryRecord,
  fields: FieldDef[],
): FieldDef | undefined {
  return fields.find((f) => f.key === key);
}

/** True when a non-blank Target VPC CIDR would be rejected by the API. */
function isInvalidTargetVpcCidr(value: unknown): boolean {
  const text = typeof value === 'string' ? value.trim() : '';
  return text !== '' && !isTargetVpcCidr(text);
}

/** Parse a string to a finite number, defaulting to 0. */
function parseNumericValue(raw: string): number {
  const num = Number(raw);
  return Number.isFinite(num) ? num : 0;
}

/**
 * The text a Cloudscape Input shows for a record value: blank for none, a
 * list's items joined by ", ", and anything else as a string.
 */
function toInputString(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (Array.isArray(value)) return value.join(', ');
  return String(value);
}

// ─── Tag Field ───────────────────────────────────────────────────────────────

const TagFieldInput: React.FC<{
  field: FieldDef;
  value: string[];
  onChange: (value: string[]) => void;
  revisionHistory?: IRevisionHistory;
  recordIndex?: number;
  dbIdentifier?: string;
  onResolveConflict?: OnResolveConflictFn;
}> = ({
  field,
  value,
  onChange,
  revisionHistory,
  recordIndex,
  dbIdentifier,
  onResolveConflict,
}) => {
  const { t } = useTranslation('engine-database');
  const { getLabel, getDescription } = useFieldTranslations();
  /** Parse a "key:value" or "key" string into a TagEditor tag */
  const parseTag = (s: string): TagEditorProps.Tag => {
    const idx = s.indexOf(':');
    if (idx >= 0) {
      return {
        key: s.slice(0, idx),
        value: s.slice(idx + 1),
        existing: true,
      };
    }
    return { key: s, value: '', existing: true };
  };

  /** Serialise a TagEditor tag to "key:value" or "key" */
  const serialiseTag = (tag: TagEditorProps.Tag): string =>
    tag.value ? `${tag.key}:${tag.value}` : tag.key;

  // Initialise local tags state from the parent value
  const [tags, setTags] = React.useState<TagEditorProps.Tag[]>(() =>
    value.map(parseTag),
  );

  // Sync from parent when the value prop changes externally
  React.useEffect(() => {
    // Only reset if the committed tags actually differ
    const currentSer = tags
      .filter((tag) => tag.key && !tag.markedForRemoval)
      .map(serialiseTag)
      .sort()
      .join(',');
    const parentSer = [...value].sort().join(',');
    if (currentSer !== parentSer) {
      setTags(value.map(parseTag));
    }
  }, [value]);

  const fieldLabel =
    revisionHistory && recordIndex !== undefined ? (
      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
        {getLabel(field)}
        <FieldHistoryPopover
          fieldKey={field.key}
          recordIndex={recordIndex}
          revisionHistory={revisionHistory}
          dbIdentifier={dbIdentifier}
          onResolveConflict={onResolveConflict}
        />
      </div>
    ) : (
      getLabel(field)
    );

  return (
    <FormField label={fieldLabel} description={getDescription(field)}>
      <TagEditor
        tags={tags}
        onChange={({ detail }) => {
          setTags([...detail.tags]);
          // Propagate committed (non-empty, non-removed) tags as string[]
          const committed = detail.tags
            .filter((tag) => tag.key && !tag.markedForRemoval)
            .map((tag) => (tag.value ? `${tag.key}:${tag.value}` : tag.key));
          onChange(committed);
        }}
        keysRequest={() => Promise.resolve([])}
        valuesRequest={() => Promise.resolve([])}
        i18nStrings={{
          keyPlaceholder: t('tagEditor.keyPlaceholder'),
          valuePlaceholder: t('tagEditor.valuePlaceholder'),
          addButton: t('tagEditor.addButton'),
          removeButton: t('tagEditor.removeButton'),
          undoButton: t('tagEditor.undoButton'),
          undoPrompt: t('tagEditor.undoPrompt'),
          loading: t('tagEditor.loading'),
          keyHeader: t('tagEditor.keyHeader'),
          valueHeader: t('tagEditor.valueHeader'),
          optional: t('tagEditor.optional'),
          keySuggestion: t('tagEditor.keySuggestion'),
          valueSuggestion: t('tagEditor.valueSuggestion'),
          emptyTags: t('tagEditor.emptyTags'),
          tagLimit: (availableTags) =>
            t('tagEditor.tagLimit', { count: availableTags }),
          tagLimitReached: (tagLimit) =>
            t('tagEditor.tagLimitReached', { count: tagLimit }),
          tagLimitExceeded: (tagLimit) =>
            t('tagEditor.tagLimitExceeded', { count: tagLimit }),
          enteredKeyLabel: (key) => t('tagEditor.enteredKeyLabel', { key }),
          enteredValueLabel: (val) =>
            t('tagEditor.enteredValueLabel', { value: val }),
        }}
      />
    </FormField>
  );
};

// ─── List Field ──────────────────────────────────────────────────────────────

const ListFieldInput: React.FC<{
  value: unknown;
  onChange: (value: string[]) => void;
  placeholder: string;
}> = ({ value, onChange, placeholder }) => {
  const [typed, setTyped] = useState<ITypedListText>();
  return (
    <Input
      value={findTypedText(typed, value) ?? toInputString(value)}
      onChange={({ detail }) => {
        const next = typedListTextOf(detail.value);
        setTyped(next);
        onChange(next.list);
      }}
      placeholder={placeholder}
    />
  );
};

// ─── Field Renderer ──────────────────────────────────────────────────────────

interface FieldInputProps {
  field: FieldDef;
  value: unknown;
  onChange: (value: unknown) => void;
  revisionHistory?: IRevisionHistory;
  recordIndex?: number;
  dbIdentifier?: string;
  onResolveConflict?: OnResolveConflictFn;
  /** When true, the input is rendered read-only/disabled (e.g. readReplicaCount when replicas not required). */
  disabled?: boolean;
}

/**
 * Renders the appropriate input control for a field based on its type.
 * Each control emits the native type directly:
 *   - boolean fields → true/false via RadioGroup
 *   - number fields  → number via Input (type="number")
 *   - list fields    → string[] via Input (comma-separated) or TagEditor
 *   - string fields  → string via Input
 */
const FieldInput: React.FC<FieldInputProps> = ({
  field,
  value,
  onChange,
  revisionHistory,
  recordIndex,
  dbIdentifier,
  onResolveConflict,
  disabled,
}) => {
  const { t } = useTranslation('engine-database');
  const { getLabel, getDescription } = useFieldTranslations();

  const bg = getFieldHistoryBg(
    revisionHistory,
    recordIndex ?? -1,
    field.key,
    dbIdentifier,
  );

  const fieldLabel =
    revisionHistory && recordIndex !== undefined ? (
      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
        {getLabel(field)}
        <FieldHistoryPopover
          fieldKey={field.key}
          recordIndex={recordIndex}
          revisionHistory={revisionHistory}
          dbIdentifier={dbIdentifier}
          onResolveConflict={onResolveConflict}
        />
      </div>
    ) : (
      getLabel(field)
    );

  const wrapInput = (node: React.ReactNode) =>
    bg ? (
      <div className={`field-history-bg-${bg.replace('#', '')}`}>
        <style>{`
          .field-history-bg-${bg.replace('#', '')} input,
          .field-history-bg-${bg.replace('#', '')} textarea {
            background-color: ${bg} !important;
          }
          .field-history-bg-${bg.replace('#', '')} [class*="radio"] {
            background-color: ${bg};
            border-radius: 4px;
            padding: 2px 4px;
          }
        `}</style>
        {node}
      </div>
    ) : (
      node
    );

  if (field.type === 'boolean') {
    const parsed = parseBooleanFieldValue(value);
    const radioValue = parsed === null ? null : parsed ? 'yes' : 'no';

    return (
      <FormField
        label={fieldLabel}
        description={getDescription(field)}
        data-testid={`field-${field.key}`}
      >
        {wrapInput(
          <RadioGroup
            items={[
              { label: t('common.yes'), value: 'yes' },
              { label: t('common.no'), value: 'no' },
            ]}
            value={radioValue}
            onChange={({ detail }) => onChange(detail.value === 'yes')}
          />,
        )}
      </FormField>
    );
  }

  // Target AWS Region renders as a live dropdown of DescribeRegions results
  // rather than free text, so users pick a usable region instead of typing a
  // typo or a not-enabled opt-in region.
  if (field.key === 'targetAWSRegion') {
    return (
      <AwsRegionSelect
        label={fieldLabel}
        description={getDescription(field)}
        value={value}
        onChange={onChange}
        wrapInput={wrapInput}
      />
    );
  }

  if (field.type === 'enum' && field.options) {
    const selectedOption = field.options.find((o) => o.value === value) ?? null;
    return (
      <FormField
        label={fieldLabel}
        description={getDescription(field)}
        data-testid={`field-${field.key}`}
      >
        {wrapInput(
          <Select
            selectedOption={selectedOption}
            options={field.options}
            placeholder={t('inventoryTable.selectPlaceholder')}
            onChange={({ detail }) =>
              onChange(detail.selectedOption?.value ?? undefined)
            }
          />,
        )}
      </FormField>
    );
  }

  // Render TagEditor for the tags field — works with string[]
  if (field.key === 'tags') {
    const arrValue = Array.isArray(value) ? value : [];
    return (
      <TagFieldInput
        field={field}
        value={arrValue}
        onChange={(v) => onChange(v)}
        revisionHistory={revisionHistory}
        recordIndex={recordIndex}
        dbIdentifier={dbIdentifier}
        onResolveConflict={onResolveConflict}
      />
    );
  }

  // For list fields, display as comma-separated string but store as string[]
  if (field.type === 'list') {
    return (
      <FormField
        label={fieldLabel}
        description={getDescription(field)}
        data-testid={`field-${field.key}`}
      >
        {wrapInput(
          <ListFieldInput
            value={value}
            onChange={onChange}
            placeholder={t('inventoryTable.commaSeparatedValues')}
          />,
        )}
      </FormField>
    );
  }

  if (field.type === 'number') {
    const displayValue = toInputString(value);
    return (
      <FormField
        label={fieldLabel}
        description={getDescription(field)}
        data-testid={`field-${field.key}`}
      >
        {wrapInput(
          <Input
            value={displayValue}
            onChange={({ detail }) => onChange(detail.value)}
            onBlur={() => onChange(parseNumericValue(displayValue))}
            type="number"
            disabled={disabled}
            placeholder={t('inventoryTable.enterField', {
              label: getLabel(field),
            })}
          />,
        )}
      </FormField>
    );
  }

  // String fields
  const displayValue = toInputString(value);
  return (
    <FormField
      label={fieldLabel}
      description={getDescription(field)}
      data-testid={`field-${field.key}`}
      errorText={
        field.key === 'targetVpcCidr' && isInvalidTargetVpcCidr(value)
          ? t('fields.targetVpcCidr.invalid')
          : undefined
      }
    >
      {wrapInput(
        <Input
          value={displayValue}
          onChange={({ detail }) => onChange(detail.value)}
          placeholder={t('inventoryTable.enterField', {
            label: getLabel(field),
          })}
        />,
      )}
    </FormField>
  );
};

// ─── Group Renderer ──────────────────────────────────────────────────────────

interface FieldGroupSectionProps {
  group: FieldGroup;
  visibleFields: FieldDef[];
  editValues: Partial<InventoryRecord>;
  onFieldChange: (key: string, value: unknown) => void;
  revisionHistory?: IRevisionHistory;
  recordIndex?: number;
  dbIdentifier?: string;
  onResolveConflict?: OnResolveConflictFn;
}

/**
 * Renders a single Container section with a header and the fields
 * laid out in a ColumnLayout matching the group's column count.
 */
const FieldGroupSection: React.FC<FieldGroupSectionProps> = ({
  group,
  visibleFields,
  editValues,
  onFieldChange,
  revisionHistory,
  recordIndex,
  dbIdentifier,
  onResolveConflict,
}) => {
  const { getGroupTitle, getGroupDescription } = useFieldTranslations();

  if (visibleFields.length === 0) return null;

  const columns = group.columns ?? 1;

  // The read-replica count input is disabled (and forced to 0) unless
  // "Require Read Replica" is set to Yes, mirroring the questionnaire rule.
  const isFieldDisabled = (field: FieldDef): boolean => {
    if (field.key !== 'readReplicaCount') return false;
    // The RadioGroup emits a real boolean, but a value seeded from persisted
    // CSV data can be the string 'true'/'1'; use the shared truthy helper so
    // the count stays enabled in that case too. Disabled unless required.
    return !isBooleanFieldValueTruthy(editValues.isReadReplicaRequired);
  };

  const content =
    columns > 1 ? (
      <ColumnLayout columns={columns}>
        {visibleFields.map((field) => (
          <FieldInput
            key={field.key}
            field={field}
            value={editValues[field.key as keyof InventoryRecord]}
            onChange={(val) => onFieldChange(field.key, val)}
            revisionHistory={revisionHistory}
            recordIndex={recordIndex}
            dbIdentifier={dbIdentifier}
            onResolveConflict={onResolveConflict}
            disabled={isFieldDisabled(field)}
          />
        ))}
      </ColumnLayout>
    ) : (
      <SpaceBetween size="m">
        {visibleFields.map((field) => (
          <FieldInput
            key={field.key}
            field={field}
            value={editValues[field.key as keyof InventoryRecord]}
            onChange={(val) => onFieldChange(field.key, val)}
            revisionHistory={revisionHistory}
            recordIndex={recordIndex}
            dbIdentifier={dbIdentifier}
            onResolveConflict={onResolveConflict}
            disabled={isFieldDisabled(field)}
          />
        ))}
      </SpaceBetween>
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

// ─── Edit Inventory Modal ────────────────────────────────────────────────────

export interface EditInventoryModalProps {
  /** Whether the modal is visible */
  visible: boolean;
  /** The record being edited (null when hidden) */
  record: InventoryRecord | null;
  /** Which field keys are editable. Only these will be shown. */
  editableFields: (keyof InventoryRecord)[];
  /**
   * Optional assessment output fields to show in a separate editable group
   * at the top of the modal (above inventory fields).
   */
  assessmentOutputFields?: (keyof InventoryRecord)[];
  /** Source database engine type — controls which tabs and fields are shown */
  sourceEngine?: SourceEngine;
  /** Modal header title override */
  header?: string;
  /** Called when the user dismisses the modal */
  onDismiss: () => void;
  /** Called when the user saves. Receives the updated record and mandatory comment. */
  onSave: (record: InventoryRecord, comment: string) => void;
  /** Whether a save operation is in progress */
  saving: boolean;
  /** Revision history for displaying field history popovers. */
  revisionHistory?: IRevisionHistory;
  /** Index of the record in the inventory list, used for revision history lookups. */
  recordIndex?: number;
  /** Callback for resolving field conflicts. */
  onResolveConflict?: OnResolveConflictFn;
  /** Why the engine refused the last save. Shown in the modal, which covers
   * the page while it is open. */
  saveError?: string | null;
}

const EditInventoryModal: React.FC<EditInventoryModalProps> = ({
  visible,
  record,
  editableFields: requestedEditableFields,
  assessmentOutputFields,
  sourceEngine = 'oracle',
  header,
  onDismiss,
  onSave,
  saving,
  revisionHistory,
  recordIndex,
  onResolveConflict,
  saveError,
}) => {
  // Collector-only fields are shown elsewhere but never offered for editing;
  // the original value is kept because the save starts from `record`.
  const editableFields = requestedEditableFields.filter(
    (key) => !COLLECTOR_ONLY_FIELDS.has(key as string),
  );
  const { t, i18n } = useTranslation('engine-database');
  // Seeded from the API record, updated by FieldInput components which emit
  // native types directly (boolean, number, string[], string).
  const [editValues, setEditValues] = useState<Partial<InventoryRecord>>({});

  // Comment field state and validation error
  const [comment, setComment] = useState('');
  const [commentError, setCommentError] = useState('');

  // Annotation field entries managed locally for add/remove/edit
  const [annotationFields, setAnnotationFields] = useState<
    AnnotationFieldEntry[]
  >([]);
  // Validation errors keyed by index in annotationFields
  const [annotationErrors, setAnnotationErrors] = useState<
    Record<number, string>
  >({});

  const activeFields = useMemo(
    () => getFieldsForEngine(sourceEngine),
    [sourceEngine],
  );

  const activeKnownKeys = useMemo(
    () => getKnownFieldKeysForEngine(sourceEngine),
    [sourceEngine],
  );

  // Seed edit values from the record whenever it changes — values are
  // already properly typed from the API, so we just spread them.
  useEffect(() => {
    if (record) {
      setEditValues({ ...record });
      // Initialize annotation field entries from the record's annotation keys
      const annKeys = getAnnotationFieldKeys([record], activeKnownKeys);
      setAnnotationFields(
        annKeys.map((key) => ({
          key,
          value: String((record as Record<string, unknown>)[key] ?? ''),
          isNew: false,
        })),
      );
      setAnnotationErrors({});
      setComment('');
      setCommentError('');
    }
  }, [record, activeKnownKeys]);

  const handleFieldChange = (key: string, value: unknown) => {
    setEditValues((prev) => {
      const next = { ...prev, [key]: value };
      // Keep readReplicaCount in step with the "Require Read Replica" toggle:
      // → No: force count to 0. → Yes: seed 1 when the count is unset/0.
      if (key === 'isReadReplicaRequired') {
        const required = isBooleanFieldValueTruthy(value);
        if (!required) {
          next.readReplicaCount = 0;
        } else {
          const current = Number(prev.readReplicaCount ?? 0);
          if (!Number.isFinite(current) || current < 1) {
            next.readReplicaCount = 1;
          }
        }
      }
      return next;
    });
  };

  const handleSave = () => {
    if (!record) return;

    // ── Validate comment ─────────────────────────────────────────────────
    if (!comment.trim()) {
      setCommentError(t('editModal.validation.commentRequired'));
      return;
    }
    setCommentError('');

    // ── Validate field values the API would reject ───────────────────────
    // The inline error is already showing; just refuse the round trip.
    if (isInvalidTargetVpcCidr(editValues.targetVpcCidr)) return;

    // ── Validate annotation field names ──────────────────────────────────
    const errors: Record<number, string> = {};
    annotationFields.forEach((entry, idx) => {
      const otherNames = new Set<string>(
        annotationFields.filter((_, i) => i !== idx).map((e) => e.key.trim()),
      );
      const error = validateAnnotationFieldName(
        entry.key,
        otherNames,
        activeKnownKeys,
      );
      if (error) {
        errors[idx] = error;
      }
    });
    setAnnotationErrors(errors);
    if (Object.keys(errors).length > 0) return;

    // ── Build the updated record ─────────────────────────────────────────
    // Start from the original record so non-editable properties are preserved.
    const updated: Record<string, unknown> = { ...record };

    // Overlay editable known-field edits, coercing strings to numbers where needed
    const allEditable = [...editableFields, ...(assessmentOutputFields ?? [])];
    for (const key of allEditable) {
      if (key in editValues) {
        const val = editValues[key as keyof InventoryRecord];
        updated[key] =
          getFieldDef(key, activeFields)?.type === 'number' &&
          typeof val === 'string'
            ? parseNumericValue(val)
            : val;
      }
    }

    // Remove all original annotation keys from the record
    const originalAnnKeys = getAnnotationFieldKeys([record], activeKnownKeys);
    for (const key of originalAnnKeys) {
      delete updated[key];
    }

    // Add back annotation fields from the current annotationFields state
    for (const entry of annotationFields) {
      const trimmedKey = entry.key.trim();
      if (trimmedKey) {
        updated[trimmedKey] = entry.value;
      }
    }

    onSave(updated as InventoryRecord, comment);
  };

  // Build the set of editable field keys for fast lookup (inventory fields only)
  const editableSet = useMemo(
    () => new Set<string>(editableFields as string[]),
    [editableFields],
  );

  // Build the set of assessment output field keys for fast lookup
  const assessmentOutputSet = useMemo(
    () => new Set<string>((assessmentOutputFields ?? []) as string[]),
    [assessmentOutputFields],
  );

  const activeFieldGroups = useMemo(
    () => getFieldGroupsForEngine(sourceEngine),
    [sourceEngine],
  );

  const activeTabColumns = useMemo(
    () => getTabColumnsForEngine(sourceEngine),
    [sourceEngine],
  );

  // Compute assessment output groups (shown at the top of the modal)
  const assessmentOutputGroups = useMemo(() => {
    if (!assessmentOutputFields || assessmentOutputFields.length === 0)
      return [];
    const result: { group: FieldGroup; fields: FieldDef[] }[] = [];
    for (const group of activeFieldGroups) {
      const fields = group.fields
        .filter((key) => assessmentOutputSet.has(key as string))
        .map((key) => getFieldDef(key, activeFields))
        .filter((f): f is FieldDef => f !== undefined);
      if (fields.length > 0) {
        result.push({ group, fields });
      }
    }
    return result;
  }, [
    assessmentOutputFields,
    assessmentOutputSet,
    activeFieldGroups,
    activeFields,
  ]);

  // Helper: get visible field groups for a set of column keys
  const getGroupsForColumns = (
    columnKeys: readonly string[],
    filterSet: Set<string>,
  ) => {
    const colSet = new Set<string>(columnKeys);
    const result: { group: FieldGroup; fields: FieldDef[] }[] = [];
    for (const group of activeFieldGroups) {
      const fields = group.fields
        .filter(
          (key) => colSet.has(key as string) && filterSet.has(key as string),
        )
        .map((key) => getFieldDef(key, activeFields))
        .filter((f): f is FieldDef => f !== undefined);
      if (fields.length > 0) {
        result.push({ group, fields });
      }
    }
    return result;
  };

  const renderGroups = (
    groups: { group: FieldGroup; fields: FieldDef[] }[],
  ) => (
    <SpaceBetween size="l">
      {groups.map(({ group, fields }) => (
        <FieldGroupSection
          key={group.titleKey}
          group={group}
          visibleFields={fields}
          editValues={editValues}
          onFieldChange={handleFieldChange}
          revisionHistory={revisionHistory}
          recordIndex={recordIndex}
          dbIdentifier={record?.dbIdentifier}
          onResolveConflict={onResolveConflict}
        />
      ))}
    </SpaceBetween>
  );

  const tabs: { id: string; label: string; content: React.ReactNode }[] =
    Object.entries(activeTabColumns).map(([id, columns]) => ({
      id,
      label: t(`inventoryTable.tabs.${id}`),
      content: renderGroups(getGroupsForColumns(columns, editableSet)),
    }));

  // Always render the Annotation Data tab (task 3.2)
  tabs.push({
    id: 'annotation-data',
    label: t('inventoryTable.tabs.annotationData'),
    content: (
      <Container
        header={
          <Header
            description={t('editModal.annotationsDescription')}
            variant="h2"
            actions={
              <Button
                iconName="add-plus"
                onClick={() =>
                  setAnnotationFields((prev) => [
                    ...prev,
                    { key: '', value: '', isNew: true },
                  ])
                }
              >
                {t('editModal.addAnnotationField')}
              </Button>
            }
          >
            {t('editModal.annotations')}
          </Header>
        }
      >
        {annotationFields.length === 0 ? (
          <Box textAlign="center" color="text-body-secondary" padding="l">
            {t('editModal.noAnnotationFields')}
          </Box>
        ) : (
          <SpaceBetween size="m">
            {annotationFields.map((entry, idx) => (
              <ColumnLayout key={idx} columns={3}>
                {entry.isNew ? (
                  <FormField
                    label={t('editModal.fieldName')}
                    errorText={
                      annotationErrors[idx]
                        ? t(annotationErrors[idx])
                        : undefined
                    }
                  >
                    <Input
                      value={entry.key}
                      placeholder={t('editModal.fieldNamePlaceholder')}
                      onChange={({ detail }) =>
                        setAnnotationFields((prev) =>
                          prev.map((e, i) =>
                            i === idx ? { ...e, key: detail.value } : e,
                          ),
                        )
                      }
                    />
                  </FormField>
                ) : (
                  <FormField
                    label={t('editModal.fieldName')}
                    errorText={
                      annotationErrors[idx]
                        ? t(annotationErrors[idx])
                        : undefined
                    }
                  >
                    <div
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '4px',
                      }}
                    >
                      <Box fontWeight="bold" padding={{ top: 'xs' }}>
                        {entry.key}
                      </Box>
                      {revisionHistory && recordIndex !== undefined && (
                        <FieldHistoryPopover
                          fieldKey={entry.key}
                          recordIndex={recordIndex}
                          revisionHistory={revisionHistory}
                          dbIdentifier={record?.dbIdentifier}
                          onResolveConflict={onResolveConflict}
                        />
                      )}
                    </div>
                  </FormField>
                )}
                <FormField label={t('editModal.fieldValue')}>
                  <Input
                    value={entry.value}
                    placeholder={t('editModal.fieldValuePlaceholder')}
                    onChange={({ detail }) =>
                      setAnnotationFields((prev) =>
                        prev.map((e, i) =>
                          i === idx ? { ...e, value: detail.value } : e,
                        ),
                      )
                    }
                  />
                </FormField>
                <Box padding={{ top: 'l' }}>
                  <Button
                    iconName="remove"
                    variant="icon"
                    ariaLabel={t('editModal.removeAnnotationField')}
                    onClick={() =>
                      setAnnotationFields((prev) =>
                        prev.filter((_, i) => i !== idx),
                      )
                    }
                  />
                </Box>
              </ColumnLayout>
            ))}
          </SpaceBetween>
        )}
      </Container>
    ),
  });

  if (assessmentOutputGroups.length > 0) {
    tabs.push({
      id: 'recommendations',
      label: t('editModal.tabs.recommendations'),
      content: (
        <SpaceBetween size="l" data-testid="edit-tab-recommendations">
          {assessmentOutputGroups.map(({ group, fields }) => (
            <FieldGroupSection
              key={`ao-${group.titleKey}`}
              group={group}
              visibleFields={fields}
              editValues={editValues}
              onFieldChange={handleFieldChange}
              revisionHistory={revisionHistory}
              recordIndex={recordIndex}
              dbIdentifier={record?.dbIdentifier}
              onResolveConflict={onResolveConflict}
            />
          ))}
        </SpaceBetween>
      ),
    });
  }

  return (
    <Modal
      visible={visible}
      onDismiss={onDismiss}
      header={`${header ?? t('editModal.defaultHeader')}${record?.dbIdentifier ? ` — ${record.dbIdentifier}` : ''}`}
      size="max"
      data-testid="edit-modal"
      footer={
        <SpaceBetween size="m">
          {saveError && (
            <Alert type="error" header={t('editModal.saveFailed')}>
              {saveError}
            </Alert>
          )}
          <FormField
            label={t('editModal.commentLabel')}
            description={t('editModal.commentDescription')}
            errorText={commentError || undefined}
          >
            <Textarea
              value={comment}
              onChange={({ detail }) => {
                setComment(detail.value);
                if (commentError && detail.value.trim()) {
                  setCommentError('');
                }
              }}
              placeholder={t('editModal.commentPlaceholder')}
              rows={2}
              data-testid="input-edit-comment"
            />
          </FormField>
          <Box float="right">
            <SpaceBetween direction="horizontal" size="xs">
              <Button
                variant="link"
                onClick={onDismiss}
                data-testid="btn-edit-cancel"
              >
                {t('common.cancel')}
              </Button>
              <Button
                variant="primary"
                onClick={handleSave}
                loading={saving}
                data-testid="btn-edit-save"
              >
                {t('common.save')}
              </Button>
            </SpaceBetween>
          </Box>
        </SpaceBetween>
      }
    >
      <Tabs key={i18n.language} tabs={tabs} />
    </Modal>
  );
};

export default EditInventoryModal;
