/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  Alert,
  Badge,
  Box,
  Button,
  Container,
  Form,
  FormField,
  Header,
  Input,
  Modal,
  Multiselect,
  Select,
  SelectProps,
  SpaceBetween,
  Table,
  Textarea,
} from '@cloudscape-design/components';
import PermissionList from '../PermissionList';
import { useCallback, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';

import { useBackend } from '../../hooks/useBackend';
import { useCanCall } from '../../hooks/useCanCall';
import { migrationRolePurpose } from '../../i18n/predefined-copy';

interface RoleSummary {
  id: string;
  name: string;
  description: string | null;
  source: 'platform' | 'custom';
  /** Set for the code-owned role (Migration Admin); null for everything else. */
  templateKey: string | null;
  permissions: string[];
}

/**
 * Roles and members of one migration (R4).
 *
 * Two permissions divide the work, exactly as the backend's policy table does:
 * `migration:role.manage` for what the roles *are*, `migration:role.assign` for who
 * holds them. A Migration Admin holds both; a user granted only the second can add
 * people to existing roles without being able to redefine what those roles grant.
 *
 * Predefined roles (Migration Admin, copied from the code-owned template at creation
 * — O3) are shown but not editable: the boot reconciliation would overwrite an edit,
 * so offering one would be a lie. The control is disabled rather than hidden, since a
 * disabled control explains the boundary where a missing one does not.
 */
export function MigrationAccess({ migrationId }: { migrationId: string }) {
  const { t } = useTranslation('migrations');
  const api = useBackend();
  const queryClient = useQueryClient();
  // By call, not by permission name, so these cannot drift from the policy table.
  const canCall = useCanCall(migrationId);
  const canManageRoles = canCall('permissions.listMigrationRoles');
  const canAssign = canCall('permissions.assignMigrationRole');
  const canManagePermissions = canCall('permissions.createMigrationPermission');

  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<RoleSummary | null>(null);
  const [creating, setCreating] = useState(false);
  const [draftName, setDraftName] = useState('');
  const [draftDescription, setDraftDescription] = useState('');
  const [draftPermissions, setDraftPermissions] = useState<
    readonly SelectProps.Option[]
  >([]);
  const [selectedRole, setSelectedRole] = useState<SelectProps.Option | null>(
    null,
  );
  const [selectedUser, setSelectedUser] = useState<SelectProps.Option | null>(
    null,
  );

  const rolesQuery = useQuery({
    ...api.permissions.listMigrationRoles.queryOptions({ migrationId }),
    enabled: canManageRoles,
  });
  const membersQuery = useQuery({
    ...api.permissions.listMigrationMembers.queryOptions({ migrationId }),
    enabled: canAssign,
  });
  const usersQuery = useQuery({
    ...api.permissions.listUsers.queryOptions({ migrationId }),
    enabled: canAssign,
  });
  const choicesQuery = useQuery({
    ...api.permissions.listPermissionChoices.queryOptions({ migrationId }),
    enabled: canManageRoles,
  });

  const invalidate = useCallback(() => {
    for (const key of [
      api.permissions.listMigrationRoles.queryKey({ migrationId }),
      api.permissions.listMigrationMembers.queryKey({ migrationId }),
    ]) {
      queryClient.invalidateQueries({ queryKey: key });
    }
  }, [api, migrationId, queryClient]);

  const onError = (err: { message: string }) => setError(err.message);
  const onDone = () => {
    setError(null);
    invalidate();
  };

  const createRole = useMutation({
    ...api.permissions.createMigrationRole.mutationOptions(),
    onSuccess: () => {
      setCreating(false);
      setDraftName('');
      setDraftDescription('');
      setDraftPermissions([]);
      onDone();
    },
    onError,
  });
  const setRolePermissions = useMutation({
    ...api.permissions.setMigrationRolePermissions.mutationOptions(),
    onSuccess: () => {
      setEditing(null);
      onDone();
    },
    onError,
  });
  const deleteRole = useMutation({
    ...api.permissions.deleteMigrationRole.mutationOptions(),
    onSuccess: onDone,
    onError,
  });
  const assignRole = useMutation({
    ...api.permissions.assignMigrationRole.mutationOptions(),
    onSuccess: () => {
      setSelectedUser(null);
      onDone();
    },
    onError,
  });
  const revokeRole = useMutation({
    ...api.permissions.revokeMigrationRole.mutationOptions(),
    onSuccess: onDone,
    onError,
  });

  const roles = rolesQuery.data?.roles ?? [];
  const members = membersQuery.data?.members ?? [];

  const permissionOptions = useMemo(
    () =>
      (choicesQuery.data?.permissions ?? []).map((choice) => ({
        label: choice.key,
        description: choice.description,
        value: choice.key,
      })),
    [choicesQuery.data],
  );

  const roleOptions = useMemo(
    () => roles.map((role) => ({ label: role.name, value: role.id })),
    [roles],
  );

  const userOptions = useMemo(
    () =>
      (usersQuery.data?.users ?? []).map((user) => ({
        label: user.email ?? user.userId,
        description: user.email ? user.userId : undefined,
        value: user.userId,
      })),
    [usersQuery.data],
  );

  const holders = useCallback(
    (roleId: string) =>
      members.filter((member) => member.roles.some((r) => r.id === roleId))
        .length,
    [members],
  );

  // Nothing to show: this migration's access is administered by someone else, and
  // the tab is not offered in that case — but a direct render should still explain
  // itself rather than showing empty tables.
  if (!canManageRoles && !canAssign) {
    return <Alert type="info">{t('access.noPermission')}</Alert>;
  }

  return (
    <SpaceBetween size="l">
      {error && (
        <Alert type="error" dismissible onDismiss={() => setError(null)}>
          {error}
        </Alert>
      )}

      {canManageRoles && (
        <Container
          header={
            <Header
              variant="h2"
              description={t('access.roles.description')}
              actions={
                <Button
                  variant="primary"
                  onClick={() => setCreating(true)}
                  disabled={!canManageRoles}
                >
                  {t('access.roles.create')}
                </Button>
              }
            >
              {t('access.roles.title')}
            </Header>
          }
        >
          <Table
            variant="embedded"
            // Wrap rather than truncate: bounding the columns is about width, not about hiding
            // what a role is for.
            wrapLines
            loading={rolesQuery.isLoading}
            loadingText={t('access.roles.loading')}
            items={roles}
            trackBy="id"
            columnDefinitions={[
              {
                id: 'name',
                header: t('access.roles.columns.name'),
                minWidth: 160,
                cell: (role) => (
                  <SpaceBetween size="xs" direction="horizontal">
                    <span>{role.name}</span>
                    {role.source === 'platform' && (
                      <Badge>{t('access.roles.predefined')}</Badge>
                    )}
                  </SpaceBetween>
                ),
              },
              {
                id: 'description',
                header: t('access.roles.columns.description'),
                // Same column, in the same place, and under the same name as the system
                // roles and role templates tables: a role means the same thing wherever
                // it is listed, so it is described the same way.
                maxWidth: 320,
                cell: (role) => migrationRolePurpose(t, role) ?? '—',
              },
              {
                id: 'permissions',
                header: t('access.roles.columns.permissions'),
                // Bounded rather than fixed: a table sizes a column to its content, so a
                // role with twenty permissions would otherwise take the whole width — but a
                // fixed width steals space from the actions column when the window narrows
                // (the help drawer opening was enough to collapse it to one letter a line).
                maxWidth: 360,
                // Floored as well, so a narrow window squeezes the column only so far: below
                // a key's own width the badges break mid-word (`migration:detai` / `ls.view`).
                minWidth: 240,
                cell: (role) => (
                  <PermissionList permissions={role.permissions} />
                ),
              },
              {
                id: 'holders',
                header: t('access.roles.columns.holders'),
                minWidth: 80,
                cell: (role) => (canAssign ? holders(role.id) : '—'),
              },
              {
                id: 'actions',
                header: '',
                // Enough for "Edit permissions" to read as words rather than as a column of
                // letters, however narrow the page gets.
                minWidth: 150,
                cell: (role) => (
                  <SpaceBetween size="xs" direction="horizontal">
                    <Button
                      variant="inline-link"
                      // Predefined roles are reconciled from code on every boot, so
                      // an edit here would not survive one.
                      disabled={role.source === 'platform'}
                      onClick={() => {
                        setEditing(role);
                        setDraftPermissions(
                          role.permissions.map((key) => ({
                            label: key,
                            value: key,
                          })),
                        );
                      }}
                    >
                      {t('access.roles.editPermissions')}
                    </Button>
                    <Button
                      variant="inline-link"
                      disabled={role.source === 'platform'}
                      loading={deleteRole.isPending}
                      onClick={() =>
                        deleteRole.mutate({ migrationId, roleId: role.id })
                      }
                    >
                      {t('access.roles.delete')}
                    </Button>
                  </SpaceBetween>
                ),
              },
            ]}
            empty={<Box variant="p">{t('access.roles.empty')}</Box>}
          />
        </Container>
      )}

      {canAssign && (
        <Container
          header={
            <Header variant="h2" description={t('access.members.description')}>
              {t('access.members.title')}
            </Header>
          }
        >
          <SpaceBetween size="m">
            <SpaceBetween size="xs" direction="horizontal" alignItems="end">
              <Select
                selectedOption={selectedRole}
                onChange={({ detail }) =>
                  setSelectedRole(detail.selectedOption)
                }
                options={roleOptions}
                placeholder={t('access.members.selectRole')}
                // The role list is a `role.manage` read, so a caller who may only
                // assign cannot populate it; they pick from the roles already held.
                statusType={rolesQuery.isLoading ? 'loading' : 'finished'}
              />
              <Select
                selectedOption={selectedUser}
                onChange={({ detail }) =>
                  setSelectedUser(detail.selectedOption)
                }
                options={userOptions}
                filteringType="auto"
                placeholder={t('access.members.selectUser')}
                statusType={usersQuery.isLoading ? 'loading' : 'finished'}
              />
              <Button
                variant="primary"
                disabled={!selectedRole?.value || !selectedUser?.value}
                loading={assignRole.isPending}
                onClick={() =>
                  assignRole.mutate({
                    migrationId,
                    roleId: String(selectedRole?.value),
                    userId: String(selectedUser?.value),
                  })
                }
              >
                {t('access.members.add')}
              </Button>
            </SpaceBetween>

            {usersQuery.data && !usersQuery.data.complete && (
              <Alert type="warning">
                {t('access.members.directoryPartial')}
              </Alert>
            )}

            <Table
              variant="embedded"
              loading={membersQuery.isLoading}
              loadingText={t('access.members.loading')}
              items={members}
              trackBy="userId"
              columnDefinitions={[
                {
                  id: 'user',
                  header: t('access.members.columns.user'),
                  cell: (member) => (
                    <SpaceBetween size="xs" direction="horizontal">
                      <span>{member.email ?? member.userId}</span>
                      {member.owner && (
                        <Badge color="green">{t('access.members.owner')}</Badge>
                      )}
                    </SpaceBetween>
                  ),
                },
                {
                  id: 'roles',
                  header: t('access.members.columns.roles'),
                  cell: (member) =>
                    member.roles.length
                      ? member.roles.map((role) => role.name).join(', ')
                      : // The owner needs no role row: ownership is what grants
                        // their permissions (R3).
                        t('access.members.noRoles'),
                },
                {
                  id: 'actions',
                  header: '',
                  cell: (member) => (
                    <SpaceBetween size="xs" direction="horizontal">
                      {member.roles.map((role) => (
                        <Button
                          key={role.id}
                          variant="inline-link"
                          loading={revokeRole.isPending}
                          onClick={() =>
                            revokeRole.mutate({
                              migrationId,
                              roleId: role.id,
                              userId: member.userId,
                            })
                          }
                        >
                          {t('access.members.revoke', { role: role.name })}
                        </Button>
                      ))}
                    </SpaceBetween>
                  ),
                },
              ]}
              empty={<Box variant="p">{t('access.members.empty')}</Box>}
            />

            {members.some((member) => member.owner) && (
              <Box variant="small">{t('access.members.ownerNote')}</Box>
            )}
          </SpaceBetween>
        </Container>
      )}

      {canManagePermissions && (
        <Box variant="small">{t('access.customPermissionsNote')}</Box>
      )}

      <Modal
        visible={creating}
        onDismiss={() => setCreating(false)}
        header={t('access.roles.create')}
        footer={
          <Box float="right">
            <SpaceBetween size="xs" direction="horizontal">
              <Button variant="link" onClick={() => setCreating(false)}>
                {t('access.cancel')}
              </Button>
              <Button
                variant="primary"
                loading={createRole.isPending}
                disabled={!draftName.trim()}
                onClick={() =>
                  createRole.mutate({
                    migrationId,
                    name: draftName.trim(),
                    description: draftDescription.trim() || undefined,
                    permissions: draftPermissions.map((option) =>
                      String(option.value),
                    ),
                  })
                }
              >
                {t('access.roles.create')}
              </Button>
            </SpaceBetween>
          </Box>
        }
      >
        <Form>
          <SpaceBetween size="m">
            <FormField label={t('access.roles.nameLabel')}>
              <Input
                value={draftName}
                onChange={({ detail }) => setDraftName(detail.value)}
              />
            </FormField>
            <FormField label={t('access.roles.descriptionLabel')}>
              <Textarea
                value={draftDescription}
                onChange={({ detail }) => setDraftDescription(detail.value)}
              />
            </FormField>
            <FormField
              label={t('access.roles.permissionsLabel')}
              description={t('access.roles.permissionsHint')}
            >
              <Multiselect
                selectedOptions={draftPermissions}
                onChange={({ detail }) =>
                  setDraftPermissions(detail.selectedOptions)
                }
                options={permissionOptions}
                filteringType="auto"
                placeholder={t('access.roles.permissionsPlaceholder')}
                statusType={choicesQuery.isLoading ? 'loading' : 'finished'}
              />
            </FormField>
          </SpaceBetween>
        </Form>
      </Modal>

      <Modal
        visible={Boolean(editing)}
        onDismiss={() => setEditing(null)}
        header={editing?.name ?? ''}
        footer={
          <Box float="right">
            <SpaceBetween size="xs" direction="horizontal">
              <Button variant="link" onClick={() => setEditing(null)}>
                {t('access.cancel')}
              </Button>
              <Button
                variant="primary"
                loading={setRolePermissions.isPending}
                onClick={() =>
                  editing &&
                  setRolePermissions.mutate({
                    migrationId,
                    roleId: editing.id,
                    permissions: draftPermissions.map((option) =>
                      String(option.value),
                    ),
                  })
                }
              >
                {t('access.save')}
              </Button>
            </SpaceBetween>
          </Box>
        }
      >
        <FormField
          label={t('access.roles.permissionsLabel')}
          description={t('access.roles.permissionsHint')}
        >
          <Multiselect
            selectedOptions={draftPermissions}
            onChange={({ detail }) =>
              setDraftPermissions(detail.selectedOptions)
            }
            options={permissionOptions}
            filteringType="auto"
            placeholder={t('access.roles.permissionsPlaceholder')}
            statusType={choicesQuery.isLoading ? 'loading' : 'finished'}
          />
        </FormField>
      </Modal>
    </SpaceBetween>
  );
}

export default MigrationAccess;
