/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { useLocation } from '@tanstack/react-router';
import { getHelpContent, getHelpTopicContent } from './help-content';
import { useAppLayout } from '../../hooks/useAppLayout';

export default function HelpDrawer() {
  const { pathname } = useLocation();
  const { helpTopic, helpContent } = useAppLayout();
  // An info icon on the page asks for a topic — or, where the page documents
  // itself (a pilet's own vocabulary), hands over the panel to show. The
  // drawer's own trigger asks for whatever the current route documents.
  const topicContent = helpTopic ? getHelpTopicContent(helpTopic) : undefined;
  return helpContent ?? topicContent ?? getHelpContent(pathname);
}
