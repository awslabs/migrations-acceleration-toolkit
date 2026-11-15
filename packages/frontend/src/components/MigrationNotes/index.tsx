/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * MigrationNotes Component
 *
 * Chat-like interface for viewing and adding migration notes.
 * Displays a markdown editor at the top with a submit button,
 * and lists notes below in reverse chronological order (newest first).
 */

import { useState, useCallback, useEffect, useRef } from 'react';
import {
  Alert,
  SpaceBetween,
  Box,
  Button,
  Textarea,
  Spinner,
  Badge,
  Icon,
} from '@cloudscape-design/components';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { useBackend } from '../../hooks/useBackend';
import { useCanCall } from '../../hooks/useCanCall';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

interface MigrationNotesProps {
  /** The migration (execution instance) ID */
  migrationId: string;
  /** Optional current task token — included automatically when user adds a note from a task page */
  taskToken?: string;
  /** Optional note to highlight and scroll into view (set from a ?noteId link) */
  highlightNoteId?: string;
}

export default function MigrationNotes({
  migrationId,
  taskToken,
  highlightNoteId,
}: MigrationNotesProps) {
  const backend = useBackend();
  const queryClient = useQueryClient();
  const { t } = useTranslation('migrations');
  const canCall = useCanCall(migrationId);
  const [newNoteContent, setNewNoteContent] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Notes are membership-scoped (O7), so a member of this migration without
  // `migration:note.view` is refused — and this panel polls every 5s, which turned one
  // missing permission into a refusal every 5 seconds once enforcement was on. Ask only
  // when the caller may read them, and say so plainly when they may not.
  const canReadNotes = canCall('notes.list');
  const canWriteNotes = canCall('notes.create');
  const canDeleteNotes = canCall('notes.delete');
  const {
    data: notesData,
    isLoading,
    error,
  } = useQuery({
    ...backend.notes.list.queryOptions({ migrationId }),
    refetchInterval: 5000,
    enabled: canReadNotes,
  });

  // Create note mutation
  const createNoteMutation = useMutation({
    ...backend.notes.create.mutationOptions(),
    onSuccess: () => {
      setNewNoteContent('');
      setIsSubmitting(false);
      // Invalidate the notes query to refetch
      queryClient.invalidateQueries({
        queryKey: backend.notes.list.queryKey({ migrationId }),
      });
    },
    onError: () => {
      setIsSubmitting(false);
    },
  });

  // Delete note mutation
  const deleteNoteMutation = useMutation({
    ...backend.notes.delete.mutationOptions(),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: backend.notes.list.queryKey({ migrationId }),
      });
    },
  });

  const handleSubmit = useCallback(() => {
    if (!newNoteContent.trim()) return;
    setIsSubmitting(true);
    createNoteMutation.mutate({
      migrationId,
      taskToken,
      content: newNoteContent.trim(),
    });
  }, [newNoteContent, migrationId, taskToken, createNoteMutation]);

  const handleDelete = useCallback(
    (noteId: string) => {
      deleteNoteMutation.mutate({ id: noteId, migrationId });
    },
    [migrationId, deleteNoteMutation],
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      // Cmd/Ctrl + Enter to submit
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        handleSubmit();
      }
    },
    [handleSubmit],
  );

  const notes = notesData?.notes ?? [];

  // Scroll a linked note into view once it has rendered. Runs only on the
  // first appearance of the id so the 5s refetch doesn't keep re-scrolling.
  const scrolledToNoteId = useRef<string | null>(null);
  const highlightedNoteExists = notes.some((n) => n.id === highlightNoteId);
  useEffect(() => {
    if (!highlightNoteId || !highlightedNoteExists) return;
    if (scrolledToNoteId.current === highlightNoteId) return;
    scrolledToNoteId.current = highlightNoteId;
    document
      .getElementById(`note-${highlightNoteId}`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [highlightNoteId, highlightedNoteExists]);

  // Nothing to show and nothing to add: say which it is, rather than presenting an
  // editor whose submit would be refused above an empty list.
  if (!canReadNotes && !canWriteNotes) {
    return <Alert type="info">{t('notes.noPermission')}</Alert>;
  }

  return (
    <SpaceBetween size="m">
      {/* Note editor */}
      <div>
        <SpaceBetween size="xs">
          <Textarea
            value={newNoteContent}
            onChange={({ detail }) => setNewNoteContent(detail.value)}
            onKeyDown={handleKeyDown as any}
            placeholder={t('notes.addPlaceholder')}
            rows={3}
          />
          <Box float="right">
            <Button
              variant="primary"
              onClick={handleSubmit}
              disabled={
                !canWriteNotes || !newNoteContent.trim() || isSubmitting
              }
              loading={isSubmitting}
            >
              {t('notes.addButton')}
            </Button>
          </Box>
        </SpaceBetween>
      </div>

      {/* Notes list */}
      {isLoading && (
        <Box textAlign="center" padding="l">
          <Spinner />
        </Box>
      )}

      {error && (
        <Box textAlign="center" color="text-status-error" padding="s">
          {t('notes.loadError')}
        </Box>
      )}

      {!isLoading && notes.length === 0 && (
        <Box textAlign="center" color="text-body-secondary" padding="l">
          {t('notes.empty')}
        </Box>
      )}

      {/* A shared link may reference a note that has since been deleted */}
      {!isLoading && highlightNoteId && !highlightedNoteExists && (
        <Alert type="info">{t('notes.highlightedNoteMissing')}</Alert>
      )}

      {notes.map((note) => (
        <NoteCard
          key={note.id}
          note={note}
          highlighted={note.id === highlightNoteId}
          // No delete control at all without the permission the call needs — the
          // gap where an icon-only button was is less confusing than a disabled one.
          onDelete={canDeleteNotes ? () => handleDelete(note.id) : undefined}
        />
      ))}
    </SpaceBetween>
  );
}

interface NoteCardProps {
  note: {
    id: string;
    content: string;
    author: string;
    timestamp: string;
    taskToken?: string;
    taskName?: string;
  };
  /** Emphasise this note — it is the one a shared link points at */
  highlighted?: boolean;
  onDelete?: () => void;
}

function NoteCard({ note, highlighted, onDelete }: NoteCardProps) {
  const isAi = note.author === 'ai';
  const timestamp = new Date(note.timestamp);
  const navigate = useNavigate();
  const { t } = useTranslation('migrations');

  return (
    <div
      id={`note-${note.id}`}
      style={{
        padding: '12px 16px',
        borderRadius: '8px',
        backgroundColor: isAi
          ? 'var(--color-background-layout-toggle-active, #f0f4ff)'
          : 'var(--color-background-container-content, #fff)',
        border: `1px solid ${isAi ? 'var(--color-border-status-info, #0972d3)' : 'var(--color-border-divider-default, #e9ebed)'}`,
        ...(highlighted
          ? {
              outline: '2px solid var(--color-border-item-selected, #0972d3)',
              outlineOffset: '2px',
            }
          : {}),
      }}
    >
      <SpaceBetween size="xxs">
        {/* Header row */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <SpaceBetween direction="horizontal" size="xs">
            {isAi ? (
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px',
                  padding: '0 8px',
                  borderRadius: '4px',
                  fontSize: '12px',
                  fontWeight: 700,
                  lineHeight: '22px',
                  backgroundColor: '#f3e8ff',
                  color: '#7c3aed',
                  whiteSpace: 'nowrap',
                }}
              >
                <Icon name="gen-ai" /> AI
              </span>
            ) : (
              <Badge color="grey">User</Badge>
            )}
            <Box variant="small" color="text-body-secondary">
              {timestamp.toLocaleString()}
            </Box>
            {note.taskToken && (
              <span
                role="button"
                tabIndex={0}
                onClick={() =>
                  navigate({
                    to: '/tasks/$token',
                    params: { token: note.taskToken! },
                  })
                }
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    navigate({
                      to: '/tasks/$token',
                      params: { token: note.taskToken! },
                    });
                  }
                }}
                style={{
                  display: 'inline-block',
                  padding: '0 8px',
                  borderRadius: '4px',
                  fontSize: '12px',
                  fontWeight: 700,
                  lineHeight: '22px',
                  backgroundColor: '#e8f0fe',
                  color: '#0972d3',
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                }}
              >
                {note.taskName || note.taskToken.slice(0, 8) + '...'}
              </span>
            )}
          </SpaceBetween>
          {onDelete && (
            <Button
              variant="icon"
              iconName="remove"
              onClick={onDelete}
              ariaLabel={t('notes.deleteAriaLabel')}
            />
          )}
        </div>

        {/* Markdown content */}
        <div
          style={{
            fontSize: '14px',
            lineHeight: '1.6',
            overflowWrap: 'break-word',
          }}
        >
          <Markdown remarkPlugins={[remarkGfm]}>{note.content}</Markdown>
        </div>
      </SpaceBetween>
    </div>
  );
}
