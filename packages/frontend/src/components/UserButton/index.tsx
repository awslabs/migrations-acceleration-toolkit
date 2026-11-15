/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { useEffect, useState } from 'react';

import { TopNavigationProps } from '@cloudscape-design/components';
import { useMutation } from '@tanstack/react-query';
import { useBackend, useBackendClient } from '../../hooks/useBackend';

export function useUserMenuUtility(): TopNavigationProps.MenuDropdownUtility {
  const [userName, setUserName] = useState<string | undefined>();
  const backend = useBackendClient();
  const trpc = useBackend();

  useEffect(() => {
    const fetchUser = async () => {
      const user = await backend.users.getCurrentUser.query();
      setUserName(user?.name);
    };

    fetchUser();
  }, [backend]);

  const logout = useMutation({
    ...trpc.users.logOut.mutationOptions(),
    onSuccess: (data: { redirectUrl: string } | undefined) => {
      if (data?.redirectUrl) {
        window.location.href = data.redirectUrl;
      }
    },
  });

  return {
    type: 'menu-dropdown',
    text: userName,
    iconName: 'user-profile',
    items: [
      {
        id: 'signout',
        text: 'Sign out',
      },
    ],
    onItemClick: ({ detail }) => {
      if (detail.id === 'signout') {
        logout.mutate();
      }
    },
  };
}
