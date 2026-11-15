/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { useState, useCallback, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import ace from 'ace-code';
// Register all ace modes via the ESM resolver (uses setModuleLoader for lazy loading)
import 'ace-code/esm-resolver';

// Disable the ace worker — required in bundled environments where the worker
// script URL cannot be resolved. Without this, ace throws "loader is not configured".
(ace.config as any).set('useWorker', false);
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import CodeEditor from '@cloudscape-design/components/code-editor';
import Grid from '@cloudscape-design/components/grid';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Spinner from '@cloudscape-design/components/spinner';
import TreeView from '@cloudscape-design/components/tree-view';
import Icon from '@cloudscape-design/components/icon';
import { CodeView } from '@cloudscape-design/code-view';
import typescriptHighlight from '@cloudscape-design/code-view/highlight/typescript';
import jsonHighlight from '@cloudscape-design/code-view/highlight/json';
import markdownHighlight from '@cloudscape-design/code-view/highlight/markdown';
import yamlHighlight from '@cloudscape-design/code-view/highlight/yaml';

// ─── Types ───────────────────────────────────────────────────────────────────

export interface FileEntry {
  path: string;
  size: number;
  isDirectory: boolean;
}

interface TreeNode {
  id: string;
  content: string;
  iconName: string;
  filePath?: string;
  nestedItems?: TreeNode[];
}

// ─── Syntax Highlighting ─────────────────────────────────────────────────────

export function getHighlightForFile(filePath: string) {
  const ext = filePath.split('.').pop()?.toLowerCase();
  switch (ext) {
    case 'ts':
    case 'tsx':
    case 'js':
    case 'jsx':
    case 'tf':
      // Terraform HCL uses a syntax similar enough to TypeScript for highlighting
      return typescriptHighlight;
    case 'json':
    case 'tfvars':
      return jsonHighlight;
    case 'md':
      return markdownHighlight;
    case 'yml':
    case 'yaml':
      return yamlHighlight;
    default:
      return undefined;
  }
}

/**
 * Map file extension to an ace language mode name for CodeEditor.
 */
function getAceLanguage(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase();
  switch (ext) {
    case 'ts':
    case 'tsx':
      return 'typescript';
    case 'js':
    case 'jsx':
      return 'javascript';
    case 'json':
    case 'tfvars':
      return 'json';
    case 'md':
      return 'markdown';
    case 'yml':
    case 'yaml':
      return 'yaml';
    case 'tf':
      return 'terraform';
    default:
      return 'text';
  }
}

// ─── File Tree Builder ───────────────────────────────────────────────────────

function buildFileTree(files: FileEntry[]): TreeNode[] {
  interface InternalNode {
    id: string;
    content: string;
    iconName: string;
    filePath?: string;
    children: Map<string, InternalNode>;
  }

  const root = new Map<string, InternalNode>();

  for (const file of files) {
    if (file.isDirectory) continue;

    const parts = file.path.split('/');
    let currentLevel = root;

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const isFile = i === parts.length - 1;
      const id = parts.slice(0, i + 1).join('/');

      if (!currentLevel.has(part)) {
        currentLevel.set(part, {
          id,
          content: part,
          iconName: isFile ? 'file' : 'folder',
          filePath: isFile ? file.path : undefined,
          children: new Map(),
        });
      }

      if (!isFile) {
        currentLevel = currentLevel.get(part)!.children;
      }
    }
  }

  function toTreeNodes(map: Map<string, InternalNode>): TreeNode[] {
    const nodes: TreeNode[] = [];
    const sorted = Array.from(map.values()).sort((a, b) => {
      const aIsFolder = a.children.size > 0;
      const bIsFolder = b.children.size > 0;
      if (aIsFolder !== bIsFolder) return aIsFolder ? -1 : 1;
      return a.content.localeCompare(b.content);
    });

    for (const node of sorted) {
      const treeNode: TreeNode = {
        id: node.id,
        content: node.content,
        iconName: node.children.size > 0 ? 'folder' : 'file',
        filePath: node.filePath,
      };
      if (node.children.size > 0) {
        treeNode.nestedItems = toTreeNodes(node.children);
      }
      nodes.push(treeNode);
    }
    return nodes;
  }

  return toTreeNodes(root);
}

function getAllFolderIds(nodes: TreeNode[]): string[] {
  const ids: string[] = [];
  for (const node of nodes) {
    if (node.nestedItems && node.nestedItems.length > 0) {
      ids.push(node.id);
      ids.push(...getAllFolderIds(node.nestedItems));
    }
  }
  return ids;
}

// ─── IacCodeViewer Component ─────────────────────────────────────────────────

interface IacCodeViewerProps {
  /** List of files to display in the tree */
  files: FileEntry[];
  /** Currently selected file path */
  selectedFile: string | null;
  /** Called when user selects a file */
  onSelectFile: (path: string) => void;
  /** Content of the currently selected file */
  fileContent: string;
  /** Whether the file content is loading */
  loadingFile: boolean;
  /** Whether editing is enabled */
  editable?: boolean;
  /** Called when user saves an edited file */
  onSaveFile?: (filePath: string, content: string) => void;
  /** Whether a save is in progress */
  savingFile?: boolean;
}

const IacCodeViewer: React.FC<IacCodeViewerProps> = ({
  files,
  selectedFile,
  onSelectFile,
  fileContent,
  loadingFile,
  editable = false,
  onSaveFile,
  savingFile = false,
}) => {
  const { t } = useTranslation('engine-database');
  const [expandedItems, setExpandedItems] = useState<string[]>([]);
  const [isEditing, setIsEditing] = useState(false);
  const [editedContent, setEditedContent] = useState('');

  const treeItems = useMemo(() => buildFileTree(files), [files]);

  // Expand all folders by default when tree is first loaded
  useEffect(() => {
    if (treeItems.length > 0 && expandedItems.length === 0) {
      setExpandedItems(getAllFolderIds(treeItems));
    }
  }, [treeItems, expandedItems.length]);

  // Reset edit state when file changes
  useEffect(() => {
    setIsEditing(false);
    setEditedContent(fileContent);
  }, [selectedFile, fileContent]);

  const handleEditClick = useCallback(() => {
    setEditedContent(fileContent);
    setIsEditing(true);
  }, [fileContent]);

  const handleSave = useCallback(() => {
    if (selectedFile && onSaveFile) {
      onSaveFile(selectedFile, editedContent);
    }
  }, [selectedFile, editedContent, onSaveFile]);

  const handleCancelEdit = useCallback(() => {
    setIsEditing(false);
    setEditedContent(fileContent);
  }, [fileContent]);

  return (
    <Grid
      gridDefinition={[
        { colspan: { default: 12, s: 3 } },
        { colspan: { default: 12, s: 9 } },
      ]}
    >
      {/* File Tree Sidebar */}
      <div style={{ maxHeight: '600px', overflowY: 'auto' }}>
        <TreeView
          items={treeItems}
          expandedItems={expandedItems}
          getItemId={(item) => item.id}
          getItemChildren={(item) => item.nestedItems ?? []}
          renderItem={(item) => ({
            icon: (
              <Icon
                name={item.iconName as any}
                variant={
                  item.filePath && item.filePath === selectedFile
                    ? 'normal'
                    : 'subtle'
                }
              />
            ),
            content: (
              <span
                onClick={() => {
                  if (item.filePath) {
                    onSelectFile(item.filePath);
                  }
                }}
                style={{
                  cursor: item.filePath ? 'pointer' : 'default',
                  fontWeight:
                    item.filePath && item.filePath === selectedFile
                      ? 'bold'
                      : 'normal',
                  color:
                    item.filePath && item.filePath === selectedFile
                      ? '#0972d3'
                      : 'inherit',
                }}
              >
                {item.content}
              </span>
            ),
          })}
          onItemToggle={({ detail }) =>
            setExpandedItems((prev) =>
              detail.expanded
                ? [...prev, detail.item.id]
                : prev.filter((id) => id !== detail.item.id),
            )
          }
          ariaLabel={t('iacCodeViewer.fileTreeAriaLabel')}
        />
      </div>

      {/* Code Viewer / Editor Panel */}
      <div>
        {selectedFile ? (
          <SpaceBetween size="s">
            {/* File path + edit controls */}
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
              }}
            >
              <Box variant="code" fontSize="body-s">
                {selectedFile}
              </Box>
              {editable && (
                <div>
                  {isEditing ? (
                    <SpaceBetween direction="horizontal" size="xs">
                      <Button variant="link" onClick={handleCancelEdit}>
                        {t('common.cancel')}
                      </Button>
                      <Button
                        variant="primary"
                        onClick={handleSave}
                        loading={savingFile}
                        disabled={editedContent === fileContent}
                      >
                        {t('common.save')}
                      </Button>
                    </SpaceBetween>
                  ) : (
                    <Button
                      variant="normal"
                      iconName="edit"
                      onClick={handleEditClick}
                    >
                      {t('common.edit')}
                    </Button>
                  )}
                </div>
              )}
            </div>

            {loadingFile ? (
              <Box textAlign="center" padding="l">
                <Spinner size="large" />
              </Box>
            ) : isEditing ? (
              <CodeEditor
                ace={ace}
                value={editedContent}
                language={getAceLanguage(selectedFile) as any}
                onDelayedChange={({ detail }) => setEditedContent(detail.value)}
                preferences={{}}
                onPreferencesChange={() => {}}
                i18nStrings={{
                  loadingState: t('codeEditor.loadingState'),
                  errorState: t('codeEditor.errorState'),
                  errorStateRecovery: t('codeEditor.errorStateRecovery'),
                  editorGroupAriaLabel: t('codeEditor.editorGroupAriaLabel'),
                  statusBarGroupAriaLabel: t(
                    'codeEditor.statusBarGroupAriaLabel',
                  ),
                  cursorPosition: (row, column) =>
                    t('codeEditor.cursorPosition', { row, column }),
                  errorsTab: t('codeEditor.errorsTab'),
                  warningsTab: t('codeEditor.warningsTab'),
                  preferencesButtonAriaLabel: t(
                    'codeEditor.preferencesButtonAriaLabel',
                  ),
                  paneCloseButtonAriaLabel: t(
                    'codeEditor.paneCloseButtonAriaLabel',
                  ),
                  preferencesModalHeader: t(
                    'codeEditor.preferencesModalHeader',
                  ),
                  preferencesModalCancel: t(
                    'codeEditor.preferencesModalCancel',
                  ),
                  preferencesModalConfirm: t(
                    'codeEditor.preferencesModalConfirm',
                  ),
                  preferencesModalWrapLines: t(
                    'codeEditor.preferencesModalWrapLines',
                  ),
                  preferencesModalTheme: t('codeEditor.preferencesModalTheme'),
                  preferencesModalLightThemes: t(
                    'codeEditor.preferencesModalLightThemes',
                  ),
                  preferencesModalDarkThemes: t(
                    'codeEditor.preferencesModalDarkThemes',
                  ),
                }}
              />
            ) : (
              <div
                style={{
                  maxHeight: '550px',
                  overflowY: 'auto',
                  border: '1px solid #e9ebed',
                  borderRadius: '8px',
                }}
              >
                <CodeView
                  content={fileContent}
                  lineNumbers={true}
                  highlight={getHighlightForFile(selectedFile)}
                />
              </div>
            )}
          </SpaceBetween>
        ) : (
          <Box textAlign="center" padding="l" color="text-body-secondary">
            {t('iacCodeViewer.selectFilePrompt')}
          </Box>
        )}
      </div>
    </Grid>
  );
};

export default IacCodeViewer;
