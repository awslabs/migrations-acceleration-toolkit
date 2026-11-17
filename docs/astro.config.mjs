/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';

export default defineConfig({
  site: 'https://mat-docs.example.com',
  outDir: './dist/docs',
  publicDir: './public',
  integrations: [
    starlight({
      title: {
        en: 'Migrations Acceleration Toolkit on AWS',
        ko: 'AWS 마이그레이션 가속화 툴킷',
        ja: 'AWS マイグレーション アクセラレーション ツールキット',
      },
      description: 'Migrations Acceleration Toolkit on AWS',
      defaultLocale: 'root',
      locales: {
        root: {
          label: 'English',
          lang: 'en',
        },
        ko: {
          label: '한국어',
          lang: 'ko',
        },
        ja: {
          label: '日本語',
          lang: 'ja',
        },
      },
      customCss: ['./src/styles/custom.css'],
      sidebar: [
        {
          label: 'Introduction',
          collapsed: true,
          items: [
            { label: 'What is MAT?', link: '/introduction/' },
            { label: 'Features and benefits', link: '/introduction/features/' },
            { label: 'Concepts', link: '/introduction/concepts/' },
          ],
        },
        {
          label: 'Getting started',
          collapsed: true,
          items: [{ label: 'Overview', link: '/getting-started/' }],
        },
        {
          label: 'Architecture',
          collapsed: true,
          items: [
            { label: 'Architecture overview', link: '/architecture/' },
            { label: 'Architecture details', link: '/architecture/details/' },
          ],
        },
        {
          label: 'Plan your deployment',
          collapsed: true,
          items: [
            { label: 'Overview', link: '/plan-deployment/' },
            { label: 'Cost', link: '/plan-deployment/cost/' },
            { label: 'Security', link: '/plan-deployment/security/' },
            { label: 'Quotas', link: '/plan-deployment/quotas/' },
          ],
        },
        {
          label: 'Deployment',
          collapsed: true,
          items: [
            { label: 'Prerequisites', link: '/deployment/prerequisites/' },
            { label: 'Set up your AWS account', link: '/deployment/setup/' },
            {
              label: 'Deploy using an EC2 instance',
              link: '/deployment/deploy-ec2instance/',
            },
            {
              label: 'Deploy from your computer',
              link: '/deployment/deploy-local/',
            },
          ],
        },
        {
          label: 'User guide',
          collapsed: true,
          items: [
            { label: 'Overview', link: '/userguide/' },
            { label: 'Logging into the web UI', link: '/userguide/logging/' },
            { label: 'Navigating the web UI', link: '/userguide/about-mat-ux/' },
            { label: 'Managing migrations', link: '/userguide/migration/' },
            { label: 'Monitoring tasks', link: '/userguide/my-tasks/' },
            { label: 'Using Metrics', link: '/userguide/metrics/' },
            { label: 'Working with Dashboards', link: '/userguide/dashboards/' },
            {
              label: 'Database migrations',
              collapsed: true,
              items: [
                {
                  label: 'Overview',
                  link: 'userguide/migration/',
                  translations: {
                    ja: '概要',
                    ko: '개요',
                  },
                },
                {
                  label: 'Starting a new migration',
                  link: 'userguide/start-new-migration/',
                  translations: {
                    ja: '概要',
                    ko: '개요'
                  }
                },
                {
                  label: 'Viewing migration details',
                  link: 'userguide/view-migration-details/',
                  translations: {
                    ja: '概要',
                    ko: '개요'
                  }
                },
                {
                  label: 'Task: Discover inventory',
                  link: 'userguide/migration-stage-1/',
                  translations: {
                    ja: '概要',
                    ko: '개요'
                  }
                },
                {
                  label: 'Task: Review inventory',
                  link: 'userguide/migration-stage-2/',
                  translations: {
                    ja: '概要',
                    ko: '개요'
                  }
                },
                {
                  label: 'Task: Assessment',
                  link: 'userguide/migration-stage-3/',
                  translations: {
                    ja: '概要',
                    ko: '개요'
                  }
                },
                {
                  label: 'Task: Review recommended migration',
                  link: 'userguide/migration-stage-4/',
                  translations: {
                    ja: '概要',
                    ko: '개요'
                  }
                },
                {
                  label: 'Task: Plan waves',
                  link: 'userguide/migration-stage-5/',
                  translations: {
                    ja: '概要',
                    ko: '개요'
                  }
                },
                {
                  label: 'Task: Start wave execution',
                  link: 'userguide/migration-stage-6/',
                  translations: {
                    ja: '概要',
                    ko: '개요'
                  }
                }
              ]
            },
            {
              label: 'Admin settings',
              collapsed: true,
              items: [
                {
                  label: 'Workflows',
                  link: 'userguide/admin/workflows/',
                  translations: {
                    ja: '概要',
                    ko: '개요',
                  },
                },
                {
                  label: 'Migration Engines',
                  link: 'userguide/admin/migration-engine/',
                  translations: {
                    ja: 'UI言語の変更',
                    ko: 'UI 언어 변경',
                  },
                },
                {
                  label: 'Migration role templates',
                  link: 'userguide/admin/manage-migration-role-templates/',
                  translations: {
                    ja: 'ロールと権限',
                    ko: '역할 및 권한',
                  },
                },
                {
                  label: 'System admin',
                  link: 'userguide/admin/manage-system-admin/',
                  translations: {
                    ja: 'システム設定の管理',
                    ko: '시스템 설정 관리',
                  },
                },
              ],
            },
          ],
        },
        {
          label: 'Troubleshooting',
          collapsed: true,
          items: [
            { label: 'Common Issues', link: '/troubleshooting/' },
            {
              label: 'Access control (operator runbook)',
              link: '/troubleshooting/access-control/',
            },
          ],
        },
        {
          label: 'Developer guide',
          collapsed: true,
          items: [{ label: 'Overview', link: '/developer/' }],
        },
        {
          label: 'Reference',
          collapsed: true,
          items: [{ label: 'Overview', link: '/api/' }],
        },
        {
          label: 'Resources',
          collapsed: true,
          items: [{ label: 'Overview', link: '/community/' }],
        },
      ],
    }),
  ],
  vite: {
    ssr: {
      // https://github.com/withastro/astro/issues/14117
      noExternal: ['zod'],
    },
  },
});