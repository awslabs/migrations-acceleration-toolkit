/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import * as autoscaling from 'aws-cdk-lib/aws-autoscaling';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cloudwatchActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as efs from 'aws-cdk-lib/aws-efs';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as s3assets from 'aws-cdk-lib/aws-s3-assets';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import * as sns from 'aws-cdk-lib/aws-sns';

import { Annotations, Duration, RemovalPolicy, Size, Stack } from 'aws-cdk-lib';
import { mkdtempSync, readFileSync, writeFileSync } from 'fs';

import { Construct } from 'constructs';
import { DockerImage } from './docker-image.js';
import { FargateService } from 'aws-cdk-lib/aws-ecs';
import { IRole } from 'aws-cdk-lib/aws-iam';
import { NagSuppressions } from 'cdk-nag';
import { fileURLToPath } from 'url';
import path from 'path';
import { tmpdir } from 'os';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Read a user-data asset from src/user-data and substitute {{PLACEHOLDER}}s. */
function renderUserDataFile(
  asset: string,
  substitutions: Record<string, string> = {},
): string {
  let body = readFileSync(
    path.join(__dirname, 'user-data', asset),
    'utf-8',
  ).trimEnd();
  for (const [key, value] of Object.entries(substitutions)) {
    body = body.replaceAll(`{{${key}}}`, value);
  }
  return body;
}

/**
 * Load a user-data asset from src/user-data, substituting {{PLACEHOLDER}}
 * tokens, and return commands that write it to `target` via a heredoc.
 *
 * Only for *small* files — the systemd units and the short scripts. EC2 caps
 * user data at 16 KB of raw text, and anything embedded here is spent against
 * that budget. {@link stagedScript} is the alternative for the rest.
 */
function writeFileCommands(
  asset: string,
  target: string,
  substitutions: Record<string, string> = {},
): string[] {
  const body = renderUserDataFile(asset, substitutions);
  return [`cat <<'EOF' > ${target}`, ...body.split('\n'), `EOF`];
}

/**
 * The retry loop every staged fetch shares, emitted into user data once.
 *
 * A shell function rather than a copy per staged file: each inlined copy cost
 * ~380 bytes of the 16 KB user-data budget, and there are three of them in
 * either storage mode. As a function, each additional staged file costs about
 * a hundred bytes, which is what makes staging a file as small as a systemd
 * unit worth doing at all.
 *
 * `exit 1` deliberately leaves the whole script, not just the function: a file
 * that failed to download is not recoverable further down.
 */
const STAGED_FETCH_HELPER = [
  'mat_fetch() {',
  '  echo "Fetching $2 from S3"',
  // Retried: a brand-new instance can reach S3 before its instance profile has
  // propagated, and a failed fetch here means the file simply does not exist —
  // so it must fail the boot loudly rather than silently.
  '  for i in $(seq 1 10); do',
  '    aws s3 cp "$1" "$2" && break',
  '    echo "Waiting to fetch $2 ($i/10)"',
  '    sleep 6',
  '  done',
  '  [ -s "$2" ] || { echo "Failed to fetch $2 from S3"; exit 1; }',
  '}',
];

/**
 * Ship a user-data file as an S3 asset and fetch it at boot, instead of
 * embedding it in the instance's user data.
 *
 * **Why this exists.** EC2 rejects a launch template whose user data exceeds
 * **16 KB** of raw text, with `InvalidUserData.Malformed` — and it rejects it
 * at *update* time, not at synth: `cdk synth` and `cdk diff` both pass, the
 * stack starts updating, and the launch-template update fails and rolls back.
 * `mat-lease-handoff.sh` alone is ~37 KB, which is over the limit for the whole
 * of user data by itself. That is how this was found, on a real deploy.
 *
 * Shell scripts are the main use, but anything user data would otherwise write
 * byte-for-byte qualifies — systemd units included; nothing here is specific to
 * a script. The returned commands assume {@link STAGED_FETCH_HELPER} has
 * already been emitted.
 *
 * The asset's content hash is its identity, so an unchanged file re-uses the
 * same S3 object and does not churn the launch template. Substituted content is
 * part of that hash, so editing a substituted value (the maintenance page, say)
 * still rolls the instances.
 */
function stagedScript(
  scope: Construct,
  id: string,
  asset: string,
  target: string,
  substitutions: Record<string, string> = {},
): { commands: string[]; grantRead: (role: IRole) => void } {
  const body = renderUserDataFile(asset, substitutions);
  // Written to a temp file because `Asset` stages from a path, and the content
  // only exists after substitution. Content-addressed by CDK, so the directory
  // name never reaches the template.
  const dir = mkdtempSync(path.join(tmpdir(), 'mat-user-data-'));
  const file = path.join(dir, asset);
  writeFileSync(file, `${body}\n`, { mode: 0o644 });
  const staged = new s3assets.Asset(scope, id, { path: file });
  return {
    commands: [
      `mat_fetch s3://${staged.s3BucketName}/${staged.s3ObjectKey} ${target}`,
    ],
    grantRead: (role: IRole) => staged.grantRead(role),
  };
}

export interface ServiceImageInfo {
  name: string;
  dockerImage: DockerImage;
}

/**
 * Where MAT state (/data) lives.
 *
 * - `ebs`: single-writer EBS volume (default). A deploy replaces the instance
 *   in place, showing a maintenance page while the new instance provisions.
 * - `efs`: shared file system. A deploy launches the replacement alongside the
 *   outgoing instance and flips traffic with no downtime.
 */
export type DataStorageMode = 'ebs' | 'efs';

// 10s polls while the EFS mount targets finish coming up on a fresh stack.
const MOUNT_ATTEMPTS = 30;

/**
 * How often the NFS latency sampler publishes to CloudWatch (EFS mode only).
 * One minute is CloudWatch's standard resolution; each publish is one
 * `PutMetricData` call carrying about ten metrics.
 */
const NFS_LATENCY_INTERVAL_SECONDS = 60;

// 10s polls for the backend to serve its health check. Generous: the first
// boot pulls four container images.
const HEALTH_ATTEMPTS = 90;

// How long the outgoing instance waits after deregistering from the ALB before
// stopping the app, to let in-flight requests finish (EFS mode).
const DRAIN_SECONDS = 30;

// How often the outgoing instance checks whether a replacement is waiting for
// the SQLite write lease. Short, because this interval is added to how long the
// replacement spends unable to write.
const LEASE_HANDOFF_POLL_SECONDS = 5;

// How long a handoff request stays actionable. Must match the backend's
// REQUEST_TTL_MS (services/sqlite/write-lease.ts), or the two sides disagree
// about whether a request is still live.
const LEASE_REQUEST_TTL_SECONDS = 10 * 60;
/**
 * How long the handoff script waits, after withdrawing a release instruction,
 * before concluding the backend will not act on it.
 *
 * Deleting the file does not unread it — the backend may already have it in
 * hand — so this must comfortably exceed the backend's lease poll interval
 * (5s). Only reached on the abandon path, so the cost is a short delay before
 * an instance goes back into the load balancer.
 */
const LEASE_RELEASE_SETTLE_SECONDS = 20;
/**
 * How long the user-data scripts wait for IMDS before falling back to the
 * hostname for the write-lease identity.
 *
 * A wall-clock bound rather than an attempt count: each pass makes two `curl`
 * calls with their own retries and timeouts, so a fixed number of attempts had
 * a worst case several times its intended duration — and this delay postpones
 * the container start and its health check.
 */
const IMDS_WAIT_SECONDS = 120;
/** EC2's hard cap on raw user-data text. Exceeding it fails a launch-template update. */
const EC2_USER_DATA_LIMIT_BYTES = 16 * 1024;
/**
 * Headroom allowed per unresolved CloudFormation token when estimating the
 * final user-data size.
 *
 * A rendered placeholder is about 20 characters; the longest thing one stands
 * for here is an ECR registry hostname at about 50. Thirty bytes each covers
 * that difference, so the estimate cannot read low.
 */
const TOKEN_GROWTH_ALLOWANCE_BYTES = 30;
/**
 * How old a release instruction may get before the handoff script re-posts it.
 *
 * Must stay comfortably below the backend's own `RELEASE_TTL_MS` (10 minutes),
 * because the backend stops honouring an instruction past that — and a script
 * that never refreshed would then wait forever for a release that could not
 * happen, with the instance deregistered and still the writer.
 */
const LEASE_RELEASE_REFRESH_SECONDS = 4 * 60;

// Listener rule priority for the maintenance page (EBS mode). Application
// rules start at 10, so 1 always wins while a cutover is in progress.
const MAINTENANCE_RULE_PRIORITY = 1;

/** Which chat agent runtime runs next to the backend. */
export type ChatAgentKind = 'kiro' | 'strands';

export interface Ec2HostingProps {
  serviceImages: Record<string, ServiceImageInfo>;
  /**
   * Chat agent image to run on the instance: `kiro` (kiro-cli, Kiro API key
   * from Secrets Manager) or `strands` (Strands Agents on Amazon Bedrock using
   * the instance role).
   */
  chatAgent: ChatAgentKind;
  /**
   * Bedrock model / inference-profile id for the `strands` chat agent and for
   * the database engine's AI features (report prose, IaC agent), which run on
   * it under either chat agent.
   */
  chatModel?: string;
  vpc: ec2.IVpc;
  albSecurityGroup: ec2.ISecurityGroup;
  removalPolicy: RemovalPolicy;
  instanceSize: ec2.InstanceSize;
  instanceClass: ec2.InstanceClass;
  dataStorage: DataStorageMode;
  /** Size of the EBS data volume in gibibytes (EBS mode only) */
  ebsVolumeSize: number;
  awsRegion: string;
  /** Cognito user pool the backend lists to build the role-assignment directory (O2) */
  cognitoUserPoolId?: string;
  /** Public base URL (e.g. https://mat.example.com) so the backend returns browser-ready engine URLs */
  publicBaseUrl?: string;
  /**
   * SNS topic the SQLite corruption alarms notify. Optional because the
   * destination is a deployment choice — but without it the alarms are visible
   * only in the console, which does not fix "a database fault went unnoticed
   * for days". Supply `-c alarmTopicArn=…` to have them actually page someone.
   *
   * **The topic must already allow CloudWatch alarms to publish to it.** It is
   * referenced by ARN, so it is not owned by this stack and CDK cannot attach a
   * topic policy to it: `SnsAction`'s `grantPublish` is a no-op on an imported
   * topic. If the topic's resource policy does not allow
   * `cloudwatch.amazonaws.com` to `sns:Publish` — or it is KMS-encrypted
   * without a key grant for that principal — the alarm transitions and the
   * notification is dropped with no error anywhere, which is the silent failure
   * these alarms exist to remove. Required statement:
   *
   * ```json
   * {
   *   "Effect": "Allow",
   *   "Principal": { "Service": "cloudwatch.amazonaws.com" },
   *   "Action": "sns:Publish",
   *   "Resource": "<topic arn>",
   *   "Condition": { "StringEquals": { "AWS:SourceAccount": "<account>" } }
   * }
   * ```
   *
   * Pass a topic this stack owns instead if you would rather CDK managed that.
   */
  alarmTopicArn?: string;
}

export interface MatHosting {
  serviceSecurityGroup: ec2.ISecurityGroup;
  serviceRole: IRole;
  service: autoscaling.AutoScalingGroup | FargateService;
}

export function createEc2Hosting(
  scope: Construct,
  props: Ec2HostingProps,
): MatHosting {
  const useEfs = props.dataStorage === 'efs';

  // EBS mode: a single-writer volume pinned to one AZ.
  const ebsVolume = useEfs
    ? undefined
    : new ec2.Volume(scope, 'mat-ebs-volume', {
        availabilityZone: props.vpc.availabilityZones[0],
        size: Size.gibibytes(props.ebsVolumeSize),
        encrypted: true,
        removalPolicy: props.removalPolicy,
        volumeType: ec2.EbsDeviceVolumeType.PROVISIONED_IOPS_SSD_IO2,
        volumeName: 'mat-volume',
        enableMultiAttach: true,
        iops: 3000,
      });

  // EFS mode: a shared file system that mounts on the outgoing and incoming
  // instance at the same time, so a deploy needs no volume handover.
  let dataFileSystem: efs.FileSystem | undefined;
  if (useEfs) {
    const dataFileSystemSecurityGroup = new ec2.SecurityGroup(
      scope,
      'mat-data-fs-security-group',
      {
        vpc: props.vpc,
        allowAllOutbound: false,
        description: 'Security group for the MAT data file system',
      },
    );

    dataFileSystem = new efs.FileSystem(scope, 'mat-data-file-system', {
      vpc: props.vpc,
      encrypted: true,
      removalPolicy: props.removalPolicy,
      // Elastic throughput avoids the burst-credit exhaustion that a fixed
      // provisioned rate risks under engine workloads.
      throughputMode: efs.ThroughputMode.ELASTIC,
      performanceMode: efs.PerformanceMode.GENERAL_PURPOSE,
      securityGroup: dataFileSystemSecurityGroup,
      // Every byte of platform state — migrations, the resource registry, the
      // permission database — lives here, and until now none of it was backed
      // up: when `permissions.db` was corrupted there was no recovery point to
      // restore from, so the only option was to rebuild the damaged table by
      // hand. Daily backups make the next occurrence a restore instead.
      enableAutomaticBackups: true,
    });
  }

  const matLogGroupName = 'mat/mat';

  // Create CloudWatch Logs log group
  const matLogGroup = new logs.LogGroup(scope, 'mat-log-group', {
    logGroupName: matLogGroupName,
    retention: logs.RetentionDays.ONE_WEEK,
    removalPolicy: props.removalPolicy,
  });

  // SQLite integrity faults, surfaced as metrics so they are detectable rather
  // than something a user reports days later.
  //
  // `permissions.db` was corrupt for over two days before anyone noticed, and
  // an *earlier* transient fault on the same cause went entirely unnoticed: it
  // denied 435 requests over 47 minutes and then self-healed. Both of those are
  // represented below, because alarming only on the one that happened to be
  // permanent would have missed the first — and the first was the warning.
  const sqliteFaultPatterns: Record<string, { pattern: string; why: string }> =
    {
      Corrupt: {
        // Permanent damage: the file opened and a b-tree read failed.
        pattern: 'database disk image is malformed',
        why: 'a platform database is corrupt',
      },
      NotADatabase: {
        // The transient form, seen 2026-11-12: an unreadable journal/header that
        // cleared once the second writer went away.
        pattern: 'file is not a database',
        why: 'a platform database header or journal is unreadable',
      },
      IoError: {
        // What concurrent WAL access on a network file system produces most of
        // the time. Production has never logged one, so any at all is a signal
        // that two writers are back.
        pattern: 'disk I/O error',
        why: 'a platform database hit an I/O error',
      },
    };

  // Imported, so this stack does not own it and cannot give CloudWatch
  // permission to publish — see `alarmTopicArn`'s doc for the policy the topic
  // needs and why a missing one fails silently. Surfaced as a synth-time
  // annotation as well, because a comment in a props interface is not where
  // somebody wiring up an alarm topic will look.
  const alarmTopic = props.alarmTopicArn
    ? sns.Topic.fromTopicArn(scope, 'mat-alarm-topic', props.alarmTopicArn)
    : undefined;
  if (alarmTopic) {
    Annotations.of(scope).addInfo(
      `SQLite corruption alarms will publish to ${props.alarmTopicArn}. That ` +
        `topic is referenced by ARN, so this stack cannot grant ` +
        `cloudwatch.amazonaws.com sns:Publish on it — confirm its resource ` +
        `policy (and any KMS key policy) allows that, or the notifications ` +
        `will be dropped silently.`,
    );
  }

  for (const [name, { pattern, why }] of Object.entries(sqliteFaultPatterns)) {
    const metric = matLogGroup
      .addMetricFilter(`mat-sqlite-${name.toLowerCase()}-filter`, {
        filterPattern: logs.FilterPattern.literal(`"${pattern}"`),
        metricNamespace: 'MAT/Sqlite',
        metricName: name,
        metricValue: '1',
        defaultValue: 0,
      })
      .metric({ statistic: 'Sum', period: Duration.minutes(5) });

    const alarm = new cloudwatch.Alarm(
      scope,
      `mat-sqlite-${name.toLowerCase()}-alarm`,
      {
        metric,
        // One occurrence is already too many: none of these are normal, and the
        // failure mode they signal destroys data rather than degrading service.
        threshold: 1,
        evaluationPeriods: 1,
        comparisonOperator:
          cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        // Absent data is the healthy case — these patterns should never appear.
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
        alarmDescription:
          `${why}. Check the write lease is held by exactly one instance ` +
          `(/api/healthcheck reports it) and restore from the EFS backup rather ` +
          `than letting the fault persist.`,
      },
    );

    // Without an action the alarm only changes colour in a console nobody is
    // watching, which is the failure mode this change exists to end.
    if (alarmTopic) {
      alarm.addAlarmAction(new cloudwatchActions.SnsAction(alarmTopic));
    }
  }

  const useStrandsAgent = props.chatAgent === 'strands';
  // The chat agent image/container/log group follow the selected runtime so a
  // deploy can switch between them without the two colliding on the host.
  const chatAgentImageName = useStrandsAgent ? 'strands-agent' : 'kiro-agent';
  const chatAgentContainerName = chatAgentImageName;
  const kiroLogGroupName = `mat/${chatAgentImageName}`;

  // Create CloudWatch Logs log group
  const kiroLogGroup = new logs.LogGroup(
    scope,
    useStrandsAgent ? 'strands-log-group' : 'kiro-log-group',
    {
      logGroupName: kiroLogGroupName,
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy: props.removalPolicy,
    },
  );

  // Create Secrets Manager secret for Kiro CLI credentials
  const kiroCredentialsSecret = new secretsmanager.Secret(
    scope,
    'kiro-credentials-secret',
    {
      secretName: 'mat/kiro-cli-credentials',
      description: 'Kiro CLI API key',
      removalPolicy: props.removalPolicy,
    },
  );

  NagSuppressions.addStackSuppressions(kiroCredentialsSecret.stack, [
    {
      id: 'AwsSolutions-SMG4',
      reason:
        'The kiro credentials secret is manually managed therefore no automatic rotation is needed.',
    },
  ]);

  const userData = ec2.UserData.forLinux();

  // Extract ECR registry from repository URI
  const matEcrRepositoryUri =
    props.serviceImages['mat'].dockerImage.repository.repositoryUri;
  const matEcrRegistry = matEcrRepositoryUri.split('/')[0];

  const kiroEcrRepositoryUri =
    props.serviceImages[chatAgentImageName].dockerImage.repository
      .repositoryUri;
  const kiroEcrRegistry = kiroEcrRepositoryUri.split('/')[0];

  const dbEngineRepositoryUri =
    props.serviceImages['database-engine'].dockerImage.repository.repositoryUri;
  const dbEngineRegistry = dbEngineRepositoryUri.split('/')[0];

  const coreEngineRepositoryUri =
    props.serviceImages['core-engine'].dockerImage.repository.repositoryUri;
  const coreEngineRegistry = coreEngineRepositoryUri.split('/')[0];

  // Add UserData commands to install Docker and run container
  // Include image hashes as comments so CloudFormation detects changes and triggers rolling update
  const matImageHash = props.serviceImages['mat'].dockerImage.imageHash;
  const kiroImageHash =
    props.serviceImages[chatAgentImageName].dockerImage.imageHash;
  const dbEngineImageHash =
    props.serviceImages['database-engine'].dockerImage.imageHash;
  const coreEngineImageHash =
    props.serviceImages['core-engine'].dockerImage.imageHash;

  // Mounting /data, branched by storage mode.
  const mountDataCommands: string[] = useEfs
    ? [
        // Nothing to attach, format or hand over: EFS is reachable from every
        // instance, so the incoming instance mounts it while the outgoing one
        // is still serving.
        'yum install -y amazon-efs-utils || echo "Warning: failed to install amazon-efs-utils"',
        'mkdir -p /data',
        // `iam` authenticates the mount with the instance role, which the file
        // system policy requires; `tls` encrypts in transit (both via
        // efs-utils stunnel); `_netdev` defers the mount until network is up.
        //
        // `local_lock=none` is load-bearing, not decoration. It keeps both
        // `flock()` and POSIX locks with the NFS *server*, which is what makes
        // the backend's cross-instance write lease mean anything. With
        // `local_lock=all` or `=flock` the kernel would answer lock requests on
        // each client, so two instances would each "hold" the lease and write
        // concurrently — the condition that corrupted the permission database.
        // It is the default today, so this states an intent that was previously
        // only an accident; the backend also refuses to start if it ever
        // changes (see services/sqlite/data-dir-mode.ts).
        `echo "${dataFileSystem!.fileSystemId}:/ /data efs _netdev,tls,iam,noresvport,local_lock=none 0 0" >> /etc/fstab`,
        'echo Mounting MAT data file system',
        // Retry: the mount targets may still be coming up when a fresh stack
        // boots its first instance.
        `for i in $(seq 1 ${MOUNT_ATTEMPTS}); do`,
        '  mountpoint -q /data && break',
        '  mount /data && break',
        `  echo "Waiting for data file system mount ($i/${MOUNT_ATTEMPTS})"`,
        '  sleep 10',
        'done',
        // Fail loudly rather than letting the app start against a local
        // directory and silently write state no other instance can see.
        'mountpoint -q /data || { echo "Failed to mount MAT data file system"; exit 1; }',
        'echo MAT data file system mounted.',
      ]
    : [
        // Wait for data volume to be released by the previous instance, then
        // attach it. The rolling update terminates the old instance first, so
        // the volume is free by the time this runs.
        `aws ec2 wait volume-available --volume-ids ${ebsVolume!.volumeId}`,
        `aws ec2 attach-volume --volume-id ${ebsVolume!.volumeId} --instance-id $INSTANCE_ID --device /dev/xvdf`,
        'while [ ! -e /dev/xvdf ]; do sleep 1; done',
        // Format volume if it doesn't have a filesystem
        'if ! blkid /dev/xvdf; then mkfs -t ext4 /dev/xvdf; fi',
        'mkdir -p /data',
        'echo Mounting MAT Data Volume',
        'if ! mountpoint -q /data; then mount /dev/xvdf /data; fi',
        'grep -q "^/dev/xvdf /data " /etc/fstab || echo "/dev/xvdf /data ext4 defaults,nofail 0 2" >> /etc/fstab',
        'echo MAT Data Volume mounted.',
      ];

  // Discover the HTTPS listener of the ALB this instance serves. Runs at boot
  // (network guaranteed up, target groups attached) and persists the result so
  // the shutdown-time maintenance hook needs no network-dependent discovery.
  const discoverListenerCommands = [
    `mkdir -p /etc/mat`,
    `ASG_NAME=$(aws autoscaling describe-auto-scaling-instances --instance-ids $INSTANCE_ID --region ${props.awsRegion} --query 'AutoScalingInstances[0].AutoScalingGroupName' --output text 2>/dev/null || echo None)`,
    `TG_ARN=$(aws autoscaling describe-load-balancer-target-groups --auto-scaling-group-name "$ASG_NAME" --region ${props.awsRegion} --query 'LoadBalancerTargetGroups[0].LoadBalancerTargetGroupARN' --output text 2>/dev/null || echo None)`,
    `LB_ARN=$(aws elbv2 describe-target-groups --target-group-arns "$TG_ARN" --region ${props.awsRegion} --query 'TargetGroups[0].LoadBalancerArns[0]' --output text 2>/dev/null || echo None)`,
    `LISTENER_ARN=$(aws elbv2 describe-listeners --load-balancer-arn "$LB_ARN" --region ${props.awsRegion} --query 'Listeners[?Port==\`443\`]|[0].ListenerArn' --output text 2>/dev/null || echo None)`,
    `echo "$LISTENER_ARN" > /etc/mat/https-listener-arn`,
    `echo "Discovered HTTPS listener: $LISTENER_ARN"`,
  ];

  // EBS mode: a deploy has a real cutover window, so serve a maintenance page
  // from the ALB instead of 502s. The outgoing instance raises the page on
  // shutdown; the incoming one removes it once the backend is healthy.
  // Assets live in src/user-data; the page HTML must stay within the ALB's
  // 1024-byte fixed-response cap.
  const maintenanceSubstitutions = {
    REGION: props.awsRegion,
    PRIORITY: String(MAINTENANCE_RULE_PRIORITY),
    // The ALB rule's action, carried into the staged script rather than written
    // by user data. It is ~1 KB — the page HTML plus JSON escaping — and
    // mat-maintenance-on.sh is its only reader, so there is nothing to gain
    // from spending user-data bytes on it. Listed last so a `{{...}}` sequence
    // in the page could never be read as another placeholder.
    MAINTENANCE_ACTION_JSON: JSON.stringify([
      {
        Type: 'fixed-response',
        FixedResponseConfig: {
          StatusCode: '503',
          ContentType: 'text/html',
          MessageBody: readFileSync(
            path.join(__dirname, 'user-data', 'maintenance-page.html'),
            'utf-8',
          ).trimEnd(),
        },
      },
    ]),
  };
  // Fetched from S3 like the EFS-mode scripts. EBS mode was the *closer* of
  // the two to EC2's user-data limit before this change — the maintenance
  // machinery is only in that path — so it needs the headroom at least as much.
  const stagedMaintenanceOn = useEfs
    ? undefined
    : stagedScript(
        scope,
        'mat-maintenance-on-script',
        'mat-maintenance-on.sh',
        '/usr/local/bin/mat-maintenance-on.sh',
        maintenanceSubstitutions,
      );
  const stagedMaintenanceOff = useEfs
    ? undefined
    : stagedScript(
        scope,
        'mat-maintenance-off-script',
        'mat-maintenance-off.sh',
        '/usr/local/bin/mat-maintenance-off.sh',
        maintenanceSubstitutions,
      );
  // Raise the page when this instance shuts down (the start of the cutover
  // window). The incoming instance removes it once healthy. Staged rather than
  // written inline for the same reason as the scripts: with the shared
  // `mat_fetch` helper a staged file costs ~100 bytes of user data, so even a
  // ~500-byte unit is cheaper to fetch than to embed.
  const stagedMaintenanceUnit = useEfs
    ? undefined
    : stagedScript(
        scope,
        'mat-maintenance-unit',
        'mat-maintenance.service',
        '/etc/systemd/system/mat-maintenance.service',
      );
  const maintenanceCommands: string[] = useEfs
    ? []
    : [
        ...stagedMaintenanceOn!.commands,
        `chmod +x /usr/local/bin/mat-maintenance-on.sh`,
        ...stagedMaintenanceOff!.commands,
        `chmod +x /usr/local/bin/mat-maintenance-off.sh`,
        ...stagedMaintenanceUnit!.commands,
        'systemctl enable --now mat-maintenance',
      ];

  // EFS mode: stop writing to the shared file system before this instance goes
  // away — leave the load balancer, drain, then stop the app so SQLite closes
  // cleanly and releases the write lease.
  //
  // This runs at *shutdown*, which is the end of the overlap, not the start —
  // which is why it could never have prevented two instances writing at once.
  // The handoff watcher below is the part that acts at the start.
  //
  // The two shell scripts are fetched from S3 rather than embedded: together
  // they are ~38 KB, and EC2 caps user data at 16 KB. See `stagedScript`.
  const stagedDrain = useEfs
    ? stagedScript(
        scope,
        'mat-drain-script',
        'mat-drain.sh',
        '/usr/local/bin/mat-drain.sh',
        {
          CHAT_AGENT_CONTAINER: chatAgentContainerName,
          REGION: props.awsRegion,
          DRAIN_SECONDS: String(DRAIN_SECONDS),
        },
      )
    : undefined;
  const stagedHandoff = useEfs
    ? stagedScript(
        scope,
        'mat-lease-handoff-script',
        'mat-lease-handoff.sh',
        '/usr/local/bin/mat-lease-handoff.sh',
        {
          REGION: props.awsRegion,
          DRAIN_SECONDS: String(DRAIN_SECONDS),
          POLL_SECONDS: String(LEASE_HANDOFF_POLL_SECONDS),
          // Mirrors the backend's own REQUEST_TTL_MS: a request older than
          // this is from a replacement that never arrived, and acting on it
          // would deregister the only writer with nobody waiting.
          REQUEST_TTL_SECONDS: String(LEASE_REQUEST_TTL_SECONDS),
          RELEASE_SETTLE_SECONDS: String(LEASE_RELEASE_SETTLE_SECONDS),
          RELEASE_REFRESH_SECONDS: String(LEASE_RELEASE_REFRESH_SECONDS),
        },
      )
    : undefined;
  // Client-side NFS latency for /data, published to CloudWatch once a minute.
  // EFS reports throughput and IO-limit metrics but not per-operation latency
  // as the client experiences it.
  const stagedNfsLatency = useEfs
    ? stagedScript(
        scope,
        'mat-nfs-latency-script',
        'mat-nfs-latency.sh',
        '/usr/local/bin/mat-nfs-latency.sh',
        {
          REGION: props.awsRegion,
          INTERVAL_SECONDS: String(NFS_LATENCY_INTERVAL_SECONDS),
        },
      )
    : undefined;
  const nfsLatencyCommands: string[] = useEfs
    ? [
        ...stagedNfsLatency!.commands,
        `chmod +x /usr/local/bin/mat-nfs-latency.sh`,
        ...writeFileCommands(
          'mat-nfs-latency.service',
          '/etc/systemd/system/mat-nfs-latency.service',
        ),
        'systemctl enable --now mat-nfs-latency',
      ]
    : [];

  const drainCommands: string[] = useEfs
    ? [
        ...stagedDrain!.commands,
        `chmod +x /usr/local/bin/mat-drain.sh`,
        ...writeFileCommands(
          'mat-drain.service',
          '/etc/systemd/system/mat-drain.service',
        ),
        'systemctl enable --now mat-drain',
        // Hand the write lease over as soon as the replacement asks for it,
        // rather than minutes later when this instance is terminated. Without
        // it the replacement is correct but read-only for the whole overlap,
        // so any write routed to it would be refused.
        ...stagedHandoff!.commands,
        `chmod +x /usr/local/bin/mat-lease-handoff.sh`,
        ...writeFileCommands(
          'mat-lease-handoff.service',
          '/etc/systemd/system/mat-lease-handoff.service',
        ),
        'systemctl enable --now mat-lease-handoff',
      ]
    : [];

  // Wait for the backend to serve its health check. EFS mode fails the deploy
  // (CloudFormation rolls back with the old instance still serving); EBS mode
  // only warns, since there is no signal and the old instance is already gone.
  const healthWaitCommands: string[] = [
    `echo "Waiting for MAT backend to become healthy"`,
    `HEALTHY=0`,
    `for i in $(seq 1 ${HEALTH_ATTEMPTS}); do`,
    `  curl -fsS http://localhost:2022/api/healthcheck >/dev/null 2>&1 && { HEALTHY=1; echo "MAT backend healthy"; break; }`,
    `  echo "Waiting for MAT backend health ($i/${HEALTH_ATTEMPTS})"`,
    `  sleep 10`,
    `done`,
    ...(useEfs
      ? [
          `[ "$HEALTHY" = "1" ] || { echo "MAT backend did not become healthy"; exit 1; }`,
        ]
      : [
          `[ "$HEALTHY" = "1" ] || echo "Warning: MAT backend did not become healthy in time"`,
          // Remove the maintenance page either way: an unhealthy app behind
          // the ALB is still more diagnosable than a stuck maintenance page.
          `/bin/bash /usr/local/bin/mat-maintenance-off.sh`,
        ]),
  ];

  userData.addCommands(
    '#!/bin/bash',
    'set -e',
    '',
    `# Image hashes (triggers rolling update when images change)`,
    `# mat: ${matImageHash}`,
    `# chat-agent (${chatAgentImageName}): ${kiroImageHash}`,
    `# database-engine: ${dbEngineImageHash}`,
    `# core-engine: ${coreEngineImageHash}`,
    '',
    // Defined before anything that stages a file, and used by every one of
    // them. No dependency on Docker or on /data, so it can sit up here.
    ...STAGED_FETCH_HELPER,
    '',
    '# Install Docker',
    // Amazon Linux 2023 runs its own dnf activity at boot (makecache/update
    // timers). Running yum immediately races with it: our transaction can wait
    // on the system dnf lock while the boot process clears /var/cache/dnf out
    // from under us, leaving the install to fail with "[Errno 2] No such file"
    // and Docker never installed. Wait for the lock to clear, then retry the
    // install (cleaning the cache between attempts) to recover from the race.
    '# Wait for any boot-time dnf/rpm activity to release its lock',
    'for i in $(seq 1 60); do',
    '  fuser /var/lib/rpm/.rpm.lock /var/cache/dnf/*.lock >/dev/null 2>&1 || break',
    '  echo "Waiting for dnf/rpm lock to clear ($i)"',
    '  sleep 5',
    'done',
    'yum update -y || true',
    '# Retry the Docker install to ride out the boot-time dnf cache race',
    'for i in $(seq 1 5); do',
    '  yum install -y docker && break',
    '  echo "docker install attempt $i failed; cleaning cache and retrying"',
    '  yum clean all',
    '  sleep 15',
    'done',
    // cfn-signal is not present on Amazon Linux 2023 by default; the EFS-mode
    // rolling update waits on its signal.
    ...(useEfs
      ? [
          'yum install -y aws-cfn-bootstrap || echo "Warning: failed to install aws-cfn-bootstrap"',
        ]
      : []),
    'systemctl enable --now docker || true',
    '# Fail loudly here if Docker is not running, instead of hitting a',
    '# misleading downstream error once the script keeps going.',
    'systemctl is-active --quiet docker || { echo "docker failed to start"; exit 1; }',
    '',
    '# Pre-create mat-network so both backend and the chat agent can join at launch',
    'docker network create mat-network || true',
    '',
    `aws ecr get-login-password --region ${props.awsRegion} | docker login --username AWS --password-stdin ${dbEngineRegistry}`,
    `docker pull ${dbEngineRepositoryUri}:latest  || echo "Warning: failed to pre-pull database engine image"`,
    // Pre-pull the core engine image so ensureCoreEngineRegistered can start
    // the container immediately on backend boot (no registry round-trip from
    // inside the mat container).
    ...(coreEngineRegistry === dbEngineRegistry
      ? []
      : [
          `aws ecr get-login-password --region ${props.awsRegion} | docker login --username AWS --password-stdin ${coreEngineRegistry}`,
        ]),
    `docker pull ${coreEngineRepositoryUri}:latest  || echo "Warning: failed to pre-pull core engine image"`,
    // Create script to run backend
    `cat <<'EOF' > /usr/local/bin/mat-backend.sh`,
    `#!/usr/bin/env bash`,
    `echo "MAT backend starts"`,
    // The write-lease identity has to be *stable for the life of the
    // instance*: the release instruction is matched against it precisely so a
    // backend restarted by the loop below stays stood down. An identity that
    // is `i-...` on one start of this unit and `ip-...` on the next breaks that
    // matching, so this retries until IMDS answers rather than falling back on
    // the first failure.
    //
    // `--retry-connrefused` as well as `--retry`: plain `--retry` does not
    // retry a refused connection, which is what a not-yet-ready IMDS looks
    // like, and an empty token makes the id request 401 — neither of which the
    // retry flag alone covers. Hence the outer loop too, which re-requests the
    // token each time.
    `INSTANCE_ID=""`,
    // Bounded by the clock, not by an attempt count. Each pass can itself take
    // ~30s in the worst case (two curls with --retry 2 and --max-time 5, plus
    // the sleep), so "24 attempts" was minutes of delayed container start and
    // a postponed health check when IMDS is unreachable.
    `IMDS_DEADLINE=$(( $(date +%s) + ${IMDS_WAIT_SECONDS} ))`,
    `while [ "$(date +%s)" -lt "$IMDS_DEADLINE" ]; do`,
    `  TOKEN=$(curl -fsS --retry 2 --retry-delay 1 --retry-connrefused --max-time 5 -X PUT "http://169.254.169.254/latest/api/token" -H "X-aws-ec2-metadata-token-ttl-seconds: 21600" || true)`,
    `  if [ -n "$TOKEN" ]; then`,
    `    INSTANCE_ID=$(curl -fsS --retry 2 --retry-delay 1 --retry-connrefused --max-time 5 -H "X-aws-ec2-metadata-token: $TOKEN" http://169.254.169.254/latest/meta-data/instance-id || true)`,
    `  fi`,
    `  case "$INSTANCE_ID" in i-*) break ;; esac`,
    `  echo "Waiting for the instance id from IMDS ($(( IMDS_DEADLINE - $(date +%s) ))s left)"`,
    `  INSTANCE_ID=""`,
    `  sleep 5`,
    `done`,
    // Last resort after two minutes. The host's own hostname is stable per
    // instance (DHCP assigns ip-a-b-c-d once), so it is a usable identity — but
    // it is only reached if IMDS is down for the whole window, and it is said
    // loudly because a *change* of identity is what breaks the handoff.
    `if [ -z "$INSTANCE_ID" ]; then`,
    `  INSTANCE_ID=$(hostname)`,
    `  echo "ERROR: could not read the instance id from IMDS within ${IMDS_WAIT_SECONDS}s; falling back to hostname $INSTANCE_ID for the write lease identity. A later restart that DOES reach IMDS will use a different identity, which can break lease handoff."`,
    `fi`,
    `aws ecr get-login-password --region ${props.awsRegion} | docker login --username AWS --password-stdin ${matEcrRegistry}`,
    `docker pull ${matEcrRepositoryUri}:latest`,

    `while true; do`,
    `    docker container rm -f mat-backend`,

    `    # Fetch API key from Secrets Manager`,
    `    KIRO_API_KEY=$(aws secretsmanager get-secret-value --secret-id ${kiroCredentialsSecret.secretArn} --query SecretString --output text --region ${props.awsRegion} 2>/dev/null || echo "")`,

    `    docker run -d --name mat-backend -p 2022:2022 -p 4200:4200 -p 8000:8000 --log-driver=awslogs --log-opt awslogs-region=${props.awsRegion} \\`,
    `    --log-opt awslogs-group=${matLogGroupName} --log-opt awslogs-create-group=true \\`,
    `    --add-host=host.docker.internal:host-gateway \\`,
    `    -v /var/run/docker.sock:/var/run/docker.sock \\`,
    `    -v /data:/data \\`,
    `    -e AWS_DEPLOYMENT=1 \\`,
    `    -e AWS_REGION=${props.awsRegion} \\`,
    `    -e MAT_DOCKER_HOST=host.docker.internal \\`,
    `    -e MAT_VPC_CIDR=${props.vpc.vpcCidrBlock} \\`,
    `    -e MAT_VPC_ID=${props.vpc.vpcId} \\`,
    `    -e USE_TRAEFIK=1 \\`,
    `    -e MAT_SERVICE_TOKEN=$(cat /data/service-token) \\`,
    // Names this instance in the write lease's owner and handoff files, so a
    // stalled handover says *which* instance is holding things up.
    `    -e MAT_INSTANCE_ID=$INSTANCE_ID \\`,
    // Tells the backend that /data is a file system another instance can mount
    // at the same time, which decides the journal mode (never WAL) and turns on
    // the cross-instance write lease. Passed explicitly rather than sniffed:
    // the infrastructure knows which mode it deployed, and guessing wrong here
    // is the difference between a loud error and a corrupt database.
    ...(useEfs ? [`    -e MAT_DATA_SHARED=1 \\`] : []),
    ...(props.cognitoUserPoolId
      ? [`    -e COGNITO_USER_POOL_ID=${props.cognitoUserPoolId} \\`]
      : []),
    ...(props.publicBaseUrl
      ? [`    -e PUBLIC_BASE_URL=${props.publicBaseUrl} \\`]
      : []),
    `    -e KIRO_CREDENTIALS_SECRET_ARN=${kiroCredentialsSecret.secretArn} \\`,
    `    -e MAT_CORE_ENGINE_IMAGE=${coreEngineRepositoryUri}:latest \\`,
    // Engines this deploy ships. Each deploy re-pushes `:latest` to the build
    // it bundles, so the backend repoints these engines at that alias on
    // startup — otherwise the build-specific tag captured when the engine was
    // first registered persists on the /data volume across every later deploy.
    `    -e MAT_MANAGED_ENGINE_IMAGES=${dbEngineRepositoryUri}:latest,${coreEngineRepositoryUri}:latest \\`,
    // Forwarded by the backend to every engine container: the database engine
    // runs its report prose and IaC agent on this Bedrock model.
    ...(props.chatModel ? [`    -e MAT_CHAT_MODEL=${props.chatModel} \\`] : []),
    `    \${KIRO_API_KEY:+-e KIRO_API_KEY=$KIRO_API_KEY} \\`,
    `    ${matEcrRepositoryUri}:latest `,

    `    EXIT_CODE=$(docker container wait mat-backend)`,
    `    echo "MAT backend container exited with code $EXIT_CODE"`,
    `    if [[ $EXIT_CODE == 255 ]]; then`,
    `        echo "Updating MAT backend container images"`,
    `        aws ecr get-login-password --region ${props.awsRegion} | docker login --username AWS --password-stdin ${matEcrRegistry}`,
    `        docker pull ${matEcrRepositoryUri}:latest`,
    `        echo "MAT backend container restarts"`,
    `    fi`,
    `    if [[ $EXIT_CODE == 254 ]]; then`,
    `        echo "MAT instance respawned"`,
    `        aws ec2 terminate-instances --instance-ids $INSTANCE_ID`,
    `        exit 254`,
    `    fi`,
    `    if [[ $EXIT_CODE == 0 ]]; then`,
    `        echo "MAT backend container exit"`,
    `        exit 0`,
    `    fi`,
    `done`,
    `EOF`,
    `chmod +x /usr/local/bin/mat-backend.sh`,

    // Create script to run chat agent
    `cat <<'EOF' > /usr/local/bin/mat-chat-agent.sh`,
    `#!/usr/bin/env bash`,
    `echo "MAT chat-agent starts"`,
    // The token request is hardened too, not just the id request below. A bare
    // `curl` here could return an error body or nothing, the id request would
    // then 401, and the identity would silently fall back to the hostname — so
    // the write-lease identity would be `i-...` on one boot and `ip-...` on the
    // next, defeating the stable-identity matching the release instruction
    // depends on.
    `TOKEN=$(curl -fsS --retry 3 --retry-delay 2 --max-time 5 -X PUT "http://169.254.169.254/latest/api/token" -H "X-aws-ec2-metadata-token-ttl-seconds: 21600" || true)`,
    // The same retry loop as the backend script, for the same reason: this
    // script also passes MAT_INSTANCE_ID, so an identity that is `ip-...` on
    // one start and `i-...` on the next breaks the release-instruction
    // matching the write lease depends on. `--retry` alone does not cover a
    // refused connection or an empty token, which is what a not-yet-ready IMDS
    // looks like, so the token is re-requested each pass.
    `INSTANCE_ID=""`,
    // Bounded by the clock, not by an attempt count. Each pass can itself take
    // ~30s in the worst case (two curls with --retry 2 and --max-time 5, plus
    // the sleep), so "24 attempts" was minutes of delayed container start and
    // a postponed health check when IMDS is unreachable.
    `IMDS_DEADLINE=$(( $(date +%s) + ${IMDS_WAIT_SECONDS} ))`,
    `while [ "$(date +%s)" -lt "$IMDS_DEADLINE" ]; do`,
    `  TOKEN=$(curl -fsS --retry 2 --retry-delay 1 --retry-connrefused --max-time 5 -X PUT "http://169.254.169.254/latest/api/token" -H "X-aws-ec2-metadata-token-ttl-seconds: 21600" || true)`,
    `  if [ -n "$TOKEN" ]; then`,
    `    INSTANCE_ID=$(curl -fsS --retry 2 --retry-delay 1 --retry-connrefused --max-time 5 -H "X-aws-ec2-metadata-token: $TOKEN" http://169.254.169.254/latest/meta-data/instance-id || true)`,
    `  fi`,
    `  case "$INSTANCE_ID" in i-*) break ;; esac`,
    `  echo "Waiting for the instance id from IMDS ($(( IMDS_DEADLINE - $(date +%s) ))s left)"`,
    `  INSTANCE_ID=""`,
    `  sleep 5`,
    `done`,
    `if [ -z "$INSTANCE_ID" ]; then`,
    `  INSTANCE_ID=$(hostname)`,
    `  echo "ERROR: could not read the instance id from IMDS within ${IMDS_WAIT_SECONDS}s; falling back to hostname $INSTANCE_ID for the write lease identity. A later restart that DOES reach IMDS will use a different identity, which can break lease handoff."`,
    `fi`,
    `aws ecr get-login-password --region ${props.awsRegion} | docker login --username AWS --password-stdin ${kiroEcrRegistry}`,
    `docker pull ${kiroEcrRepositoryUri}:latest`,

    `while true; do`,
    `    docker container rm -f ${chatAgentContainerName}`,

    ...(useStrandsAgent
      ? []
      : [
          `    # Fetch API key from Secrets Manager`,
          `    KIRO_API_KEY=$(aws secretsmanager get-secret-value --secret-id ${kiroCredentialsSecret.secretArn} --query SecretString --output text --region ${props.awsRegion} 2>/dev/null || echo "")`,
        ]),

    `    docker run -d --name ${chatAgentContainerName} -p 8080:8080 -p 8088:8088 --network mat-network --log-driver=awslogs --log-opt awslogs-region=${props.awsRegion} \\`,
    `    --add-host=host.docker.internal:host-gateway \\`,
    `    --log-opt awslogs-group=${kiroLogGroupName} --log-opt awslogs-create-group=true \\`,
    `    -e AWS_DEPLOYMENT=1 \\`,
    `    -e AWS_REGION=${props.awsRegion} \\`,
    `    -e MAT_DOCKER_HOST=host.docker.internal \\`,
    `    -e MAT_TRAEFIK_HOST=mat-traefik \\`,
    `    -e MAT_SERVICE_TOKEN=$(cat /data/service-token) \\`,
    // The Strands agent talks to Bedrock with the instance role (no API key);
    // the kiro agent needs the Kiro API key from Secrets Manager.
    ...(useStrandsAgent
      ? props.chatModel
        ? [`    -e MAT_CHAT_MODEL=${props.chatModel} \\`]
        : []
      : [`    \${KIRO_API_KEY:+-e KIRO_API_KEY=$KIRO_API_KEY} \\`]),
    `    ${kiroEcrRepositoryUri}:latest `,

    `    EXIT_CODE=$(docker container wait ${chatAgentContainerName})`,
    `    echo "MAT chat-agent container exited with code $EXIT_CODE"`,
    `    if [[ $EXIT_CODE == 255 ]]; then`,
    `        echo "Updating MAT chat-agent container images"`,
    `        aws ecr get-login-password --region ${props.awsRegion} | docker login --username AWS --password-stdin ${kiroEcrRegistry}`,
    `        docker pull ${kiroEcrRepositoryUri}:latest`,
    `        echo "MAT chat-agent container restarts"`,
    `    fi`,
    `    if [[ $EXIT_CODE == 0 ]]; then`,
    `        echo "MAT containers exit"`,
    `        exit 0`,
    `    fi`,
    `done`,
    `EOF`,
    `chmod +x /usr/local/bin/mat-chat-agent.sh`,

    // setup mat backend as systemd service
    `cat <<'EOF' > /etc/systemd/system/mat-backend.service`,
    `[Unit]`,
    `  Description=MAT Backend Service`,
    `  After=docker.service`,
    `  StartLimitIntervalSec=0`,
    `[Service]`,
    `  Type=simple`,
    `  Restart=always`,
    `  RestartSec=1`,
    `  User=root`,
    `  ExecStart=/bin/bash /usr/local/bin/mat-backend.sh`,
    `[Install]`,
    `  WantedBy=multi-user.target`,
    `EOF`,
    'systemctl enable mat-backend',

    // setup mat chat agent as systemd service
    `cat <<'EOF' > /etc/systemd/system/mat-chat-agent.service`,
    `[Unit]`,
    `  Description=MAT Chat Agent Service`,
    `  After=mat-backend.service`,
    `  StartLimitIntervalSec=0`,
    `[Service]`,
    `  Type=simple`,
    `  Restart=always`,
    `  RestartSec=1`,
    `  User=root`,
    `  ExecStart=/bin/bash /usr/local/bin/mat-chat-agent.sh`,
    `[Install]`,
    `  WantedBy=multi-user.target`,
    `EOF`,
    'systemctl enable mat-chat-agent',

    `echo Completed setting up MAT services.`,

    // Populate instance ID into ENV
    'TOKEN=$(curl -X PUT "http://169.254.169.254/latest/api/token" -H "X-aws-ec2-metadata-token-ttl-seconds: 21600")',
    'INSTANCE_ID=$(curl -H "X-aws-ec2-metadata-token: $TOKEN" http://169.254.169.254/latest/meta-data/instance-id)',

    ...mountDataCommands,

    // The shared secret the internal callers (MCP server, kiro-agent) present to
    // the backend in place of a Cognito identity. It lives on /data so it
    // survives an instance replacement, and it is written only after /data is
    // mounted — writing earlier would put it on the root volume, where the mount
    // would then hide it. The backend reads it from its /data mount; the
    // kiro-agent container has no such mount, so its copy is passed in as
    // MAT_SERVICE_TOKEN by the run scripts above (expanded when they run, since
    // their heredocs are quoted).
    'if [[ ! -s /data/service-token ]]; then',
    '    (umask 177 && openssl rand -hex 32 > /data/service-token)',
    'fi',

    // Persist the HTTPS listener ARN while the network is definitely up, for
    // the shutdown-time maintenance hook.
    ...(useEfs ? [] : discoverListenerCommands),
    ...maintenanceCommands,
    ...drainCommands,
    ...nfsLatencyCommands,

    // Run backend
    `echo Starting MAT Backend`,
    `systemctl start mat-backend`,

    // Run chat-agent
    `echo Starting MAT Chat Agent`,
    `systemctl start mat-chat-agent`,

    ...healthWaitCommands,
  );

  const instanceSecurityGroup = new ec2.SecurityGroup(
    scope,
    'mat-instance-security-group',
    {
      vpc: props.vpc,
      allowAllOutbound: true,
      description: 'Security group for EC2 instance',
    },
  );

  instanceSecurityGroup.addIngressRule(
    props.albSecurityGroup,
    ec2.Port.tcp(2022),
    'Allow backend API traffic from ALB',
  );

  instanceSecurityGroup.addIngressRule(
    props.albSecurityGroup,
    ec2.Port.tcp(4200),
    'Allow frontend traffic from ALB',
  );

  instanceSecurityGroup.addIngressRule(
    props.albSecurityGroup,
    ec2.Port.tcp(8888),
    'Allow Traefik API/pilet traffic from ALB',
  );

  const asg = new autoscaling.AutoScalingGroup(scope, 'mat-asg', {
    vpc: props.vpc,
    // EBS is AZ-bound, so its instances pin to the volume's AZ. EFS has a
    // mount target in every AZ, so replacements launch wherever there is
    // capacity.
    vpcSubnets: useEfs
      ? { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS }
      : {
          subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS,
          availabilityZones: [props.vpc.availabilityZones[0]],
        },
    instanceType: ec2.InstanceType.of(props.instanceClass, props.instanceSize),
    machineImage: ec2.MachineImage.latestAmazonLinux2023({
      cpuType: ec2.AmazonLinuxCpuType.ARM_64,
    }),
    securityGroup: instanceSecurityGroup,
    userData: userData,
    minCapacity: 1,
    // EFS: headroom for the replacement to run alongside the outgoing instance
    // during a rolling update, pinned back to 1 in steady state (SQLite's WAL
    // index is per-host, so a second writer exists only transiently).
    // EBS: the single-writer volume permits exactly one instance.
    maxCapacity: useEfs ? 2 : 1,
    ...(useEfs ? { desiredCapacity: 1 } : {}),
    requireImdsv2: true,
    healthChecks: autoscaling.HealthChecks.withAdditionalChecks({
      gracePeriod: Duration.minutes(10),
      additionalTypes: [autoscaling.AdditionalHealthCheckType.ELB],
    }),
    // EFS: hold the deploy until the replacement reports its backend healthy,
    // and keep the outgoing instance in service until then (zero-downtime).
    // EBS: replace in place; the maintenance page covers the cutover window.
    ...(useEfs
      ? {
          signals: autoscaling.Signals.waitForAll({
            timeout: Duration.minutes(30),
          }),
          updatePolicy: autoscaling.UpdatePolicy.rollingUpdate({
            maxBatchSize: 1,
            minInstancesInService: 1,
            minSuccessPercentage: 100,
            waitOnResourceSignals: true,
            pauseTime: Duration.minutes(30),
          }),
        }
      : {
          updatePolicy: autoscaling.UpdatePolicy.rollingUpdate({
            maxBatchSize: 1,
            pauseTime: Duration.minutes(10),
          }),
        }),
    blockDevices: [
      {
        deviceName: '/dev/xvda',
        volume: autoscaling.BlockDeviceVolume.ebs(100, {
          encrypted: true,
          volumeType: autoscaling.EbsDeviceVolumeType.GP3,
        }),
      },
    ],
  });

  // The instance profile only exists once the ASG does, so the grants for the
  // staged scripts are attached here rather than where they are declared.
  for (const staged of [
    stagedDrain,
    stagedHandoff,
    stagedMaintenanceOn,
    stagedMaintenanceOff,
    stagedMaintenanceUnit,
    stagedNfsLatency,
  ]) {
    staged?.grantRead(asg.role);
  }

  if (useEfs) {
    // Report the outcome of user data back to CloudFormation. The rolling
    // update waits on this signal, so without it a deploy would stall until
    // timeout.
    userData.addSignalOnExitCommand(asg);
  }

  // Fail the *synth* if user data is over EC2's limit, instead of letting a
  // deploy discover it.
  //
  // EC2 rejects a launch template whose user data exceeds 16 KB of raw text
  // with `InvalidUserData.Malformed`, and it does so when the launch template
  // is *updated* — so `cdk synth` and `cdk diff` both pass, the stack starts
  // updating, the update fails and the whole stack rolls back. That happened on
  // a real deploy of this change, when hardening grew the handoff script past
  // the limit on its own.
  //
  // The rendered text still holds unresolved CloudFormation tokens, which are
  // shorter than some of the values they stand for — an `${Token[TOKEN.n]}`
  // placeholder is ~20 characters and an ECR registry hostname is ~50 — so the
  // raw length under-reads. The allowance below scales with the number of
  // placeholders instead of guessing a flat margin, which keeps the check
  // honest as the script grows.
  //
  // Calibrated against this stack: 13,124 rendered with 68 placeholders, which
  // resolved to 12,569 bytes in the deployed launch template. So the estimate
  // runs deliberately high — the point is to refuse before EC2 does.
  const renderedUserData = userData.render();
  const placeholders = (renderedUserData.match(/\$\{Token\[[^\]]*\]\}/g) ?? [])
    .length;
  const worstCaseUserData =
    renderedUserData.length + placeholders * TOKEN_GROWTH_ALLOWANCE_BYTES;
  if (worstCaseUserData > EC2_USER_DATA_LIMIT_BYTES) {
    throw new Error(
      `User data could reach ${worstCaseUserData} bytes once CloudFormation ` +
        `tokens resolve (${renderedUserData.length} rendered + ` +
        `${placeholders} placeholders x ${TOKEN_GROWTH_ALLOWANCE_BYTES}B), ` +
        `over EC2's ${EC2_USER_DATA_LIMIT_BYTES}-byte limit. Ship a script ` +
        `from S3 with stagedScript() rather than trimming it.`,
    );
  }

  // Increase IMDSv2 hop limit to 2 so Docker containers can reach instance metadata
  const launchTemplate = asg.node.tryFindChild(
    'LaunchTemplate',
  ) as ec2.LaunchTemplate;
  if (launchTemplate) {
    const cfnLaunchTemplate = launchTemplate.node
      .defaultChild as ec2.CfnLaunchTemplate;
    cfnLaunchTemplate.addPropertyOverride(
      'LaunchTemplateData.MetadataOptions.HttpPutResponseHopLimit',
      2,
    );
  }

  if (useEfs && dataFileSystem) {
    // Let the instances reach the file system over NFS, and mount it with IAM.
    dataFileSystem.connections.allowDefaultPortFrom(
      instanceSecurityGroup,
      'Allow NFS from MAT instances',
    );
    dataFileSystem.grantRootAccess(asg.role);
    // grantRootAccess omits ClientMount from the file system policy, which an
    // `iam` mount requires, so add it to the resource policy explicitly. No
    // `resources`: in a file system policy the statement applies to the file
    // system itself (matching the statements grantRootAccess generates).
    dataFileSystem.addToResourcePolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        principals: [new iam.ArnPrincipal(asg.role.roleArn)],
        actions: ['elasticfilesystem:ClientMount'],
        conditions: {
          Bool: { 'elasticfilesystem:AccessedViaMountTarget': 'true' },
        },
      }),
    );
  }

  if (ebsVolume) {
    ebsVolume.grantAttachVolume(asg);
  }

  // Discover this instance's ASG, target groups and listener when draining
  // (EFS) or toggling the maintenance page (EBS). Describe calls do not
  // support resource-level permissions. The mutating grants (DeregisterTargets
  // and the maintenance rule) are scoped in createTargetGroups, where the
  // actual resources exist.
  asg.role.addToPrincipalPolicy(
    new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: [
        'autoscaling:DescribeAutoScalingInstances',
        'autoscaling:DescribeLoadBalancerTargetGroups',
        'elasticloadbalancing:DescribeTargetGroups',
        'elasticloadbalancing:DescribeListeners',
        'elasticloadbalancing:DescribeRules',
      ],
      resources: ['*'],
    }),
  );

  // Add IAM permissions for ECR and CloudWatch
  asg.role.addManagedPolicy(
    iam.ManagedPolicy.fromAwsManagedPolicyName(
      'AmazonEC2ContainerRegistryReadOnly',
    ),
  );

  asg.role.addManagedPolicy(
    iam.ManagedPolicy.fromAwsManagedPolicyName('CloudWatchAgentServerPolicy'),
  );

  // Grant permission to write to log group
  matLogGroup.grantWrite(asg.role);
  kiroLogGroup.grantWrite(asg.role);

  // Grant permission for resource group
  asg.role.addToPrincipalPolicy(
    new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ['resourcegroupstagging:TagResources', 'tag:GetResources'],
      resources: ['*'],
    }),
  );

  // Grant permission for RDS
  asg.role.addToPrincipalPolicy(
    new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: [
        'rds:DescribeDBEngineVersions',
        'rds:DescribeOrderableDBInstanceOptions',
        'ec2:DescribeInstanceTypes',
        'pricing:GetProducts',
        // Required by the database engine's RDS Database Savings Plan cost
        // scenario (savingsplans:DescribeSavingsPlansOfferingRates). Without
        // this the call returns AccessDenied, is swallowed, and the Savings
        // Plan cost degrades silently to null. The savingsplans Describe* APIs
        // do not support resource-level scoping, so the resource must be '*'.
        'savingsplans:DescribeSavingsPlansOfferingRates',
      ],
      resources: ['*'],
    }),
  );

  // Grant permission to manage Oracle connection secrets
  asg.role.addToPrincipalPolicy(
    new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: [
        'secretsmanager:CreateSecret',
        'secretsmanager:PutSecretValue',
        'secretsmanager:GetSecretValue',
        'secretsmanager:DeleteSecret',
      ],
      resources: [
        `arn:aws:secretsmanager:${Stack.of(scope).region}:${Stack.of(scope).account}:secret:mat/oracle-connections/*`,
      ],
    }),
  );

  // Grant read access to the DBC calculator secret (`mat/dbc-calculator`:
  // `{ endpoint, apiKey, userId, user_key }`), which the database engine uses to
  // fetch source/target labor cost during assessment. The secret is created
  // out-of-band; when absent the engine simply skips labor cost.
  asg.role.addToPrincipalPolicy(
    new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ['secretsmanager:GetSecretValue'],
      resources: [
        `arn:aws:secretsmanager:${Stack.of(scope).region}:${Stack.of(scope).account}:secret:mat/dbc-calculator*`,
      ],
    }),
  );

  // Grant permission to read/write Kiro CLI credentials secret
  kiroCredentialsSecret.grantRead(asg.role);
  kiroCredentialsSecret.grantWrite(asg.role);

  // The Strands chat agent and the database engine (report prose, IaC agent)
  // invoke Bedrock-hosted models with the instance role, so the grant is
  // needed whichever chat agent is selected.
  // Inference-profile ids (global./au./apac. prefixes) resolve to the
  // account-scoped inference profile ARN *and* the underlying foundation
  // model ARNs in the profile's regions, so both resource forms are needed.
  asg.role.addToPrincipalPolicy(
    new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'],
      resources: [
        'arn:aws:bedrock:*::foundation-model/*',
        `arn:aws:bedrock:*:${Stack.of(scope).account}:inference-profile/*`,
        `arn:aws:bedrock:*:${Stack.of(scope).account}:application-inference-profile/*`,
      ],
    }),
  );

  // Execution Async Tasks run against the customer's own AWS
  // account by assuming a role the customer deploys there from MAT's generated
  // IaC (design §6.7.3).
  //
  // That role's trust policy already names MAT's account as the principal, but
  // an AssumeRole whose trust policy uses an account principal needs BOTH
  // gates: the target role must trust us AND the calling role must be allowed
  // to call sts:AssumeRole. Only the first half existed, so every execution Async
  // Task failed with an AccessDenied naming this instance role — which reads
  // like a trust-policy problem on the customer's side and sends you looking in
  // the wrong account entirely.
  //
  // The resource is scoped by role-name prefix and must never become '*'.
  // sts:AssumeRole on '*' in this account reaches the CDK bootstrap roles
  // (cdk-hnb659fds-deploy-role-*), which trust <account>:root and can pass
  // cdk-hnb659fds-cfn-exec-role-* — a role holding AdministratorAccess. The
  // account segment is a wildcard because the target account is entered per
  // migration in the UI and is not known at deploy time; the role-name prefix
  // is what does the scoping, and it cannot intersect cdk-* by construction.
  asg.role.addToPrincipalPolicy(
    new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ['sts:AssumeRole'],
      resources: ['arn:aws:iam::*:role/mat-migration-executor-*'],
    }),
  );

  // Misc permission
  asg.role.addToPrincipalPolicy(
    new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ['ec2:DescribeRegions'],
      resources: ['*'],
    }),
  );

  return {
    serviceSecurityGroup: instanceSecurityGroup,
    serviceRole: asg.role,
    service: asg,
  };
}
