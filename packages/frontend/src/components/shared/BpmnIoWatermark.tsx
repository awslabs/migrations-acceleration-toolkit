/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { MouseEvent } from 'react';
import {
  BPMNIO_IMG,
  open as openPoweredByLightbox,
} from 'bpmn-js/lib/util/PoweredByUtil';

export function BpmnIoWatermark() {
  const showLightbox = (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    openPoweredByLightbox();
  };

  return (
    <a
      href="http://bpmn.io"
      target="_blank"
      rel="noreferrer"
      className="bjs-powered-by xy-bpmn-watermark"
      title="Powered by bpmn.io"
      onClick={showLightbox}
      dangerouslySetInnerHTML={{ __html: BPMNIO_IMG }}
    />
  );
}
