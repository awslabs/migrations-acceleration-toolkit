/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  Alert,
  Badge,
  Box,
  Button,
  Header,
  Link,
  Modal,
  Pagination,
  SpaceBetween,
  Table,
  TableProps,
  PropertyFilter,
  PropertyFilterProps,
} from '@cloudscape-design/components';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import RequirePermission from '../../components/RequirePermission';
import { useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';

import { useBackend } from '../../hooks/useBackend';
import { matchesFilterOperator } from '../../utils/filter-match';

export const Route = createFileRoute('/workflows/')({
  component: GuardedRouteComponent,
});

/** R12: administrative page — gated on the permission its content needs. */
function GuardedRouteComponent() {
  return (
    <RequirePermission permission="platform:workflow.view">
      <RouteComponent />
    </RequirePermission>
  );
}

// Type for workflow summary as returned from API (dates are serialized as strings)
interface WorkflowSummary {
  workflowId: string;
  version: string;
  name: string;
  description?: string;
  tags?: string[];
  createdAt: string;
  createdBy?: string;
  isLatest: boolean;
  changeTitle?: string;
  changeDescription?: string;
}

function RouteComponent() {
  const pageSize = 10;
  const nav = useNavigate();
  const api = useBackend();
  const { t } = useTranslation('workflows');

  // Modal state
  const [showDeleteModal, setShowDeleteModal] = useState(false);

  const { data, isLoading, refetch } = useQuery({
    ...api.workflows.list.queryOptions(),
    refetchInterval: 30000,
  });

  const deleteWorkflow = useMutation({
    ...api.workflows.delete.mutationOptions(),
    onSuccess: () => {
      refetch();
    },
  });

  const [query, setQuery] = useState<PropertyFilterProps.Query>({
    tokens: [],
    operation: 'and',
  });
  const [currentPageIndex, setCurrentPageIndex] = useState(1);
  const [selectedItems, setSelectedItems] = useState<WorkflowSummary[]>([]);

  // Table sorting state
  const [sortingColumn, setSortingColumn] =
    useState<TableProps.SortingColumn<WorkflowSummary>>();
  const [sortingDescending, setSortingDescending] = useState(false);

  const filteringProperties: PropertyFilterProps.FilteringProperty[] = [
    {
      key: 'name',
      propertyLabel: t('filter.name'),
      groupValuesLabel: t('filter.nameValues'),
      operators: [':', '!:', '=', '!='],
    },
    {
      key: 'description',
      propertyLabel: t('filter.description'),
      groupValuesLabel: t('filter.descriptionValues'),
      operators: [':', '!:', '=', '!='],
    },
    {
      key: 'version',
      propertyLabel: t('filter.version'),
      groupValuesLabel: t('filter.versionValues'),
      operators: [':', '!:', '=', '!='],
    },
    {
      key: 'tags',
      propertyLabel: t('filter.tags'),
      groupValuesLabel: t('filter.tagsValues'),
      operators: [':', '!:', '=', '!='],
    },
    {
      key: 'engine',
      propertyLabel: t('filter.engine'),
      groupValuesLabel: t('filter.engineValues'),
      operators: [':', '!:', '=', '!='],
    },
    {
      key: 'createdBy',
      propertyLabel: t('filter.createdBy'),
      groupValuesLabel: t('filter.createdByValues'),
      operators: [':', '!:', '=', '!='],
    },
  ];

  const filteredItems = useMemo(() => {
    if (!data?.workflows) return [];

    if (!query.tokens || query.tokens.length === 0) return data.workflows;

    return data.workflows.filter((workflow) => {
      return query.tokens!.every((token) => {
        const { propertyKey, operator, value } = token;

        let itemValue: string | undefined;
        switch (propertyKey) {
          case 'name':
            itemValue = workflow.name;
            break;
          case 'description':
            itemValue = workflow.description || '';
            break;
          case 'version':
            itemValue = workflow.version;
            break;
          case 'tags':
            itemValue = workflow.tags?.join(', ') || '';
            break;
          case 'engine':
            // Extract engine name from workflowId (e.g., "mat-core:sample" -> "mat-core")
            const colonIndex = workflow.workflowId.indexOf(':');
            itemValue =
              colonIndex > 0
                ? workflow.workflowId.substring(0, colonIndex)
                : '';
            break;
          case 'createdBy':
            itemValue = workflow.createdBy || '';
            break;
          default:
            // Free text search across all fields
            const searchText = value.toLowerCase();
            const engineName =
              workflow.workflowId.indexOf(':') > 0
                ? workflow.workflowId.substring(
                    0,
                    workflow.workflowId.indexOf(':'),
                  )
                : '';
            return (
              workflow.name.toLowerCase().includes(searchText) ||
              workflow.description?.toLowerCase().includes(searchText) ||
              workflow.version.toLowerCase().includes(searchText) ||
              workflow.tags?.some((tag) =>
                tag.toLowerCase().includes(searchText),
              ) ||
              engineName.toLowerCase().includes(searchText) ||
              workflow.createdBy?.toLowerCase().includes(searchText)
            );
        }

        return matchesFilterOperator(itemValue, operator, value);
      });
    });
  }, [data?.workflows, query]);

  // Apply the active table sort. With no sorting column the API order is kept.
  // `createdAt` is an ISO date string, which sorts wrongly as text, so it is
  // compared as a timestamp; everything else compares lexically.
  const sortedItems = useMemo(() => {
    const items = [...filteredItems];
    const field = sortingColumn?.sortingField as
      | keyof WorkflowSummary
      | undefined;
    if (!field) return items;
    return items.sort((a, b) => {
      const cmp =
        field === 'createdAt'
          ? new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
          : String(a[field] ?? '').localeCompare(String(b[field] ?? ''));
      return sortingDescending ? -cmp : cmp;
    });
  }, [filteredItems, sortingColumn, sortingDescending]);

  const paginatedItems = useMemo(() => {
    const startIndex = (currentPageIndex - 1) * pageSize;
    return sortedItems.slice(startIndex, startIndex + pageSize);
  }, [currentPageIndex, sortedItems]);

  const totalPages = Math.ceil(filteredItems.length / pageSize);

  const handleDeleteConfirm = async () => {
    if (selectedItems.length === 0) return;

    for (const item of selectedItems) {
      await deleteWorkflow.mutateAsync({ workflowId: item.workflowId });
    }
    setSelectedItems([]);
    setShowDeleteModal(false);
  };

  const columnDefinitions = useMemo<
    TableProps.ColumnDefinition<WorkflowSummary>[]
  >(() => {
    return [
      {
        id: 'name',
        header: t('columns.name'),
        cell: (item) => (
          <Link
            onFollow={(e) => {
              e.preventDefault();
              nav({
                to: '/workflows/$workflowId/versions/$version',
                params: { workflowId: item.workflowId, version: 'latest' },
              });
            }}
          >
            {item.name}
          </Link>
        ),
        sortingField: 'name',
      },
      {
        id: 'engine',
        header: t('columns.engine'),
        cell: (item) => {
          // Engine workflows have IDs like "mat-core:sample"
          const colonIndex = item.workflowId.indexOf(':');
          if (colonIndex > 0) {
            const engineName = item.workflowId.substring(0, colonIndex);
            // Engine names are hyphenated ("mat-core"), which wrapLines would
            // otherwise break across two lines inside the badge. The style has
            // to sit inside the Badge because its own class resets white-space.
            return (
              <Badge color="blue">
                <span style={{ whiteSpace: 'nowrap' }}>{engineName}</span>
              </Badge>
            );
          }
          return '-';
        },
      },
      {
        id: 'description',
        header: t('columns.description'),
        cell: (item) => item.description || '-',
      },
      {
        id: 'version',
        header: t('columns.latestVersion'),
        cell: (item) => item.version,
      },
      {
        id: 'tags',
        header: t('columns.tags'),
        cell: (item) => item.tags?.join(', ') || '-',
      },
      {
        id: 'createdAt',
        header: t('columns.created'),
        cell: (item) => new Date(item.createdAt).toLocaleDateString(),
        sortingField: 'createdAt',
      },
      {
        id: 'createdBy',
        header: t('columns.createdBy'),
        cell: (item) => item.createdBy || '-',
      },
    ];
  }, [nav, t]);

  return (
    <>
      {/* Delete Confirmation Modal */}
      <Modal
        visible={showDeleteModal}
        onDismiss={() => setShowDeleteModal(false)}
        header={t('list.deleteConfirmTitle', { count: selectedItems.length })}
        footer={
          <Box float="right">
            <SpaceBetween direction="horizontal" size="xs">
              <Button variant="link" onClick={() => setShowDeleteModal(false)}>
                {t('common:actions.cancel')}
              </Button>
              <Button
                variant="primary"
                onClick={handleDeleteConfirm}
                loading={deleteWorkflow.isPending}
              >
                {t('common:actions.delete')}
              </Button>
            </SpaceBetween>
          </Box>
        }
      >
        <SpaceBetween size="m">
          <Box variant="p">
            {t('list.deleteConfirmMessage', { count: selectedItems.length })}
          </Box>
          <ul>
            {selectedItems.map((item) => (
              <li key={item.workflowId}>
                <strong>{item.name}</strong> (v{item.version})
              </li>
            ))}
          </ul>
          <Alert type="warning">{t('list.deleteWarning')}</Alert>
        </SpaceBetween>
      </Modal>

      <Table
        variant="full-page"
        header={
          <Header
            variant="awsui-h1-sticky"
            actions={
              <SpaceBetween size="xs" direction="horizontal">
                <Button
                  disabled={selectedItems.length === 0}
                  onClick={() => setShowDeleteModal(true)}
                >
                  {t('common:actions.delete')}
                </Button>
                <Button
                  variant="primary"
                  onClick={() => nav({ to: '/workflows/create' })}
                >
                  {t('list.createWorkflow')}
                </Button>
              </SpaceBetween>
            }
          >
            {t('list.title', { count: data?.total ?? 0 })}
          </Header>
        }
        columnDefinitions={columnDefinitions}
        items={paginatedItems}
        loading={isLoading}
        // Descriptions are long prose; without this they clip mid-word and
        // force a horizontal scrollbar.
        wrapLines
        selectionType="multi"
        selectedItems={selectedItems}
        onSelectionChange={({ detail }) =>
          setSelectedItems(detail.selectedItems as WorkflowSummary[])
        }
        trackBy="workflowId"
        sortingColumn={sortingColumn}
        sortingDescending={sortingDescending}
        onSortingChange={({ detail }) => {
          setSortingColumn(detail.sortingColumn);
          setSortingDescending(detail.isDescending ?? false);
          // A re-sort reshuffles which items land on which page; staying on
          // page 3 of the old order would look like the sort did nothing.
          setCurrentPageIndex(1);
        }}
        empty={
          <Box textAlign="center" color="inherit">
            <b>{t('list.noWorkflows')}</b>
            <Box padding={{ bottom: 's' }} variant="p" color="inherit">
              {t('list.noWorkflowsDescription')}
            </Box>
            <Button onClick={() => nav({ to: '/workflows/create' })}>
              {t('list.createWorkflowButton')}
            </Button>
          </Box>
        }
        pagination={
          <Pagination
            currentPageIndex={currentPageIndex}
            pagesCount={totalPages}
            onChange={({ detail }) =>
              setCurrentPageIndex(detail.currentPageIndex)
            }
          />
        }
        filter={
          <PropertyFilter
            query={query}
            onChange={({ detail }) => {
              setQuery(detail);
              setCurrentPageIndex(1);
            }}
            filteringProperties={filteringProperties}
            filteringPlaceholder={t('list.searchPlaceholder')}
            filteringAriaLabel={t('list.filterAriaLabel')}
            countText={t('common:filter.match', {
              count: filteredItems.length,
            })}
          />
        }
      />
    </>
  );
}
