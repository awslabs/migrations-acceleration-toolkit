/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  DEFAULT_LICENSE_ALLOWLIST,
  npmCollector,
  pythonCollector,
} from '@aws/nx-plugin/sdk/license';
import { AwsNxPluginConfig } from '@aws/nx-plugin';

export default {
  iac: { provider: 'CDK' },
  tags: ['PACE-MAT'],
  license: {
    dependencies: {
      allow: DEFAULT_LICENSE_ALLOWLIST,
      collectors: [npmCollector(), pythonCollector()],
      exceptions: [
        {
          package: '@modelcontextprotocol/inspector',
          reason:
            'MCP project is licensed Apache-2.0 / MIT. Tarball omits the LICENSE file.',
          spdx: 'Apache-2.0',
        },
        {
          package: '@modelcontextprotocol/inspector-cli',
          reason:
            'MCP project is licensed Apache-2.0 / MIT. Tarball omits the LICENSE file.',
          spdx: 'Apache-2.0',
        },
        {
          package: '@modelcontextprotocol/inspector-server',
          reason:
            'MCP project is licensed Apache-2.0 / MIT. Tarball omits the LICENSE file.',
          spdx: 'Apache-2.0',
        },
        {
          package: '@modelcontextprotocol/inspector-client',
          reason:
            'MCP project is licensed Apache-2.0 / MIT. Tarball omits the LICENSE file.',
          spdx: 'Apache-2.0',
        },
        {
          package: 'bpmn-js',
          reason: 'MIT with additional clause to display "bpmn.io" watermark',
        },
        {
          package: 'mat.agents',
          reason:
            'First-party package (Apache-2.0). pyproject.toml omits license classifier.',
          spdx: 'Apache-2.0',
        },
      ],
    },
    source: {
      spdx: 'Apache-2.0',
      copyrightHolder: 'Amazon.com, Inc. or its affiliates',
      header: {
        content: {
          lines: [
            'Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.',
            'SPDX-License-Identifier: Apache-2.0',
          ],
        },
        format: {
          '**/*.{js,ts,jsx,tsx,mjs,mts}': {
            blockStart: '/**',
            lineStart: ' * ',
            blockEnd: ' */',
          },
          '**/*.{py,sh,tf}': {
            blockStart: '#',
            lineStart: '# ',
            blockEnd: '#',
          },
        },
        exclude: ['**/*.gen.*', '**/node_modules/**'],
      },
    },
  },
} satisfies AwsNxPluginConfig;
