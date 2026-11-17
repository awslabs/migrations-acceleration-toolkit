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
      },
      description: 'Migrations Acceleration Toolkit on AWS',
      defaultLocale: 'root',
      locales: {
        root: {
          label: 'English',
          lang: 'en',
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
                  link: 'userguide/migration/'
                },
                {
                  label: 'Starting a new migration',
                  link: 'userguide/start-new-migration/'
                },
                {
                  label: 'Viewing migration details',
                  link: 'userguide/view-migration-details/'
                },
                {
                  label: 'Task: Discover inventory',
                  link: 'userguide/migration-stage-1/'
                },
                {
                  label: 'Task: Review inventory',
                  link: 'userguide/migration-stage-2/'
                },
                {
                  label: 'Task: Assessment',
                  link: 'userguide/migration-stage-3/'
                },
                {
                  label: 'Task: Review recommended migration',
                  link: 'userguide/migration-stage-4/'
                },
                {
                  label: 'Task: Plan waves',
                  link: 'userguide/migration-stage-5/'
                },
                {
                  label: 'Task: Start wave execution',
                  link: 'userguide/migration-stage-6/'
                }
              ]
            },
            {
              label: 'Admin settings',
              collapsed: true,
              items: [
                {
                  label: 'Workflows',
                  link: 'userguide/admin/workflows/'
                },
                {
                  label: 'Migration Engines',
                  link: 'userguide/admin/migration-engine/'
                },
                {
                  label: 'Migration role templates',
                  link: 'userguide/admin/manage-migration-role-templates/'
                },
                {
                  label: 'System admin',
                  link: 'userguide/admin/manage-system-admin/'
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