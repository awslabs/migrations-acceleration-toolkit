/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import SpaceBetween from '@cloudscape-design/components/space-between';

import type { IRevisionHistory } from '@mat/engine-database-api';
import {
  filterFieldHistory,
  getConflictValues,
  getEditSourceLabel,
  hasManualEdit,
  hasMultipleNonManualEdits,
  isManualEditOverridden,
} from './revision-history-utils';

// ─── Types ───────────────────────────────────────────────────────────────────

export interface FieldHistorySelection {
  fieldKey: string;
  recordIndex: number;
  dbIdentifier?: string;
  anchorEl: HTMLElement;
}

// ─── Styles ──────────────────────────────────────────────────────────────────

const POPOVER_STYLE: React.CSSProperties = {
  position: 'absolute',
  zIndex: 9999,
  background: '#fff',
  border: '1px solid #d5dbdb',
  borderRadius: '8px',
  boxShadow: '0 4px 20px rgba(0,0,0,0.15)',
  padding: '16px',
  maxWidth: '400px',
  minWidth: '250px',
};

/**
 * Callback for resolving a field conflict.
 * fieldKey: the field being resolved
 * recordIndex: the record index
 * resolvedValue: the value chosen by the user
 * dbIdentifier: optional db identifier for filtered views
 */
export type OnResolveConflictFn = (
  fieldKey: string,
  recordIndex: number,
  resolvedValue: unknown,
  dbIdentifier?: string,
) => void;

// ─── Shared History Content ──────────────────────────────────────────────────

export interface FieldHistoryContentProps {
  fieldKey: string;
  recordIndex: number;
  revisionHistory: IRevisionHistory;
  dbIdentifier?: string;
  onResolveConflict?: OnResolveConflictFn;
  onDismiss?: () => void;
}

/**
 * Shared content for field edit history display.
 * Used by both FieldHistoryPanel (portal popover in tables) and
 * FieldHistoryPopover (Cloudscape Popover in modals).
 */
export const FieldHistoryContent: React.FC<FieldHistoryContentProps> = ({
  fieldKey,
  recordIndex,
  revisionHistory,
  dbIdentifier,
  onResolveConflict,
  onDismiss,
}) => {
  const entries = filterFieldHistory(
    revisionHistory,
    recordIndex,
    fieldKey,
    dbIdentifier,
  );

  const conflict = getConflictValues(
    revisionHistory,
    recordIndex,
    fieldKey,
    dbIdentifier,
  );

  return (
    <SpaceBetween size="s">
      {entries.length === 0 ? (
        <Box color="text-body-secondary">No edit history available</Box>
      ) : (
        <SpaceBetween size="m">
          {entries.map((entry) => {
            const change = entry.recordChanges
              .filter((rc) =>
                dbIdentifier
                  ? rc.dbIdentifier === dbIdentifier
                  : rc.recordIndex === recordIndex,
              )
              .flatMap((rc) => rc.changes)
              .find((c) => c.fieldKey === fieldKey);
            return (
              <div key={entry.revisionId}>
                <Box variant="awsui-key-label">
                  {getEditSourceLabel(entry.editSource)} — {entry.comment}
                </Box>
                <Box>
                  {String(change?.previousValue ?? '')} →{' '}
                  {String(change?.newValue ?? '')}
                </Box>
                <Box color="text-body-secondary" fontSize="body-s">
                  {entry.timestamp}
                </Box>
              </div>
            );
          })}
        </SpaceBetween>
      )}
      {conflict && onResolveConflict && (
        <>
          <Box variant="awsui-key-label" color="text-status-warning">
            Conflict: manual edit was overridden by upload
          </Box>
          <SpaceBetween direction="horizontal" size="xs">
            <Button
              onClick={() => {
                onResolveConflict(
                  fieldKey,
                  recordIndex,
                  conflict.manualValue,
                  dbIdentifier,
                );
                onDismiss?.();
              }}
            >
              Use manual: {String(conflict.manualValue ?? '')}
            </Button>
            <Button
              onClick={() => {
                onResolveConflict(
                  fieldKey,
                  recordIndex,
                  conflict.uploadValue,
                  dbIdentifier,
                );
                onDismiss?.();
              }}
            >
              Use upload: {String(conflict.uploadValue ?? '')}
            </Button>
          </SpaceBetween>
        </>
      )}
    </SpaceBetween>
  );
};

// ─── Panel Component ─────────────────────────────────────────────────────────

export const FieldHistoryPanel: React.FC<{
  selection: FieldHistorySelection | null;
  revisionHistory: IRevisionHistory;
  onDismiss: () => void;
  onResolveConflict?: OnResolveConflictFn;
}> = ({ selection, revisionHistory, onDismiss, onResolveConflict }) => {
  const popoverRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{
    top: number;
    left: number;
  } | null>(null);

  useEffect(() => {
    if (!selection) {
      setPosition(null);
      return;
    }
    const rect = selection.anchorEl.getBoundingClientRect();
    setPosition({
      top: rect.bottom + window.scrollY + 4,
      left: rect.left + window.scrollX,
    });
  }, [selection]);

  useEffect(() => {
    if (!selection) return;
    const handleClick = (e: MouseEvent) => {
      if (
        popoverRef.current &&
        !popoverRef.current.contains(e.target as Node) &&
        !selection.anchorEl.contains(e.target as Node)
      ) {
        onDismiss();
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onDismiss();
    };
    document.addEventListener('mousedown', handleClick);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleClick);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [selection, onDismiss]);

  if (!selection || !position) return null;

  return createPortal(
    <div
      ref={popoverRef}
      style={{ ...POPOVER_STYLE, top: position.top, left: position.left }}
    >
      <SpaceBetween size="s">
        <Box variant="h4">Field edit history</Box>
        <FieldHistoryContent
          fieldKey={selection.fieldKey}
          recordIndex={selection.recordIndex}
          revisionHistory={revisionHistory}
          dbIdentifier={selection.dbIdentifier}
          onResolveConflict={onResolveConflict}
          onDismiss={onDismiss}
        />
      </SpaceBetween>
    </div>,
    document.body,
  );
};

// ─── Cell Wrapper Helper ─────────────────────────────────────────────────────

export type OnFieldClickFn = (
  fieldKey: string,
  recordIndex: number,
  anchorEl: HTMLElement,
  dbIdentifier?: string,
) => void;

export const MANUAL_EDIT_BG = '#e6f4ea';
export const MULTI_UPLOAD_BG = '#fef9e7';
export const OVERRIDDEN_BG = '#f9a54bff';

/**
 * Compute the background color for a field based on its revision history.
 * - Orange/amber: manual edit was overridden by a subsequent file upload/assessment
 * - Light green: field has been manually edited (and not overridden)
 * - Light yellow: field updated by multiple non-manual sources without manual edit
 * - undefined: no notable history
 */
export function getFieldHistoryBg(
  revisionHistory: IRevisionHistory | undefined,
  recordIndex: number,
  fieldKey: string,
  dbIdentifier?: string,
): string | undefined {
  if (!revisionHistory) return undefined;
  const isManuallyEdited = hasManualEdit(
    revisionHistory,
    recordIndex,
    fieldKey,
    dbIdentifier,
  );
  const isOverridden = isManuallyEdited
    ? isManualEditOverridden(
        revisionHistory,
        recordIndex,
        fieldKey,
        dbIdentifier,
      )
    : false;
  const isMultiUpload =
    !isManuallyEdited &&
    hasMultipleNonManualEdits(
      revisionHistory,
      recordIndex,
      fieldKey,
      dbIdentifier,
    );
  if (isOverridden) return OVERRIDDEN_BG;
  if (isManuallyEdited) return MANUAL_EDIT_BG;
  if (isMultiUpload) return MULTI_UPLOAD_BG;
  return undefined;
}

/**
 * Wrap table cell content in a clickable span that triggers field history display.
 * Background colors:
 * - Orange/amber: manual edit was overridden by a subsequent file upload/assessment
 * - Light green: field has been manually edited (and not overridden)
 * - Light yellow: field updated by multiple non-manual sources without manual edit
 * - Default: everything else
 */
export function wrapCellWithHistory(
  content: React.ReactNode,
  fieldKey: string,
  recordIndex: number,
  revisionHistory: IRevisionHistory | undefined,
  onFieldClick: OnFieldClickFn | undefined,
  dbIdentifier?: string,
): React.ReactNode {
  if (!revisionHistory || !onFieldClick) return content;
  const bg = getFieldHistoryBg(
    revisionHistory,
    recordIndex,
    fieldKey,
    dbIdentifier,
  );
  return (
    <span
      role="button"
      tabIndex={0}
      style={{
        cursor: 'pointer',
        display: 'block',
        backgroundColor: bg,
        margin: bg ? '-4px -8px' : undefined,
        padding: bg ? '4px 8px' : undefined,
      }}
      onClick={(e) =>
        onFieldClick(
          fieldKey,
          recordIndex,
          e.currentTarget as HTMLElement,
          dbIdentifier,
        )
      }
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onFieldClick(
            fieldKey,
            recordIndex,
            e.currentTarget as HTMLElement,
            dbIdentifier,
          );
        }
      }}
    >
      {content}
    </span>
  );
}

// ─── Hook ────────────────────────────────────────────────────────────────────

/**
 * Hook that provides field history selection state and click handler.
 */
export function useFieldHistorySelection() {
  const [historySelection, setHistorySelection] =
    useState<FieldHistorySelection | null>(null);

  const handleFieldClick: OnFieldClickFn = useCallback(
    (fieldKey, recordIndex, anchorEl, dbIdentifier) => {
      setHistorySelection({ fieldKey, recordIndex, anchorEl, dbIdentifier });
    },
    [],
  );

  const dismissHistory = useCallback(() => {
    setHistorySelection(null);
  }, []);

  return { historySelection, handleFieldClick, dismissHistory };
}
