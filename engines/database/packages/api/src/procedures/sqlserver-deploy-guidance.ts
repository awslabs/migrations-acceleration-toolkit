/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { codeFence } from '../schema/guidance-code-fence.js';
import { isAwsDeployment } from '../dbc-calculator/config.js';
import {
  assertSafeServer,
  clientVpnContext,
  connectsThroughClientVpn,
  peersWithMat,
  SYNC_STACK_CONTENTS,
  TARGET_DATABASES,
  targetStackName,
  wavePlatforms,
  withSyncStack,
  type IWave,
  type IWaveServer,
} from './sqlserver-guidance-wave.js';
import {
  deploymentSection,
  numbered,
  type ICommandBlock,
} from './sqlserver-guidance-sections.js';
import { migrationStackName } from '../execution-runtime/project-scoped-names.js';

const AWS_VPN_CLIENT_DOWNLOAD =
  'https://aws.amazon.com/vpn/client-vpn-download/';

export function deployServerSection(server: IWaveServer): string {
  const laterSteps = connectsThroughClientVpn(server)
    ? clientVpnSteps(server)
    : vpcPeeringSteps(server);
  return deploymentSection(
    server,
    laterSteps.length > 0
      ? numbered([[deployStacksBlock(server)], ...laterSteps])
      : [deployStacksBlock(server)],
  );
}

function vpcPeeringSteps(server: IWaveServer): ICommandBlock[][] {
  if (!peersWithMat(server)) return [];
  return [
    [
      {
        intro:
          "**Let MAT reach its database**, once the stacks are deployed. Peer MAT's VPC with the server's VPC, whose range is the server's target VPC range in **Data Migration Settings**, and add a route to the other's range on each side.",
      },
    ],
  ];
}

function deployStacksBlock(server: IWaveServer): ICommandBlock {
  assertSafeServer(server);
  const { plan, accountId, region, vpnClientCidr, targetPlatform } = server;
  const clientVpn = clientVpnContext(server);
  const vpnRange =
    clientVpn && vpnClientCidr
      ? ` Its VPN gives this computer an address in \`${vpnClientCidr}\`. If this computer already uses that range, for example for another VPN, or the source server's network does, add \`-c clientVpnCidr=<another /22 range>\` to the deploy command.`
      : '';
  const adminPassword =
    targetPlatform === 'rds-custom'
      ? " First set `masterUserPassword` in `src/stacks/rds-custom-stack.ts` to a password you choose: it is the database's admin password."
      : '';
  return {
    intro: `**Deploy its stacks**, from the server's project in the IaC folder.${adminPassword}${vpnRange}`,
    language: 'bash',
    placeholders: ['<IaC folder>', ...(clientVpn ? ['<certificate ARN>'] : [])],
    build: () =>
      [
        `cd <IaC folder>/${plan.projectName}`,
        'npm install',
        `npx cdk bootstrap aws://${accountId}/${region}`,
        `npx cdk deploy --all --require-approval broadening${clientVpn}`,
      ].join('\n'),
  };
}

function clientVpnSteps(server: IWaveServer): ICommandBlock[][] {
  assertSafeServer(server);
  const { region } = server;
  const { projectName } = server.plan;
  const endpointId = `aws cloudformation describe-stacks --region ${region} --stack-name ${migrationStackName(projectName)} --query "Stacks[0].Outputs[?OutputKey=='ClientVpnEndpointId'].OutputValue" --output text`;
  return [
    [
      {
        intro:
          '**Create its VPN configuration file**, once the stacks are deployed, with your client certificate. Run this in bash or zsh:',
        language: 'bash',
        placeholders: ['<path to>'],
        build: () =>
          [
            'cd <path to>/mat-vpn-certs',
            `aws ec2 export-client-vpn-client-configuration --region ${region} --client-vpn-endpoint-id "$(${endpointId})" --output text > ${projectName}.ovpn`,
            `printf '<cert>\\n%s\\n</cert>\\n<key>\\n%s\\n</key>\\n' "$(cat client.crt)" "$(cat client.key)" >> ${projectName}.ovpn`,
          ].join('\n'),
      },
    ],
    [
      {
        intro: `**Connect this computer to the server's VPC**, so MAT can reach its database. In the [AWS VPN Client](${AWS_VPN_CLIENT_DOWNLOAD}), choose **File**, then **Manage Profiles**, then **Add Profile**. Name the profile \`${projectName}\`, select \`mat-vpn-certs/${projectName}.ovpn\`, and choose **Add Profile**. Then choose the \`${projectName}\` profile and **Connect**. Stay connected until you clean up: you reach RDS through it too. If the connection drops, for example while this computer sleeps, connect again: MAT catches up.`,
      },
    ],
  ];
}

const DEPLOYED_NETWORK_PATHS = `### MAT's network paths

For the servers migrated by native backup and restore:

- **To RDS**: MAT restores the backups over the network, to each RDS endpoint on port 1433, through the peering from each server's **Let MAT reach its database** step above. The database's security group admits MAT's VPC range.
- **To the source**, for the servers MAT backs up: over the path to its SQL Server port that each server's first step on **Set up the servers** opens.
`;

const LAPTOP_NETWORK_PATHS = `### MAT's network paths

MAT runs on this computer, so for the servers migrated by native backup and restore it connects from here:

- **To RDS**: through each server's VPN, from its **Connect this computer to the server's VPC** step above.
- **To the source**, for the servers MAT backs up: from this computer, over the path that each server's first step on **Set up the servers** opens.
`;

/** How MAT reaches the databases it restores, for a wave that has any. */
export function matNetworkPathsSection({ servers = [] }: IWave): string {
  if (!servers.some((server) => server.usesNativeBackup)) return '';
  return isAwsDeployment() ? DEPLOYED_NETWORK_PATHS : LAPTOP_NETWORK_PATHS;
}

/** The certificate the wave's VPNs need, for a wave MAT reaches through any. */
export function clientVpnCertificateItem({ servers = [] }: IWave): string {
  const regions = vpnRegions(servers);
  if (regions.length === 0) return '';
  return `- **A certificate for the VPN into each server's VPC.** MAT runs on this computer and reaches each database it restores through this VPN. The certificate is created once per account and region. With OpenSSL and credentials for the target account, run this in bash or zsh:

${codeFence('bash', clientVpnCertificateCommands(regions))}

  \`aws acm import-certificate\` prints the certificate's ARN in its region, which the deploy command below uses as \`<certificate ARN>\` for the servers there. Each server's VPN costs from about $0.10 an hour until **Clean up** deletes it, plus $0.05 an hour while a computer is connected.
`;
}

/** The certificate's removal, once no wave in its account and region has a VPN left. */
export function clientVpnCertificateRemoval({ servers = [] }: IWave): string {
  const regions = vpnRegions(servers);
  if (regions.length === 0) return '';
  return `## The VPN's certificate

Once no wave in this account and region has a VPN left, delete the VPN's certificate and the \`mat-vpn-certs\` folder, which holds its private keys:

${codeFence(
  'bash',
  [
    ...regions.map(
      (region) =>
        `aws acm delete-certificate --region ${region} --certificate-arn <certificate ARN>`,
    ),
    'rm -r <path to>/mat-vpn-certs',
  ].join('\n'),
  ['<certificate ARN>', '<path to>'],
)}
`;
}

function vpnRegions(servers: IWaveServer[]): string[] {
  const vpnServers = servers.filter(connectsThroughClientVpn);
  vpnServers.forEach(assertSafeServer);
  return [...new Set(vpnServers.map(({ region }) => region))];
}

function clientVpnCertificateCommands(regions: string[]): string {
  return [
    'mkdir -p mat-vpn-certs && cd mat-vpn-certs',
    'openssl req -x509 -newkey rsa:2048 -nodes -days 825 -subj "/CN=MAT VPN CA" -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign" -keyout ca.key -out ca.crt',
    'openssl req -newkey rsa:2048 -nodes -subj "/CN=server" -keyout server.key -out server.csr',
    "openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 825 -out server.crt -extfile <(printf 'subjectAltName=DNS:server\\nextendedKeyUsage=serverAuth\\nkeyUsage=digitalSignature,keyEncipherment\\n')",
    'openssl req -newkey rsa:2048 -nodes -subj "/CN=mat-laptop" -keyout client.key -out client.csr',
    "openssl x509 -req -in client.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 825 -out client.crt -extfile <(printf 'extendedKeyUsage=clientAuth\\nkeyUsage=digitalSignature\\n')",
    ...regions.map(
      (region) =>
        `aws acm import-certificate --region ${region} --certificate fileb://server.crt --private-key fileb://server.key --certificate-chain fileb://ca.crt --query CertificateArn --output text`,
    ),
  ].join('\n');
}

const APPLICATIONS_INGRESS_RULE = [
  'this.dbSecurityGroup.addIngressRule(',
  "  ec2.Peer.ipv4('<applications range>'),",
  '  ec2.Port.tcp(1433),',
  "  'The applications',",
  ');',
].join('\n');

/** The applications' path to the databases, which may need another team. */
export function applicationsAccessItem(): string {
  return `- **The applications' way in.** Each database sits in isolated subnets of its own VPC, which admit connections only from inside it${isAwsDeployment() ? " and from MAT's VPC" : ''}. For applications outside it, add this rule to each server's \`src/stacks/network-stack.ts\` before you deploy, after the other \`addIngressRule\` calls, with \`<applications range>\` replaced by the range they connect from:

${codeFence('ts', APPLICATIONS_INGRESS_RULE, ['<applications range>'])}

  Once a server's stacks are deployed, give the applications' network a route into its VPC, through VPC peering or a Transit Gateway. If another team runs that network, ask them now.
`;
}

/** What each of a project's stacks holds, for the platforms the wave deploys. */
export function deployedStacksSection(wave: IWave): string {
  const platforms = wavePlatforms(wave);
  const anySyncStack = wave.servers?.some(withSyncStack) ?? false;
  const matPath = isAwsDeployment()
    ? "the rule that admits MAT's VPC to the database"
    : 'the VPN into the VPC, for a server MAT restores';
  return [
    '### The stacks',
    '',
    platforms.length > 1
      ? `Each project creates these stacks, its database's ${platforms.map((platform) => `\`-${TARGET_DATABASES[platform].stackSuffix}\``).join(' or ')} by its target:`
      : 'Each project creates these stacks:',
    '',
    '- `<project>-network`: The VPC. The database sits in isolated subnets that nothing outside the VPC can reach.',
    '- `<project>-migration`: What only the migration needs, which **Clean up** deletes:',
    "  - `mat-migration-executor-<project>`, the role MAT assumes to back up and restore, which trusts MAT's account with this migration's external ID (leave it unchanged);",
    '  - the landing bucket, the KMS key it is encrypted with, and the role RDS reads it with;',
    '  - for a server that uploads its backups from disk, the role they are uploaded with, and for one that backs up straight to S3, the user whose access key SQL Server backs up with;',
    "  - the secret for MAT's source login;",
    `  - ${matPath}.`,
    ...platforms.map((platform) => {
      const { stackSuffix, stackContents } = TARGET_DATABASES[platform];
      return `- \`<project>-${stackSuffix}\`: ${stackContents}`;
    }),
    ...(anySyncStack
      ? [
          `- \`<project>-migration-sync\`: For a server migrated with DMS, deployed after the database: ${SYNC_STACK_CONTENTS}. **Clean up** deletes it before \`<project>-migration\`.`,
        ]
      : []),
  ].join('\n');
}

export const ROLLBACK_DEPLOYMENT_INTRO =
  "To remove a server's infrastructure, for example after a failed deployment, run its commands below. The first `aws` command, where there is one, prints the database's identifier, for `<DB instance identifier>` in the second, which turns off its deletion protection. Destroying the stacks deletes the landing bucket with every backup in it, and keeps a final snapshot of the database: delete the snapshot in the RDS console once you no longer need it.";

export function rollbackDeploymentSection(server: IWaveServer): string {
  assertSafeServer(server);
  const { region, plan, targetPlatform } = server;
  const iacFolder = `cd <IaC folder>/${plan.projectName}`;
  const deletionProtectionOff =
    targetPlatform === 'ec2'
      ? []
      : [
          `aws cloudformation describe-stack-resources --region ${region} --stack-name ${targetStackName(server)} --query "StackResources[?ResourceType=='AWS::RDS::DBInstance'].PhysicalResourceId" --output text`,
          `aws rds modify-db-instance --region ${region} --no-deletion-protection --apply-immediately --db-instance-identifier <DB instance identifier>`,
        ];
  return deploymentSection(server, [
    {
      language: 'bash',
      placeholders: [
        '<IaC folder>',
        ...(deletionProtectionOff.length > 0
          ? ['<DB instance identifier>']
          : []),
      ],
      build: () =>
        [iacFolder, ...deletionProtectionOff, 'npx cdk destroy --all'].join(
          '\n',
        ),
    },
  ]);
}
