/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import starlightLinksValidator from 'starlight-links-validator';

// https://astro.build/config
export default defineConfig({
  site: 'https://awslabs.github.io',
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
          ],
        },
        {
          label: 'Plan your deployment',
          collapsed: true,
          items: [
            { label: 'Overview', link: '/plan-deployment/' },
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
                },
                {
                  label: 'Data migration (Oracle)',
                  collapsed: true,
                  items: [
                    {
                      label: 'Data migration for Oracle databases',
                      link: 'userguide/data-migration/'
                    },
                    {
                      label: 'Task: Data migration settings',
                      link: 'userguide/data-migration/data-migration-settings/'
                    },
                    {
                      label: 'Task: Generate the IaC',
                      link: 'userguide/data-migration/generate-iac/'
                    },
                    {
                      label: 'Task: Review and refine the IaC',
                      link: 'userguide/data-migration/review-refine-iac/'
                    },
                    {
                      label: 'Task: Deploy infrastructure',
                      link: 'userguide/data-migration/deploy-infrastructure/'
                    },
                    {
                      label: 'Task: Stop the app and prepare the source DB (Data Pump)',
                      link: 'userguide/data-migration/stop-app-prepare-source/'
                    },
                    {
                      label: 'Task: Keep the app up and log source changes (Data Pump + DMS)',
                      link: 'userguide/data-migration/keep-app-log-changes/'
                    },
                    {
                      label: 'Task: Copy the source data to a file',
                      link: 'userguide/data-migration/copy-source-data/'
                    },
                    {
                      label: 'Task: Upload the data file to S3',
                      link: 'userguide/data-migration/upload-data-s3/'
                    },
                    {
                      label: 'Task: Load the data into the target RDS',
                      link: 'userguide/data-migration/load-data-target-rds/'
                    },
                    {
                      label: 'Task: Pause triggers and jobs on the target (Data Pump + DMS)',
                      link: 'userguide/data-migration/pause-triggers-jobs/'
                    },
                    {
                      label: 'Task: Start syncing changes to the target (Data Pump + DMS)',
                      link: 'userguide/data-migration/start-syncing/'
                    },
                    {
                      label: 'Task: Check how far the target is behind (Data Pump + DMS)',
                      link: 'userguide/data-migration/check-target-lag/'
                    },
                    {
                      label: 'Task: Approve starting the cutover (Data Pump + DMS)',
                      link: 'userguide/data-migration/approve-cutover/'
                    },
                    {
                      label: 'Task: Stop the application (downtime starts) (Data Pump + DMS)',
                      link: 'userguide/data-migration/stop-application/'
                    },
                    {
                      label: 'Task: Sync the last changes, then stop syncing (Data Pump + DMS)',
                      link: 'userguide/data-migration/sync-last-changes/'
                    },
                    {
                      label: 'Task: Compare source and target data',
                      link: 'userguide/data-migration/compare-source-target/'
                    },
                    {
                      label: 'Task: Review the results and decide on cutover',
                      link: 'userguide/data-migration/review-decide-cutover/'
                    },
                    {
                      label: 'Task: Bring the target database online',
                      link: 'userguide/data-migration/bring-target-online/'
                    },
                    {
                      label: 'Task: Switch the application connection string',
                      link: 'userguide/data-migration/switch-connection-string/'
                    }
                  ]
                },
                {
                  label: 'Data migration (SQL Server)',
                  collapsed: true,
                  items: [
                    {
                      label: 'Data migration for SQL Server databases',
                      link: 'userguide/data-migration-sql/'
                    },
                    {
                      label: 'Task: Deploy infrastructure',
                      link: 'userguide/data-migration-sql/deploy-infrastructure/'
                    },
                    {
                      label: 'Task: Set up the servers',
                      link: 'userguide/data-migration-sql/set-up-servers/'
                    },
                    {
                      label: 'Task: Check the servers',
                      link: 'userguide/data-migration-sql/check-servers/'
                    },
                    {
                      label: 'Task: Take the full backups',
                      link: 'userguide/data-migration-sql/take-full-backups/'
                    },
                    {
                      label: 'Task: Restore the full backups into RDS',
                      link: 'userguide/data-migration-sql/restore-full-backups/'
                    },
                    {
                      label: 'Task: Restore the log backups',
                      link: 'userguide/data-migration-sql/restore-log-backups/'
                    },
                    {
                      label: 'Task: Ready to cut over',
                      link: 'userguide/data-migration-sql/ready-to-cut-over/'
                    },
                    {
                      label: 'Task: Stop the applications',
                      link: 'userguide/data-migration-sql/stop-applications/'
                    },
                    {
                      label: 'Task: Take the final log backups',
                      link: 'userguide/data-migration-sql/take-final-log-backups/'
                    },
                    {
                      label: 'Task: Finish the restore',
                      link: 'userguide/data-migration-sql/finish-restore/'
                    },
                    {
                      label: 'Task: Switch the applications to RDS',
                      link: 'userguide/data-migration-sql/switch-applications/'
                    },
                    {
                      label: 'Task: Clean up',
                      link: 'userguide/data-migration-sql/clean-up/'
                    },
                    {
                      label: 'Migrate a server another way',
                      link: 'userguide/data-migration-sql/migrate-another-way/'
                    },
                  ]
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