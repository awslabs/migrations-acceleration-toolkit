/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Plan Waves Route
 *
 * Allows users to organise migration entities into named waves.
 * Entities can be dragged and dropped between waves using drag handles.
 * Waves can be added, removed, and renamed.
 */

import {
  Alert,
  Badge,
  Box,
  Button,
  Container,
  ContentLayout,
  Header,
  Icon,
  Input,
  Pagination,
  SpaceBetween,
  Spinner,
  Table,
  Textarea,
  type TableProps,
} from '@cloudscape-design/components';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useAppLayout } from '../../../hooks/useAppLayout';
import { useBackend } from '../../../hooks/useBackend';

export const Route = createFileRoute('/migrations/$executionId/plan-waves')({
  component: RouteComponent,
});

interface WaveDraft {
  id: string;
  name: string;
  description?: string;
  entityIds: string[];
  /** Wave status from the backend. Non-planned waves are locked. */
  status?: string;
  /** Entities moved out of this started wave, with the wave each went to.
   * They stay listed here, marked moved. */
  movedEntities?: Record<string, { toWaveId: string; movedAt: string }>;
}

/** Convert camelCase or snake_case to Start Case */
function toStartCase(str: string): string {
  return str
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Check if a value is a JSON primitive (string, number, boolean) */
function isPrimitive(value: unknown): value is string | number | boolean {
  return (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  );
}

const ENTITIES_PAGE_SIZE = 10;
const MAX_DRAG_PREVIEW_ROWS = 5;

/** Id of the synthetic wave used until the backend has saved a wave plan. */
const DEFAULT_WAVE_ID = 'default-wave';

interface BaselineWaves {
  waves: WaveDraft[];
  /**
   * Identity of the baseline. Changes whenever the migration data behind it
   * changes, which is the signal to re-sync an untouched local draft.
   */
  key: string;
}

/**
 * The waves the local draft starts from: the saved wave plan when there is one,
 * otherwise a single default wave holding every entity.
 *
 * The backend creates both `entities` and the auto wave plan only once the
 * assessment workflow has ended, so the page can first render against a
 * migration that still has neither. The `key` lets the caller notice the
 * migration data arriving later and re-sync.
 */
export function buildBaselineWaves(migration: {
  entities: Array<{ id: string }>;
  wavePlan?: { waves: WaveDraft[]; updatedAt: string };
}): BaselineWaves {
  if (migration.wavePlan) {
    return {
      waves: migration.wavePlan.waves.map((w) => ({
        id: w.id,
        name: w.name,
        description: w.description,
        entityIds: [...w.entityIds],
        status: w.status,
        movedEntities: w.movedEntities,
      })),
      key: `plan:${migration.wavePlan.updatedAt}`,
    };
  }

  const entityIds = migration.entities.map((e) => e.id);
  return {
    waves: [
      {
        id: DEFAULT_WAVE_ID,
        name: 'Wave 1',
        entityIds,
        status: 'planned',
      },
    ],
    key: `entities:${entityIds.join(',')}`,
  };
}

function buildMultiDragImage(
  dropZone: Element,
  entityIds: string[],
  badgeText: string,
): HTMLElement {
  const container = document.createElement('div');
  container.style.cssText = 'position:absolute;top:-1000px;left:-1000px;';

  const badge = document.createElement('div');
  badge.textContent = badgeText;
  badge.style.cssText =
    'padding:4px 10px;background:#0972d3;color:#fff;border-radius:4px;' +
    'font-size:13px;font-weight:600;margin-bottom:4px;display:inline-block;';
  container.appendChild(badge);

  const sourceTable = dropZone.querySelector('table');
  if (sourceTable) {
    const tableWrap = document.createElement('div');
    tableWrap.style.cssText =
      '-webkit-mask-image:linear-gradient(to bottom,black 0%,transparent 100%);' +
      'mask-image:linear-gradient(to bottom,black 0%,transparent 100%);';

    const tableClone = sourceTable.cloneNode(false) as HTMLTableElement;
    tableClone.style.width = `${sourceTable.offsetWidth}px`;
    tableClone.style.fontFamily =
      window.getComputedStyle(sourceTable).fontFamily;

    const tbody = document.createElement('tbody');
    for (const eid of entityIds.slice(0, MAX_DRAG_PREVIEW_ROWS)) {
      const handle = dropZone.querySelector(`[data-entity-id="${eid}"]`);
      const row = handle?.closest('tr');
      if (row) {
        tbody.appendChild(row.cloneNode(true));
      }
    }

    tableClone.appendChild(tbody);
    tableWrap.appendChild(tableClone);
    container.appendChild(tableWrap);
  }

  return container;
}

function setDragImage(
  e: React.DragEvent,
  dropZone: Element | null,
  entityIds: string[],
  badgeText: string,
): void {
  if (entityIds.length > 1 && dropZone) {
    const image = buildMultiDragImage(dropZone, entityIds, badgeText);
    document.body.appendChild(image);
    e.dataTransfer.setDragImage(image, 0, 0);
    requestAnimationFrame(() => document.body.removeChild(image));
  } else {
    const row = (e.target as HTMLElement).closest('tr');
    if (row) {
      e.dataTransfer.setDragImage(row, 0, 0);
    }
  }
}

function RouteComponent() {
  const { executionId } = Route.useParams();
  const navigate = useNavigate();
  const backend = useBackend();
  const queryClient = useQueryClient();
  const { t } = useTranslation('migrations');

  const { setActiveDrawerId } = useAppLayout();
  const migrationId = executionId;

  // Fetch migration (poll every 1s to reflect agent-made changes)
  const { data: migrationData, isLoading } = useQuery({
    ...backend.migrations.getMigration.queryOptions({ migrationId }),
    refetchInterval: 1000,
  });

  const migration = migrationData?.migration;

  // Local wave state (initialised from migration data)
  const [waves, setWaves] = useState<WaveDraft[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Shows the "saved" confirmation, since saving no longer leaves the page. */
  const [saved, setSaved] = useState(false);
  const [entityPages, setEntityPages] = useState<Record<string, number>>({});
  const [editingWaveId, setEditingWaveId] = useState<string | null>(null);
  const [editingWaveName, setEditingWaveName] = useState('');
  const [editingDescWaveId, setEditingDescWaveId] = useState<string | null>(
    null,
  );
  const [editingDescValue, setEditingDescValue] = useState('');

  const [selectedEntitiesByWave, setSelectedEntitiesByWave] = useState<
    Record<
      string,
      Array<{ id: string; name: string; metadata?: Record<string, unknown> }>
    >
  >({});

  // Drag state
  const dragEntityIds = useRef<string[]>([]);
  const dragSourceWaveId = useRef<string | null>(null);
  const [dragOverWaveId, setDragOverWaveId] = useState<string | null>(null);

  // Track the last-synced draft timestamp to detect new AI agent drafts
  const lastDraftSyncedAt = useRef<string | null>(null);
  // Track the last-synced baseline so later migration data can be picked up
  const lastBaselineKey = useRef<string | null>(null);
  // Set once the user touches the plan, which freezes baseline re-syncing
  const userEdited = useRef(false);

  const baseline = useMemo(
    () => (migration ? buildBaselineWaves(migration) : null),
    [migration],
  );

  /** Apply a local change made by the user, and stop re-syncing the baseline. */
  const editWaves = useCallback((next: WaveDraft[]) => {
    userEdited.current = true;
    setSaved(false);
    setWaves(next);
  }, []);

  // Initialise waves from migration data on first load
  if (baseline && migration && waves === null) {
    setWaves(baseline.waves);
    lastBaselineKey.current = baseline.key;
    lastDraftSyncedAt.current = migration.draftWavePlan?.updatedAt ?? null;
  }

  // The assessment-completion listener populates `entities` and the auto wave
  // plan a moment after the workflow ends, so the first render can land on a
  // migration that has neither. Re-sync the untouched local draft when that
  // data arrives (or when the saved plan changes elsewhere), but never over an
  // AI draft or the user's own edits.
  useEffect(() => {
    if (!baseline || waves === null) return;
    if (userEdited.current || migration?.draftWavePlan) return;
    if (lastBaselineKey.current === baseline.key) return;
    setWaves(baseline.waves);
    setSelectedEntitiesByWave({});
    lastBaselineKey.current = baseline.key;
  }, [baseline, waves, migration?.draftWavePlan]);

  // Load AI agent drafts into local state when a new draftWavePlan appears
  useEffect(() => {
    if (!migration?.draftWavePlan || waves === null) return;
    const draftUpdatedAt = migration.draftWavePlan.updatedAt;
    if (lastDraftSyncedAt.current !== draftUpdatedAt) {
      const draftWaves: WaveDraft[] = migration.draftWavePlan.waves.map(
        (w) => ({
          id: w.id,
          name: w.name,
          description: w.description,
          entityIds: [...w.entityIds],
          status: w.status,
          movedEntities: w.movedEntities,
        }),
      );
      setWaves(draftWaves);
      setSelectedEntitiesByWave({});
      lastDraftSyncedAt.current = draftUpdatedAt;
    }
  }, [migration?.draftWavePlan, waves]);

  // Detect whether local waves differ from the saved wavePlan
  const isDirty = useMemo(() => {
    if (!waves) return false;
    // Nothing saved yet: the default plan itself is unsaved, so it is savable
    // as soon as it holds something.
    if (!migration?.wavePlan) {
      return waves.some((w) => w.entityIds.length > 0);
    }
    const saved = migration.wavePlan.waves;
    if (waves.length !== saved.length) return true;
    for (let i = 0; i < waves.length; i++) {
      const local = waves[i];
      const remote = saved[i];
      if (local.id !== remote.id) return true;
      if (local.name !== remote.name) return true;
      if (local.description !== remote.description) return true;
      if (local.entityIds.length !== remote.entityIds.length) return true;
      for (let j = 0; j < local.entityIds.length; j++) {
        if (local.entityIds[j] !== remote.entityIds[j]) return true;
      }
    }
    return false;
  }, [waves, migration?.wavePlan]);

  // Adjust pagination when wave sizes change (e.g. after bulk move)
  useEffect(() => {
    if (!waves) return;
    setEntityPages((prev) => {
      const updated = { ...prev };
      let changed = false;
      for (const wave of waves) {
        const totalPages = Math.max(
          1,
          Math.ceil(wave.entityIds.length / ENTITIES_PAGE_SIZE),
        );
        const currentPage = updated[wave.id] || 1;
        if (currentPage > totalPages) {
          updated[wave.id] = totalPages;
          changed = true;
        }
      }
      return changed ? updated : prev;
    });
  }, [waves]);

  // Build entity lookup
  const entityMap = useMemo(() => {
    const map = new Map<
      string,
      { id: string; name: string; metadata?: Record<string, unknown> }
    >();
    if (migration?.entities) {
      for (const e of migration.entities) {
        map.set(e.id, e);
      }
    }
    return map;
  }, [migration?.entities]);

  // Discover metadata columns from all entities
  const metadataColumns = useMemo(() => {
    const columns = new Map<string, string>(); // key → Start Case label
    if (migration?.entities) {
      for (const entity of migration.entities) {
        if (entity.metadata) {
          for (const [key, value] of Object.entries(entity.metadata)) {
            if (isPrimitive(value) && !columns.has(key)) {
              columns.set(key, toStartCase(key));
            }
          }
        }
      }
    }
    return columns;
  }, [migration?.entities]);

  // Clear draft mutation
  const clearDraftMutation = useMutation({
    ...backend.migrations.clearDraftWavePlan.mutationOptions(),
  });

  // Save mutation — promotes local waves to the actual wavePlan and clears draft
  const saveMutation = useMutation({
    ...backend.migrations.planWaves.mutationOptions(),
    onSuccess: () => {
      clearDraftMutation.mutate({ migrationId });
      queryClient.invalidateQueries({
        queryKey: backend.migrations.getMigration.queryOptions({ migrationId })
          .queryKey,
      });
      // Stay on the page so the user can keep planning. Follow the stored plan
      // again from here — the backend re-issues ids for planned waves, so a
      // draft left pinned to the old ones would read as permanently dirty.
      userEdited.current = false;
      setSaved(true);
    },
    onError: (err) => {
      setError(err.message);
    },
  });

  const handleDiscard = () => {
    if (!baseline || !migration?.wavePlan) return;
    setWaves(baseline.waves);
    setSelectedEntitiesByWave({});
    // Back on the saved plan, so resume following it.
    userEdited.current = false;
    lastBaselineKey.current = baseline.key;
    clearDraftMutation.mutate({ migrationId });
  };

  const handleSave = () => {
    if (!waves || !migration) return;
    setError(null);
    setSaved(false);

    saveMutation.mutate({
      migrationId,
      waves: waves.map((w, idx) => ({
        id: w.status !== 'planned' ? w.id : undefined,
        name: w.name,
        description: w.description,
        order: idx + 1,
        entityIds: w.entityIds,
      })),
    });
  };

  const addWaveAfter = (afterIndex: number) => {
    if (!waves) return;
    const newWave: WaveDraft = {
      id: crypto.randomUUID(),
      name: `Wave ${waves.length + 1}`,
      entityIds: [],
    };
    const updated = [...waves];
    updated.splice(afterIndex + 1, 0, newWave);
    editWaves(updated);
  };

  const removeWave = (waveId: string) => {
    if (!waves) return;
    const wave = waves.find((w) => w.id === waveId);
    if (!wave || (wave.status && wave.status !== 'planned')) return;

    // Move entities from removed wave to the first remaining planned wave
    const remaining = waves.filter((w) => w.id !== waveId);
    if (remaining.length > 0 && wave.entityIds.length > 0) {
      // Find the first planned wave to receive orphaned entities
      const targetWave =
        remaining.find((w) => !w.status || w.status === 'planned') ??
        remaining[0];
      const targetIdx = remaining.indexOf(targetWave);
      remaining[targetIdx] = {
        ...targetWave,
        entityIds: [...targetWave.entityIds, ...wave.entityIds],
      };
    }
    editWaves(remaining);
    setSelectedEntitiesByWave((prev) => {
      const updated = { ...prev };
      delete updated[waveId];
      return updated;
    });
  };

  const startEditingWave = (waveId: string, currentName: string) => {
    setEditingWaveId(waveId);
    setEditingWaveName(currentName);
  };

  const confirmEditWave = () => {
    if (!waves || !editingWaveId) return;
    editWaves(
      waves.map((w) =>
        w.id === editingWaveId ? { ...w, name: editingWaveName } : w,
      ),
    );
    setEditingWaveId(null);
    setEditingWaveName('');
  };

  const cancelEditWave = () => {
    setEditingWaveId(null);
    setEditingWaveName('');
  };

  const startEditingDesc = (waveId: string, currentDesc: string) => {
    setEditingDescWaveId(waveId);
    setEditingDescValue(currentDesc);
  };

  const confirmEditDesc = () => {
    if (!waves || !editingDescWaveId) return;
    editWaves(
      waves.map((w) =>
        w.id === editingDescWaveId
          ? { ...w, description: editingDescValue || undefined }
          : w,
      ),
    );
    setEditingDescWaveId(null);
    setEditingDescValue('');
  };

  const cancelEditDesc = () => {
    setEditingDescWaveId(null);
    setEditingDescValue('');
  };

  // Drag and drop handlers
  const handleDragStart = useCallback(
    (entityId: string, sourceWaveId: string) => {
      const waveSelection = selectedEntitiesByWave[sourceWaveId] ?? [];
      const isEntitySelected = waveSelection.some((e) => e.id === entityId);

      if (isEntitySelected && waveSelection.length > 1) {
        dragEntityIds.current = waveSelection.map((e) => e.id);
      } else {
        dragEntityIds.current = [entityId];
      }

      dragSourceWaveId.current = sourceWaveId;
    },
    [selectedEntitiesByWave],
  );

  const handleDragOver = useCallback((e: React.DragEvent, waveId: string) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDragOverWaveId(waveId);
  }, []);

  const handleDragLeave = useCallback(() => {
    setDragOverWaveId(null);
  }, []);

  const handleDrop = useCallback(
    (targetWaveId: string) => {
      setDragOverWaveId(null);
      const entityIds = dragEntityIds.current;
      const sourceWaveId = dragSourceWaveId.current;
      if (
        entityIds.length === 0 ||
        !sourceWaveId ||
        sourceWaveId === targetWaveId
      )
        return;
      if (!waves) return;

      const targetWave = waves.find((w) => w.id === targetWaveId);
      const sourceWave = waves.find((w) => w.id === sourceWaveId);
      if (targetWave?.status && targetWave.status !== 'planned') return;
      if (sourceWave?.status && sourceWave.status !== 'planned') return;

      const entityIdSet = new Set(entityIds);

      editWaves(
        waves.map((w) => {
          if (w.id === sourceWaveId) {
            return {
              ...w,
              entityIds: w.entityIds.filter((id) => !entityIdSet.has(id)),
            };
          }
          if (w.id === targetWaveId) {
            return { ...w, entityIds: [...w.entityIds, ...entityIds] };
          }
          return w;
        }),
      );

      setSelectedEntitiesByWave((prev) => {
        const updated = { ...prev };
        delete updated[sourceWaveId];
        return updated;
      });

      dragEntityIds.current = [];
      dragSourceWaveId.current = null;
    },
    [waves, editWaves],
  );

  const handleDragEnd = useCallback(() => {
    setDragOverWaveId(null);
    dragEntityIds.current = [];
    dragSourceWaveId.current = null;
  }, []);

  if (isLoading) {
    return (
      <Box textAlign="center" padding="xxl">
        <Spinner size="large" />
      </Box>
    );
  }

  if (!migration || !waves) {
    return (
      <ContentLayout
        header={<Header variant="h1">{t('planWaves.title')}</Header>}
      >
        <Alert type="error">Migration not found</Alert>
      </ContentLayout>
    );
  }

  // Build metadata column headers
  const metaColumnEntries = [...metadataColumns.entries()];

  return (
    <ContentLayout
      header={
        <Header
          variant="h1"
          description={t('planWaves.description')}
          actions={
            <SpaceBetween size="xs" direction="horizontal">
              <Button
                iconName="gen-ai"
                onClick={() => setActiveDrawerId('agent-chat')}
              >
                {t('planWaves.planWithAI')}
              </Button>
              {isDirty && (
                <Button onClick={handleDiscard}>
                  {t('planWaves.discard')}
                </Button>
              )}
              <Button
                variant="primary"
                onClick={handleSave}
                loading={saveMutation.isPending}
                disabled={!isDirty}
              >
                {t('planWaves.save')}
              </Button>
              {/* Always available, so there is a way back to the migration
                  (and its task board) even when there is nothing to save. */}
              <Button
                onClick={() =>
                  navigate({
                    to: '/migrations/$executionId',
                    params: { executionId },
                  })
                }
              >
                {t('planWaves.migrationOverview')}
              </Button>
            </SpaceBetween>
          }
        >
          {t('planWaves.title')}
        </Header>
      }
    >
      <SpaceBetween size="l">
        {error && (
          <Alert type="error" dismissible onDismiss={() => setError(null)}>
            {error}
          </Alert>
        )}

        {saved && (
          <Alert
            type="success"
            dismissible
            onDismiss={() => setSaved(false)}
            data-testid="wave-plan-saved"
          >
            {t('planWaves.saveSuccess')}
          </Alert>
        )}

        {waves.map((wave, waveIndex) => {
          const isLocked = !!wave.status && wave.status !== 'planned';
          const currentPage = entityPages[wave.id] || 1;
          const entityRows = wave.entityIds
            .map((eid) => entityMap.get(eid))
            .filter(
              (
                e,
              ): e is {
                id: string;
                name: string;
                metadata?: Record<string, unknown>;
              } => e !== undefined,
            );
          const pagedRows = entityRows.slice(
            (currentPage - 1) * ENTITIES_PAGE_SIZE,
            currentPage * ENTITIES_PAGE_SIZE,
          );

          const isDropTarget = dragOverWaveId === wave.id;

          return (
            <div key={wave.id}>
              <Container
                header={
                  <Header
                    variant="h2"
                    actions={
                      !isLocked && waves.length > 1 ? (
                        <Button
                          variant="link"
                          onClick={() => removeWave(wave.id)}
                        >
                          {t('planWaves.removeWave')}
                        </Button>
                      ) : undefined
                    }
                  >
                    {!isLocked && editingWaveId === wave.id ? (
                      <SpaceBetween size="xs" direction="horizontal">
                        <Input
                          value={editingWaveName}
                          onChange={({ detail }) =>
                            setEditingWaveName(detail.value)
                          }
                          onKeyDown={({ detail }) => {
                            if (detail.key === 'Enter') confirmEditWave();
                            if (detail.key === 'Escape') cancelEditWave();
                          }}
                          autoFocus
                        />
                        <Button
                          iconName="check"
                          variant="icon"
                          onClick={confirmEditWave}
                          ariaLabel="Confirm"
                        />
                        <Button
                          iconName="close"
                          variant="icon"
                          onClick={cancelEditWave}
                          ariaLabel="Cancel"
                        />
                      </SpaceBetween>
                    ) : (
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '8px',
                        }}
                      >
                        {wave.name}
                        {isLocked ? (
                          <Badge
                            color={
                              wave.status === 'executing'
                                ? 'blue'
                                : wave.status === 'completed'
                                  ? 'green'
                                  : 'grey'
                            }
                          >
                            {wave.status === 'executing'
                              ? 'In Progress'
                              : wave.status === 'completed'
                                ? 'Completed'
                                : (wave.status ?? '')}
                          </Badge>
                        ) : (
                          <Button
                            iconName="edit"
                            variant="icon"
                            onClick={() => startEditingWave(wave.id, wave.name)}
                            ariaLabel="Edit wave name"
                          />
                        )}
                        <span
                          style={{
                            fontSize: '14px',
                            fontWeight: 400,
                            color: '#5f6b7a',
                          }}
                        >
                          ({wave.entityIds.length})
                        </span>
                      </span>
                    )}
                  </Header>
                }
              >
                <Box margin={{ bottom: 's' }}>
                  {!isLocked && editingDescWaveId === wave.id ? (
                    <SpaceBetween size="xs">
                      <Textarea
                        value={editingDescValue}
                        placeholder={t('planWaves.waveDescriptionPlaceholder')}
                        onChange={({ detail }) =>
                          setEditingDescValue(detail.value)
                        }
                        rows={3}
                        autoFocus
                      />
                      <SpaceBetween size="xs" direction="horizontal">
                        <Button
                          iconName="check"
                          variant="icon"
                          onClick={confirmEditDesc}
                          ariaLabel="Confirm"
                        />
                        <Button
                          iconName="close"
                          variant="icon"
                          onClick={cancelEditDesc}
                          ariaLabel="Cancel"
                        />
                      </SpaceBetween>
                    </SpaceBetween>
                  ) : (
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '4px',
                        fontSize: '14px',
                        color: wave.description ? '#16191f' : '#5f6b7a',
                      }}
                    >
                      {wave.description || t('planWaves.noDescription')}
                      {!isLocked && (
                        <Button
                          iconName="edit"
                          variant="icon"
                          onClick={() =>
                            startEditingDesc(wave.id, wave.description ?? '')
                          }
                          ariaLabel="Edit description"
                        />
                      )}
                    </span>
                  )}
                </Box>
                <div
                  data-wave-drop-zone={wave.id}
                  onDragOver={
                    !isLocked ? (e) => handleDragOver(e, wave.id) : undefined
                  }
                  onDragLeave={!isLocked ? handleDragLeave : undefined}
                  onDrop={!isLocked ? () => handleDrop(wave.id) : undefined}
                  style={{
                    minHeight: '60px',
                    border:
                      isDropTarget && !isLocked
                        ? '2px dashed #0972d3'
                        : '2px dashed transparent',
                    borderRadius: '8px',
                    transition: 'border-color 0.15s ease',
                    backgroundColor:
                      isDropTarget && !isLocked
                        ? 'rgba(9, 114, 211, 0.04)'
                        : undefined,
                  }}
                >
                  {entityRows.length === 0 ? (
                    <Box textAlign="center" color="inherit" padding="m">
                      <Badge color="grey">{t('planWaves.noEntities')}</Badge>
                      <Box
                        variant="p"
                        color="text-body-secondary"
                        margin={{ top: 'xs' }}
                      >
                        {t('planWaves.dragHint')}
                      </Box>
                    </Box>
                  ) : (
                    <Table
                      variant="embedded"
                      columnDefinitions={[
                        ...(!isLocked
                          ? [
                              {
                                id: 'drag',
                                header: '',
                                cell: (item: {
                                  id: string;
                                  name: string;
                                  metadata?: Record<string, unknown>;
                                }) => (
                                  <span
                                    draggable
                                    data-entity-id={item.id}
                                    onDragStart={(e: React.DragEvent) => {
                                      e.dataTransfer.effectAllowed = 'move';
                                      e.dataTransfer.setData(
                                        'text/plain',
                                        item.id,
                                      );
                                      handleDragStart(item.id, wave.id);
                                      setDragImage(
                                        e,
                                        (e.target as HTMLElement).closest(
                                          '[data-wave-drop-zone]',
                                        ),
                                        dragEntityIds.current,
                                        t('planWaves.draggingCount', {
                                          count: dragEntityIds.current.length,
                                        }),
                                      );
                                    }}
                                    onDragEnd={handleDragEnd}
                                    style={{
                                      cursor: 'grab',
                                      color: '#9ba7b6',
                                      display: 'inline-flex',
                                      padding: '4px',
                                    }}
                                  >
                                    <Icon name="drag-indicator" />
                                  </span>
                                ),
                                width: 44,
                              },
                            ]
                          : []),
                        {
                          id: 'name',
                          header: t('planWaves.entityName'),
                          cell: (item) => {
                            const moved = wave.movedEntities?.[item.id];
                            if (!moved) return item.name;
                            const to = waves.find(
                              (w) => w.id === moved.toWaveId,
                            );
                            return (
                              <SpaceBetween direction="horizontal" size="xs">
                                <Box color="text-status-inactive">
                                  {item.name}
                                </Box>
                                <Badge color="blue">
                                  {t('planWaves.movedTo', {
                                    wave: to?.name ?? moved.toWaveId,
                                  })}
                                </Badge>
                              </SpaceBetween>
                            );
                          },
                        },
                        ...metaColumnEntries.map(
                          ([key, label]): TableProps.ColumnDefinition<{
                            id: string;
                            name: string;
                            metadata?: Record<string, unknown>;
                          }> => ({
                            id: `meta_${key}`,
                            header: label,
                            cell: (item) => {
                              const val = item.metadata?.[key];
                              if (val === undefined || val === null) return '-';
                              return String(val);
                            },
                          }),
                        ),
                      ]}
                      items={pagedRows}
                      selectionType={isLocked ? undefined : 'multi'}
                      selectedItems={selectedEntitiesByWave[wave.id] ?? []}
                      onSelectionChange={({ detail }) => {
                        setSelectedEntitiesByWave((prev) => ({
                          ...prev,
                          [wave.id]: detail.selectedItems as Array<{
                            id: string;
                            name: string;
                            metadata?: Record<string, unknown>;
                          }>,
                        }));
                      }}
                      trackBy="id"
                      pagination={
                        entityRows.length > ENTITIES_PAGE_SIZE ? (
                          <Pagination
                            currentPageIndex={currentPage}
                            pagesCount={Math.ceil(
                              entityRows.length / ENTITIES_PAGE_SIZE,
                            )}
                            onChange={({ detail }) =>
                              setEntityPages({
                                ...entityPages,
                                [wave.id]: detail.currentPageIndex,
                              })
                            }
                          />
                        ) : undefined
                      }
                    />
                  )}
                </div>
              </Container>

              {/* Add Wave button below each wave */}
              <Box textAlign="center" margin={{ top: 's', bottom: 's' }}>
                <Button
                  variant="link"
                  iconName="add-plus"
                  onClick={() => addWaveAfter(waveIndex)}
                >
                  {t('planWaves.addWave')}
                </Button>
              </Box>
            </div>
          );
        })}
      </SpaceBetween>
    </ContentLayout>
  );
}
