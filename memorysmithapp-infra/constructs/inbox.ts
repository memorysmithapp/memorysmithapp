/**
 * The inbox of an environment (#731): the addresses of its zone that receive
 * mail, e.g. support@ and privacy@memorysmith.app.
 *
 * The zone's MX hands the mail to SES in the region, and a receipt rule per
 * address keeps each message whole, as SES received it, in a bucket of its own,
 * under the local part of the address (`support/<messageId>`), then calls the
 * function that tells the platform administrators, with its text. A message to
 * any other address of the zone matches no rule and is refused. `tools inbox`
 * lists, reads and answers what the bucket keeps.
 *
 * An account has one active receipt rule set in a region, which SES chooses by
 * an API call and CloudFormation does not declare: a custom resource makes this
 * one active, and deactivates it before it goes, since an active set cannot be
 * deleted. The production account and staging's hold no other.
 *
 * The bucket holds no subscription's content, only the operator's mail, and no
 * key of it starts with a subscription: INV-01 is about the product's data,
 * which nothing here touches. It is retained, and nothing expires in it: a
 * message stays until the operator deletes it.
 */

import { CfnOutput, Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import type { IUserPool } from 'aws-cdk-lib/aws-cognito';
import * as iam from 'aws-cdk-lib/aws-iam';
import { MxRecord, type IHostedZone } from 'aws-cdk-lib/aws-route53';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as ses from 'aws-cdk-lib/aws-ses';
import * as actions from 'aws-cdk-lib/aws-ses-actions';
import {
  AwsCustomResource,
  AwsCustomResourcePolicy,
  PhysicalResourceId,
} from 'aws-cdk-lib/custom-resources';
import { Construct } from 'constructs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { physicalName, type EnvironmentConfig } from '../config/environments.js';
import { ServiceLambda } from './service-lambda.js';

const here = dirname(fileURLToPath(import.meta.url));

export interface InboxProps {
  readonly environment: EnvironmentConfig;
  readonly zone: IHostedZone;
  /** The local parts that receive, e.g. `support`, of addresses of the zone. */
  readonly addresses: readonly string[];
  /** Whose platform administrators are told, by the group of the pool. */
  readonly userPool: IUserPool;
  /** The address notices leave from, on the verified identity of the zone. */
  readonly senderAddress: string;
  /** The site of the environment, where the lockup of a notice is served from. */
  readonly siteOrigin: string;
}

const pascal = (text: string): string =>
  text
    .split(/[^a-z0-9]+/i)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join('');

export class Inbox extends Construct {
  readonly bucket: s3.Bucket;

  constructor(scope: Construct, id: string, props: InboxProps) {
    super(scope, id);
    const stack = Stack.of(this);
    const zoneName = props.zone.zoneName;

    this.bucket = new s3.Bucket(this, 'Bucket', {
      encryption: s3.BucketEncryption.S3_MANAGED,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.RETAIN,
    });

    const received = new ServiceLambda(this, 'Received', {
      entry: join(
        here,
        '..',
        '..',
        'memorysmithapp-backend',
        'services',
        'access',
        'src',
        'adapters',
        'inbound',
        'mail-received.ts',
      ),
      description:
        'Keeps the summary of a message the inbox received, and tells the administrators.',
      timeout: Duration.seconds(30),
      memorySize: 512,
      environment: {
        INBOX_BUCKET: this.bucket.bucketName,
        INBOX_ADDRESSES: props.addresses.join(','),
        USER_POOL_ID: props.userPool.userPoolId,
        SENDER_ADDRESS: props.senderAddress,
        SITE_ORIGIN: props.siteOrigin,
      },
    }).function;
    // It reads the message SES kept and writes its summary beside it.
    this.bucket.grantReadWrite(received);
    received.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['ses:SendEmail'],
        resources: [
          stack.formatArn({ service: 'ses', resource: 'identity', resourceName: zoneName }),
        ],
      }),
    );
    received.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['cognito-idp:ListUsersInGroup'],
        resources: [props.userPool.userPoolArn],
      }),
    );

    const ruleSetName = physicalName(props.environment, 'memorysmith-inbox');
    const rules = new ses.ReceiptRuleSet(this, 'Rules', { receiptRuleSetName: ruleSetName });
    for (const local of props.addresses) {
      rules.addRule(`Receive${pascal(local)}`, {
        recipients: [`${local}@${zoneName}`],
        scanEnabled: true,
        tlsPolicy: ses.TlsPolicy.OPTIONAL,
        actions: [
          new actions.S3({ bucket: this.bucket, objectKeyPrefix: `${local}/` }),
          new actions.Lambda({
            function: received,
            invocationType: actions.LambdaInvocationType.EVENT,
          }),
        ],
      });
    }

    const activation = new AwsCustomResource(this, 'Active', {
      onCreate: {
        service: 'SES',
        action: 'setActiveReceiptRuleSet',
        parameters: { RuleSetName: rules.receiptRuleSetName },
        physicalResourceId: PhysicalResourceId.of(ruleSetName),
      },
      onUpdate: {
        service: 'SES',
        action: 'setActiveReceiptRuleSet',
        parameters: { RuleSetName: rules.receiptRuleSetName },
        physicalResourceId: PhysicalResourceId.of(ruleSetName),
      },
      // No name deactivates whichever set is active, which is this one.
      onDelete: { service: 'SES', action: 'setActiveReceiptRuleSet', parameters: {} },
      policy: AwsCustomResourcePolicy.fromStatements([
        new iam.PolicyStatement({ actions: ['ses:SetActiveReceiptRuleSet'], resources: ['*'] }),
      ]),
      installLatestAwsSdk: false,
    });
    activation.node.addDependency(rules);

    new MxRecord(this, 'Mx', {
      zone: props.zone,
      values: [{ priority: 10, hostName: `inbound-smtp.${stack.region}.amazonaws.com` }],
    });

    new CfnOutput(stack, 'InboxBucket', { value: this.bucket.bucketName });
    new CfnOutput(stack, 'InboxAddresses', {
      value: props.addresses.map((local) => `${local}@${zoneName}`).join(','),
    });
  }
}
