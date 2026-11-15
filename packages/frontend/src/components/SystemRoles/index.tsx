/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  Alert,
  Box,
  Button,
  Container,
  FormField,
  Header,
  Modal,
  Multiselect,
  Select,
  SelectProps,
  SpaceBetween,
  Table,
} from '@cloudscape-design/components';
import PermissionList from '../PermissionList';
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';

import { useBackend } from '../../hooks/useBackend';
import { useCanCall } from '../../hooks/useCanCall';
import { predefinedRolePurpose } from '../../i18n/predefined-copy';

/**
 * Who holds the predefined system roles, and granting or revoking them (R8).
 *
 * Most roles are **not** editable here: they are code-owned templates reconciled on
 * every boot (O1), so an edit would be silently overwritten. What an operator actually
 * needs from a console for those is the membership, which is what this manages.
 *
 * The exception is **Users**, the role every signed-in user holds. It is a floor rather
 * than a fixed set: an operator may add to it, and the permissions it ships with cannot
 * be removed. Its holders are not a list — "everyone" is the answer — so it offers no
 * grant or revoke, and the backend refuses both for it.
 *
 * Both halves are gated separately, matching the backend: the definitions need
 * `platform:role.manage`, the membership `platform:role.assign`. Hiding either is
 * cosmetic — the procedures refuse independently (R9).
 */
/** A system role as the roles read returns it. */
interface SystemRole {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly permissions: string[];
  /** True for the Users role: held by everyone, so it has no membership to manage. */
  readonly universal?: boolean;
  /** Present when an operator may add permissions; these cannot be removed. */
  readonly baselinePermissions?: string[];
}

export function SystemRoles() {
  const { t } = useTranslation('system-admin');
  const api = useBackend();
  const queryClient = useQueryClient();
  const canCall = useCanCall();
  const canAssign = canCall('permissions.assignSystemRole');

  const [selectedRole, setSelectedRole] = useState<SelectProps.Option | null>(
    null,
  );
  const [selectedUser, setSelectedUser] = useState<SelectProps.Option | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<SystemRole | null>(null);
  const [draftPermissions, setDraftPermissions] = useState<
    readonly SelectProps.Option[]
  >([]);

  const canManage = canCall('permissions.setSystemRolePermissions');
  const rolesQuery = useQuery(api.permissions.listSystemRoles.queryOptions());
  // The permissions an editable role may be given: the global half of the catalogue,
  // read from the same place the migration role editor reads its own choices.
  const choicesQuery = useQuery({
    ...api.permissions.listGlobalPermissionChoices.queryOptions(),
    enabled: canManage,
  });
  // Not requested at all without the permission: the point of gating a control is
  // to avoid making a call the backend would refuse.
  const membersQuery = useQuery({
    ...api.permissions.listSystemRoleMembers.queryOptions(),
    enabled: canAssign,
  });
  const usersQuery = useQuery({
    ...api.permissions.listSystemUsers.queryOptions(),
    enabled: canAssign,
  });

  const invalidateMembers = () =>
    queryClient.invalidateQueries({
      queryKey: api.permissions.listSystemRoleMembers.queryKey(),
    });

  const assign = useMutation({
    ...api.permissions.assignSystemRole.mutationOptions(),
    onSuccess: () => {
      setError(null);
      setSelectedUser(null);
      invalidateMembers();
    },
    onError: (err) => setError(err.message),
  });
  const revoke = useMutation({
    ...api.permissions.revokeSystemRole.mutationOptions(),
    onSuccess: () => {
      setError(null);
      invalidateMembers();
    },
    onError: (err) => setError(err.message),
  });
  const setPermissions = useMutation({
    ...api.permissions.setSystemRolePermissions.mutationOptions(),
    onSuccess: () => {
      setError(null);
      setEditing(null);
      return queryClient.invalidateQueries({
        queryKey: api.permissions.listSystemRoles.queryKey(),
      });
    },
    onError: (err) => setError(err.message),
  });

  const roles: SystemRole[] = rolesQuery.data?.roles ?? [];
  const members = membersQuery.data?.members ?? [];
  const groupMappings = membersQuery.data?.groupMappings ?? [];

  // A role everyone already holds is not grantable, so it is not offered here. The
  // backend refuses it too; this keeps the control from promising otherwise.
  const roleOptions = useMemo(
    () =>
      roles
        .filter((role) => !role.universal)
        .map((role) => ({ label: role.name, value: role.id })),
    [roles],
  );

  // The baseline is not offered here at all: Cloudscape renders a dismiss control on a
  // token even for a disabled option, so a "locked" token would show an × that silently
  // put it back. The permissions that cannot be removed are shown above the field
  // instead, and the control holds only what an operator added.
  const permissionOptions: SelectProps.Option[] = useMemo(() => {
    const baseline = new Set(editing?.baselinePermissions ?? []);
    return (choicesQuery.data?.permissions ?? [])
      .filter((choice) => !baseline.has(choice.key))
      .map((choice) => ({
        value: choice.key,
        label: choice.key,
        description: choice.description,
      }));
  }, [choicesQuery.data?.permissions, editing?.baselinePermissions]);

  const userOptions = useMemo(
    () =>
      (usersQuery.data?.users ?? []).map((user) => ({
        label: user.email ?? user.userId,
        description: user.email ? user.userId : undefined,
        value: user.userId,
      })),
    [usersQuery.data],
  );

  const memberRows = useMemo(
    () =>
      members.flatMap((member) =>
        member.roles.map((role) => ({
          key: `${member.userId}:${role.id}`,
          userId: member.userId,
          email: member.email,
          roleId: role.id,
          roleName: role.name,
        })),
      ),
    [members],
  );

  const canGrant = Boolean(selectedRole?.value && selectedUser?.value);

  return (
    <SpaceBetween size="l">
      {error && (
        <Alert type="error" dismissible onDismiss={() => setError(null)}>
          {error}
        </Alert>
      )}

      <Container
        header={
          <Header variant="h2" description={t('systemRoles.description')}>
            {t('systemRoles.title')}
          </Header>
        }
      >
        <Table
          variant="embedded"
          // Wrap rather than truncate: bounding the columns is about width, not about hiding
          // what a role is for.
          wrapLines
          loading={rolesQuery.isLoading}
          loadingText={t('systemRoles.loadingRoles')}
          items={roles}
          columnDefinitions={[
            {
              id: 'name',
              header: t('systemRoles.columns.role'),
              cell: (role) => role.name,
            },
            {
              id: 'description',
              header: t('systemRoles.columns.description'),
              // Bounded too, or it takes the slack and leaves the permissions column at its
              // floor — which is where the long keys start breaking mid-word.
              maxWidth: 360,
              // The purpose follows the UI language; the name above does not. These
              // roles are code-owned, so what is stored is always the canonical
              // English and the translation can win outright.
              cell: (role) => predefinedRolePurpose(t, role) ?? '—',
            },
            {
              id: 'permissions',
              header: t('systemRoles.columns.permissions'),
              // Same reasoning as the per-migration roles table: bounded, not fixed.
              maxWidth: 360,
              // Floored as well, so a narrow window squeezes the column only so far: below a
              // key's own width the badges would break mid-word (`migration:detai` / `ls.view`).
              minWidth: 240,
              cell: (role) => <PermissionList permissions={role.permissions} />,
            },
            {
              id: 'holders',
              header: t('systemRoles.columns.holders'),
              cell: (role) =>
                role.universal
                  ? // Not a count: there are no assignments to count, and the answer
                    // would be "however many people can sign in".
                    t('systemRoles.everyone')
                  : canAssign
                    ? memberRows.filter((row) => row.roleId === role.id).length
                    : '—',
            },
            {
              id: 'actions',
              header: '',
              minWidth: 160,
              cell: (role) =>
                role.baselinePermissions ? (
                  <Button
                    variant="inline-link"
                    disabled={!canManage}
                    onClick={() => {
                      setEditing(role);
                      // Only what was added: the baseline is shown separately and
                      // merged back in on save.
                      const baseline = new Set(role.baselinePermissions ?? []);
                      setDraftPermissions(
                        [...role.permissions]
                          .filter((key) => !baseline.has(key))
                          .sort()
                          .map((key) => ({ label: key, value: key })),
                      );
                    }}
                  >
                    {t('systemRoles.editPermissions')}
                  </Button>
                ) : (
                  // Said rather than left blank: an operator wondering why only one
                  // role can be edited gets the reason in place.
                  <Box variant="small" color="text-status-inactive">
                    {t('systemRoles.codeOwned')}
                  </Box>
                ),
            },
          ]}
          empty={<Box variant="p">{t('systemRoles.noRoles')}</Box>}
        />
      </Container>

      {editing && (
        <Modal
          visible
          onDismiss={() => setEditing(null)}
          header={t('systemRoles.editHeader', { role: editing.name })}
          footer={
            <Box float="right">
              <SpaceBetween size="xs" direction="horizontal">
                <Button variant="link" onClick={() => setEditing(null)}>
                  {t('systemRoles.cancel')}
                </Button>
                <Button
                  variant="primary"
                  loading={setPermissions.isPending}
                  onClick={() =>
                    setPermissions.mutate({
                      roleId: editing.id,
                      permissions: [
                        ...(editing.baselinePermissions ?? []),
                        ...draftPermissions.map((option) =>
                          String(option.value),
                        ),
                      ],
                    })
                  }
                >
                  {t('systemRoles.save')}
                </Button>
              </SpaceBetween>
            </Box>
          }
        >
          <SpaceBetween size="m">
            <Box variant="p">
              {t('systemRoles.editIntro', { role: editing.name })}
            </Box>
            <FormField
              label={t('systemRoles.alwaysGranted')}
              description={t('systemRoles.baselineHint')}
            >
              <PermissionList permissions={editing.baselinePermissions ?? []} />
            </FormField>
            <FormField
              label={t('systemRoles.addedPermissions')}
              description={t('systemRoles.addedHint')}
            >
              <Multiselect
                selectedOptions={draftPermissions}
                onChange={({ detail }) =>
                  setDraftPermissions(detail.selectedOptions)
                }
                options={permissionOptions}
                filteringType="auto"
                placeholder={t('systemRoles.permissionsPlaceholder')}
                statusType={choicesQuery.isLoading ? 'loading' : 'finished'}
              />
            </FormField>
          </SpaceBetween>
        </Modal>
      )}

      {canAssign && (
        <Container
          header={
            <Header variant="h2" description={t('systemRoles.membersHint')}>
              {t('systemRoles.membersTitle')}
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
                placeholder={t('systemRoles.selectRole')}
              />
              <Select
                selectedOption={selectedUser}
                onChange={({ detail }) =>
                  setSelectedUser(detail.selectedOption)
                }
                options={userOptions}
                filteringType="auto"
                placeholder={t('systemRoles.selectUser')}
                statusType={usersQuery.isLoading ? 'loading' : 'finished'}
              />
              <Button
                variant="primary"
                disabled={!canGrant}
                loading={assign.isPending}
                onClick={() =>
                  assign.mutate({
                    roleId: String(selectedRole?.value),
                    userId: String(selectedUser?.value),
                  })
                }
              >
                {t('systemRoles.grant')}
              </Button>
            </SpaceBetween>

            {usersQuery.data && !usersQuery.data.complete && (
              // Said plainly rather than shown as a short list: the directory read
              // failed, so "these are the users" would be wrong.
              <Alert type="warning">{t('systemRoles.directoryPartial')}</Alert>
            )}

            <Table
              variant="embedded"
              loading={membersQuery.isLoading}
              loadingText={t('systemRoles.loadingMembers')}
              items={memberRows}
              trackBy="key"
              columnDefinitions={[
                {
                  id: 'user',
                  header: t('systemRoles.columns.user'),
                  cell: (row) => row.email ?? row.userId,
                },
                {
                  id: 'role',
                  header: t('systemRoles.columns.role'),
                  cell: (row) => row.roleName,
                },
                {
                  id: 'actions',
                  header: '',
                  cell: (row) => (
                    <Button
                      variant="inline-link"
                      loading={revoke.isPending}
                      onClick={() =>
                        revoke.mutate({
                          roleId: row.roleId,
                          userId: row.userId,
                        })
                      }
                    >
                      {t('systemRoles.revoke')}
                    </Button>
                  ),
                },
              ]}
              empty={<Box variant="p">{t('systemRoles.noMembers')}</Box>}
            />

            {groupMappings.length > 0 && (
              // Not revocable here, so it is stated as the rule it is: the Cognito
              // group is where the role comes from, and deleting an assignment row
              // would change nothing.
              <Alert type="info" header={t('systemRoles.groupMappingsTitle')}>
                <SpaceBetween size="xxs">
                  {groupMappings.map((mapping) => (
                    <Box key={`${mapping.groupName}:${mapping.roleId}`}>
                      {t('systemRoles.groupMapping', {
                        group: mapping.groupName,
                        role: mapping.roleName,
                      })}
                    </Box>
                  ))}
                </SpaceBetween>
              </Alert>
            )}
          </SpaceBetween>
        </Container>
      )}
    </SpaceBetween>
  );
}

export default SystemRoles;
