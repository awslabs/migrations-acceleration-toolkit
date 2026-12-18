/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { codeFence } from '../schema/guidance-code-fence.js';
import { isAwsDeployment } from '../dbc-calculator/config.js';
import { isPeering } from './execution-settings-rules.js';
import {
  assertSafeServer,
  TARGET_DATABASES,
  targetDatabase,
  targetStackName,
  wavePlatforms,
  withCustomerDms,
  type IWave,
  type IWaveServer,
} from './sqlserver-guidance-wave.js';
import {
  cdcTaskDeletionNote,
  CUSTOMER_DMS_SYNC_STACK_CONTENTS,
} from './customer-dms.js';
import {
  deploymentSection,
  type ICommandBlock,
} from './sqlserver-guidance-sections.js';
import {
  canGivePeeringCommands,
  checkPeeringCommandsFor,
  NO_PEERING_COMMANDS_TITLE,
} from './sqlserver-peering-guidance.js';
import { CONNECT_STEP } from './sqlserver-connect-guidance.js';

export function deployServerSection(server: IWaveServer): string {
  return deploymentSection(server, [deployStacksBlock(server)]);
}

function deployStacksBlock(server: IWaveServer): ICommandBlock {
  assertSafeServer(server);
  const { plan, accountId, region, vpnClientCidr, targetPlatform } = server;
  const clientVpn = throughClientVpn(server)
    ? ' -c clientVpnCertificateArn=<certificate ARN>'
    : '';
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

function throughClientVpn({ connection }: IWaveServer): boolean {
  return connection === 'client-vpn';
}

function deployedNetworkPaths(servers: IWaveServer[]): string {
  const peered = servers.filter(({ connection }) => isPeering(connection));
  if (peered.length === 0) return '';
  return `### MAT's network paths

For the servers migrated by native backup and restore:

- **To ${peeredDatabases(peered)}**: MAT restores the backups over the network, to each database on port 1433, through a peering between the server's VPC and MAT's. ${peeringSetUp(peered)} The database's security group admits MAT's VPC range.
- **To the source**, for the servers MAT backs up: over the path to its SQL Server port that each server's **Open its network paths** step on **Set up the servers** opens.
`;
}

/** What the peered servers' databases are. */
function peeredDatabases(peered: IWaveServer[]): string {
  return [
    ...new Set(peered.map((server) => targetDatabase(server).label)),
  ].join(' or ');
}

/** Which steps set up each peered server's peering, as the wave's servers get them. */
function peeringSetUp(peered: IWaveServer[]): string {
  const forServers = (servers: IWaveServer[], kind: string) =>
    servers.length === peered.length ? '' : `For ${kind}, `;
  const whoseSteps = (servers: IWaveServer[], kind: string) =>
    servers.length === peered.length ? "Each server's" : `For ${kind}, its`;
  const onRds = 'a server on RDS';
  const withCommands = peered.filter(canGivePeeringCommands);
  const byHand = peered.filter(
    ({ connection }) => connection === 'peering-by-hand',
  );
  const blocked = peered.filter(
    (server) => checkPeeringCommandsFor(server) !== undefined,
  );
  return [
    ...(withCommands.length > 0
      ? [
          `${whoseSteps(withCommands, onRds)} steps from **Find its VPC's ID** to **Check the peering is active** on ${CONNECT_STEP} set it up, and **Clean up** removes it. The routes are not part of the stacks: after you update \`<project>-network\`, run **Route its database's subnets to MAT's VPC** again: it says \`RouteAlreadyExists\` for any route still there.`,
        ]
      : []),
    ...(byHand.length > 0
      ? [
          `${whoseSteps(byHand, 'a server on RDS Custom or EC2')} **Let MAT reach its database** step on ${CONNECT_STEP} says what to set up yourself.`,
        ]
      : []),
    ...(blocked.length > 0
      ? [
          `${forServers(blocked, withCommands.length > 0 ? 'the other servers on RDS' : onRds)}MAT gives no peering steps until it is redeployed: see **${NO_PEERING_COMMANDS_TITLE}** on ${CONNECT_STEP}.`,
        ]
      : []),
  ].join(' ');
}

const LAPTOP_NETWORK_PATHS = `### MAT's network paths

MAT runs on this computer, so for the servers migrated by native backup and restore it connects from here:

- **To RDS**: through each server's VPN, from its **Connect this computer to the server's VPC** step on ${CONNECT_STEP}.
- **To the source**, for the servers MAT backs up: from this computer, over the path that each server's **Open its network paths** step on **Set up the servers** opens.
`;

/** How MAT reaches the databases it restores, for a wave that has any. */
export function matNetworkPathsSection({ servers = [] }: IWave): string {
  return servers.some(throughClientVpn)
    ? LAPTOP_NETWORK_PATHS
    : deployedNetworkPaths(servers);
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
  const vpnServers = servers.filter(throughClientVpn);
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
  const anyCustomerDms = wave.servers?.some(withCustomerDms) ?? false;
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
    ...(anyCustomerDms
      ? [
          "  - for a server migrated with DMS, `dms-vpc-role` and `dms-cloudwatch-logs-role`, if the account doesn't have them yet, which **Clean up** leaves;",
        ]
      : []),
    `  - ${matPath}.`,
    ...platforms.map((platform) => {
      const { stackSuffix, stackContents } = TARGET_DATABASES[platform];
      return `- \`<project>-${stackSuffix}\`: ${stackContents}`;
    }),
    ...(anyCustomerDms
      ? [
          `- \`<project>-migration-sync\`: For a server migrated with DMS, deployed after the database: ${CUSTOMER_DMS_SYNC_STACK_CONTENTS}. **Clean up** deletes it before \`<project>-migration\`.`,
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
      intro: withCustomerDms(server)
        ? cdcTaskDeletionNote(plan.projectName)
        : undefined,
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
