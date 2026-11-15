/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * useAceAnnotations Hook
 *
 * Validates XML using fast-xml-parser and pushes error annotations into
 * the Ace editor session managed by Cloudscape's CodeEditor component.
 *
 * Usage:
 *   const { containerRef, annotations } = useAceAnnotations(xml);
 *   <div ref={containerRef}>
 *     <CodeEditor ... />
 *   </div>
 */
import ace from 'ace-code';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { Ace } from 'ace-builds';
import { XMLValidator } from 'fast-xml-parser';

function validateXml(xml: string): Ace.Annotation[] {
  if (!xml || typeof xml !== 'string' || !xml.trim()) return [];
  const result = XMLValidator.validate(xml, { allowBooleanAttributes: true });
  if (result === true) return [];
  return [
    {
      row: result.err.line - 1,
      column: result.err.col,
      type: 'error',
      text: result.err.msg,
    },
  ];
}

export function useAceAnnotations(xml: string) {
  const editorInstanceRef = useRef<ReturnType<typeof ace.edit> | null>(null);
  const containerElRef = useRef<HTMLDivElement | null>(null);
  const observerRef = useRef<MutationObserver | null>(null);

  const annotations = useMemo(() => validateXml(xml), [xml]);

  const tryAttach = useCallback(() => {
    if (editorInstanceRef.current) return;
    const container = containerElRef.current;
    if (!container) return;
    const editorEl = container.querySelector('.ace_editor') as HTMLElement;
    if (!editorEl) return;
    editorInstanceRef.current = ace.edit(editorEl);
    editorInstanceRef.current.session.setAnnotations(annotations);
    observerRef.current?.disconnect();
  }, [annotations]);

  const containerRef = useCallback(
    (node: HTMLDivElement | null) => {
      observerRef.current?.disconnect();
      editorInstanceRef.current = null;
      containerElRef.current = node;
      if (!node) return;
      const editorEl = node.querySelector('.ace_editor') as HTMLElement;
      if (editorEl) {
        editorInstanceRef.current = ace.edit(editorEl);
        editorInstanceRef.current.session.setAnnotations(annotations);
        return;
      }
      observerRef.current = new MutationObserver(() => tryAttach());
      observerRef.current.observe(node, { childList: true, subtree: true });
    },
    [annotations, tryAttach],
  );

  useEffect(() => {
    editorInstanceRef.current?.session.setAnnotations(annotations);
  }, [annotations]);

  useEffect(() => {
    return () => {
      observerRef.current?.disconnect();
    };
  }, []);

  return { containerRef, annotations };
}
