/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { useMemo, type FC } from 'react';
import { useTranslation } from 'react-i18next';
import Box from '@cloudscape-design/components/box';
import type { FileEntry } from './IacCodeViewer';

interface DetectedStacks {
  hasNetwork: boolean;
  hasRds: boolean;
  hasRdsCustom: boolean;
  hasEc2: boolean;
  hasMigration: boolean;
}

function detectStacks(files: FileEntry[]): DetectedStacks {
  const paths = files.map((f) => f.path);
  return {
    hasNetwork: paths.some((p) => p.includes('network-stack')),
    hasRds: paths.some(
      (p) => p.includes('rds-stack') && !p.includes('rds-custom'),
    ),
    hasRdsCustom: paths.some((p) => p.includes('rds-custom-stack')),
    hasEc2: paths.some((p) => p.includes('ec2-stack')),
    hasMigration: paths.some((p) => p.includes('migration-stack')),
  };
}

const COLORS = {
  vpc: '#232f3e',
  publicSubnet: '#e8f5e9',
  privateSubnet: '#e3f2fd',
  isolatedSubnet: '#f3e5f5',
  rds: '#2E73B8',
  ec2: '#ED7100',
  dms: '#8C4FFF',
  s3: '#3F8624',
  network: '#248814',
  arrow: '#545b64',
  resourceBg: '#ffffff',
  resourceBorder: '#d5dbdb',
  text: '#16191f',
  subText: '#5f6b7a',
};

const ResourceBox: FC<{
  x: number;
  y: number;
  width: number;
  height: number;
  label: string;
  accentColor: string;
}> = ({ x, y, width, height, label, accentColor }) => (
  <g>
    <rect
      x={x}
      y={y}
      width={width}
      height={height}
      rx={4}
      fill={COLORS.resourceBg}
      stroke={COLORS.resourceBorder}
      strokeWidth={1}
    />
    <rect x={x} y={y} width={4} height={height} rx={2} fill={accentColor} />
    <text
      x={x + width / 2}
      y={y + height / 2 + 2}
      fontSize={11}
      fontFamily="'Amazon Ember', Arial, sans-serif"
      fontWeight={500}
      fill={COLORS.text}
      textAnchor="middle"
      dominantBaseline="middle"
    >
      {label}
    </text>
  </g>
);

const Arrow: FC<{
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  dashed?: boolean;
}> = ({ x1, y1, x2, y2, dashed }) => (
  <line
    x1={x1}
    y1={y1}
    x2={x2}
    y2={y2}
    stroke={COLORS.arrow}
    strokeWidth={1.5}
    strokeDasharray={dashed ? '4 3' : undefined}
    markerEnd="url(#arrowhead)"
  />
);

interface ArchitectureDiagramProps {
  files: FileEntry[];
}

const ArchitectureDiagram: FC<ArchitectureDiagramProps> = ({ files }) => {
  const { t } = useTranslation('engine-database');
  const stacks = useMemo(() => detectStacks(files), [files]);

  if (
    !stacks.hasNetwork &&
    !stacks.hasRds &&
    !stacks.hasRdsCustom &&
    !stacks.hasEc2 &&
    !stacks.hasMigration
  ) {
    return (
      <Box textAlign="center" padding="l" color="text-body-secondary">
        {t('architectureDiagram.noStacksDetected')}
      </Box>
    );
  }

  const hasTarget = stacks.hasRds || stacks.hasRdsCustom || stacks.hasEc2;
  const targetLabel = stacks.hasRds
    ? t('architectureDiagram.rdsInstance')
    : stacks.hasRdsCustom
      ? t('architectureDiagram.rdsCustomInstance')
      : t('architectureDiagram.ec2Instance');
  const targetColor = stacks.hasEc2 ? COLORS.ec2 : COLORS.rds;

  const svgWidth = 880;
  const svgHeight = stacks.hasMigration ? 480 : 380;

  return (
    <div
      style={{
        width: '100%',
        overflowX: 'auto',
        padding: '16px 0',
      }}
    >
      <svg
        viewBox={`0 0 ${svgWidth} ${svgHeight}`}
        style={{ width: '100%', height: 'auto', minHeight: '360px' }}
      >
        <defs>
          <marker
            id="arrowhead"
            markerWidth={8}
            markerHeight={6}
            refX={7}
            refY={3}
            orient="auto"
          >
            <polygon points="0 0, 8 3, 0 6" fill={COLORS.arrow} />
          </marker>
        </defs>

        {/* Source Database (on-premises) */}
        <ResourceBox
          x={20}
          y={140}
          width={130}
          height={50}
          label={t('architectureDiagram.sourceDatabase')}
          accentColor={COLORS.arrow}
        />

        {/* VPC Boundary */}
        {stacks.hasNetwork && (
          <g>
            <rect
              x={180}
              y={30}
              width={680}
              height={320}
              rx={8}
              fill="#fafafa"
              stroke={COLORS.vpc}
              strokeWidth={2}
            />
            <text
              x={200}
              y={55}
              fontSize={13}
              fontFamily="'Amazon Ember', Arial, sans-serif"
              fontWeight={700}
              fill={COLORS.vpc}
            >
              {t('architectureDiagram.vpc')}
            </text>

            {/* Public Subnet */}
            <rect
              x={200}
              y={70}
              width={150}
              height={260}
              rx={4}
              fill={COLORS.publicSubnet}
              stroke="#a5d6a7"
              strokeWidth={1}
            />
            <text
              x={275}
              y={90}
              fontSize={10}
              fontFamily="'Amazon Ember', Arial, sans-serif"
              fontWeight={600}
              fill={COLORS.subText}
              textAnchor="middle"
            >
              {t('architectureDiagram.publicSubnet')}
            </text>

            {/* NAT Gateway */}
            <ResourceBox
              x={220}
              y={110}
              width={110}
              height={40}
              label={t('architectureDiagram.natGateway')}
              accentColor={COLORS.network}
            />

            {/* Private Subnet */}
            <rect
              x={370}
              y={70}
              width={210}
              height={260}
              rx={4}
              fill={COLORS.privateSubnet}
              stroke="#90caf9"
              strokeWidth={1}
            />
            <text
              x={475}
              y={90}
              fontSize={10}
              fontFamily="'Amazon Ember', Arial, sans-serif"
              fontWeight={600}
              fill={COLORS.subText}
              textAnchor="middle"
            >
              {t('architectureDiagram.privateSubnet')}
            </text>

            {/* DMS Resources in private subnet */}
            {stacks.hasMigration && (
              <g>
                <ResourceBox
                  x={390}
                  y={110}
                  width={170}
                  height={40}
                  label={t('architectureDiagram.dmsReplication')}
                  accentColor={COLORS.dms}
                />
                <ResourceBox
                  x={390}
                  y={165}
                  width={170}
                  height={36}
                  label={t('architectureDiagram.dmsSourceEndpoint')}
                  accentColor={COLORS.dms}
                />
                <ResourceBox
                  x={390}
                  y={215}
                  width={170}
                  height={36}
                  label={t('architectureDiagram.dmsTargetEndpoint')}
                  accentColor={COLORS.dms}
                />
              </g>
            )}

            {/* Isolated Subnet */}
            <rect
              x={600}
              y={70}
              width={240}
              height={260}
              rx={4}
              fill={COLORS.isolatedSubnet}
              stroke="#ce93d8"
              strokeWidth={1}
            />
            <text
              x={720}
              y={90}
              fontSize={10}
              fontFamily="'Amazon Ember', Arial, sans-serif"
              fontWeight={600}
              fill={COLORS.subText}
              textAnchor="middle"
            >
              {t('architectureDiagram.isolatedSubnet')}
            </text>

            {/* Target Database */}
            {hasTarget && (
              <ResourceBox
                x={640}
                y={150}
                width={160}
                height={50}
                label={targetLabel}
                accentColor={targetColor}
              />
            )}
          </g>
        )}

        {/* S3 Bucket (outside VPC) */}
        {stacks.hasMigration && (
          <ResourceBox
            x={390}
            y={svgHeight - 60}
            width={170}
            height={44}
            label={t('architectureDiagram.s3Bucket')}
            accentColor={COLORS.s3}
          />
        )}

        {/* Connection: Source -> DMS or Source -> Target */}
        {stacks.hasMigration && (
          <g>
            {/* Source to DMS Source Endpoint */}
            <Arrow x1={150} y1={165} x2={388} y2={183} />
            {/* DMS Target Endpoint to Target DB */}
            {hasTarget && <Arrow x1={560} y1={233} x2={638} y2={175} />}
            {/* DMS to S3 */}
            <Arrow
              x1={475}
              y1={251}
              x2={475}
              y2={svgHeight - 62}
              dashed={true}
            />
          </g>
        )}

        {/* Direct connection if no DMS */}
        {!stacks.hasMigration && hasTarget && (
          <Arrow x1={150} y1={165} x2={638} y2={175} />
        )}
      </svg>
    </div>
  );
};

export default ArchitectureDiagram;
