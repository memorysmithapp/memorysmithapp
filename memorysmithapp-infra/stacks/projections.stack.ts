/**
 * The two event consumers: the audit trail and the discovery projections
 * (INV-05, INV-06, ADR-005).
 *
 * svc-audit IS ITS OWN DEPLOYABLE, and this is the one place where the
 * separation buys something real: its role carries the explicit Deny that
 * makes the log immutable. A monolith could not offer that without a dedicated
 * principal, which is exactly what this stack creates.
 *
 * The discovery projector sits behind a queue with a dead-letter queue: the
 * queue absorbs a batch ingestion burst, and a retry or a failure there never
 * touches the hot path of the write. Beside it, the run that rebuilds the
 * link graph from zero when it is found wrong (PE5, #311).
 */

import { CfnOutput, Duration, Stack, type StackProps } from 'aws-cdk-lib';
import { Rule } from 'aws-cdk-lib/aws-events';
import { LambdaFunction, SqsQueue } from 'aws-cdk-lib/aws-events-targets';
import { SqsEventSource } from 'aws-cdk-lib/aws-lambda-event-sources';
import { Queue } from 'aws-cdk-lib/aws-sqs';
import { ComparisonOperator, TreatMissingData } from 'aws-cdk-lib/aws-cloudwatch';
import { mandatoryAlarm } from '../constructs/alarms.js';
import type { Construct } from 'constructs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { ServiceLambda } from '../constructs/service-lambda.js';
import { LinkReprojection } from '../constructs/link-reprojection.js';
import type { DataStack } from './data.stack.js';
import { physicalName, type EnvironmentConfig } from '../config/environments.js';

const here = dirname(fileURLToPath(import.meta.url));
const backend = join(here, '..', '..', 'memorysmithapp-backend');

export interface ProjectionsStackProps extends StackProps {
  readonly environment: EnvironmentConfig;
  readonly data: DataStack;
}

export class ProjectionsStack extends Stack {
  constructor(scope: Construct, id: string, props: ProjectionsStackProps) {
    super(scope, id, props);

    // ---- svc-audit ----------------------------------------------------------

    const audit = new ServiceLambda(this, 'AuditConsumer', {
      entry: join(backend, 'services', 'audit', 'src', 'main', 'handler.ts'),
      description: 'Appends every event of the bus to the audit trail. Append-only by IAM.',
      environment: { AUDIT_TABLE: props.data.auditTable.table.tableName },
      timeout: Duration.seconds(30),
    });

    // The guarantee: allow Put, DENY Update and Delete. There is no path, by
    // bug or by operator, that rewrites the past.
    props.data.auditTable.grantAppendOnly(audit.function);

    // An event the consumer could not record after its retries is kept here,
    // for 14 days, instead of being dropped: an entry of the trail is never lost
    // in silence (#699).
    const auditDlq = new Queue(this, 'AuditDeadLetter', {
      queueName: physicalName(props.environment, 'mv-audit-dlq'),
      retentionPeriod: Duration.days(14),
    });

    new Rule(this, 'AllEventsToAudit', {
      eventBus: props.data.eventBus,
      description: 'Every event of every service reaches the audit trail.',
      eventPattern: { source: [{ prefix: 'memorysmith.' }] as never },
      targets: [
        new LambdaFunction(audit.function, { retryAttempts: 3, deadLetterQueue: auditDlq }),
      ],
    });
    mandatoryAlarm(this, 'AuditDeadLetterDepth', {
      alarmDescription: 'Audit consumer: events in the dead-letter queue, not yet in the trail',
      metric: auditDlq.metricApproximateNumberOfMessagesVisible({ period: Duration.minutes(5) }),
      threshold: 1,
      evaluationPeriods: 1,
      comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: TreatMissingData.NOT_BREACHING,
    });

    // ---- svc-discovery ------------------------------------------------------

    const projectionDlq = new Queue(this, 'ProjectionDeadLetter', {
      queueName: physicalName(props.environment, 'mv-discovery-dlq'),
      retentionPeriod: Duration.days(14),
    });

    const projectionQueue = new Queue(this, 'ProjectionQueue', {
      queueName: physicalName(props.environment, 'mv-discovery'),
      visibilityTimeout: Duration.minutes(6),
      deadLetterQueue: { queue: projectionDlq, maxReceiveCount: 5 },
    });

    new Rule(this, 'KnowledgeEventsToDiscovery', {
      eventBus: props.data.eventBus,
      description:
        'Note, folder, notebook and file events feed the three discovery projections, ' +
        'deletions included.',
      eventPattern: {
        source: ['memorysmith.knowledge'],
        detailType: [
          'NotebookCreated',
          'NotebookRenamed',
          'FolderAdded',
          'FolderRenamed',
          'FolderDescribed',
          'FolderMoved',
          'FolderRemoved',
          'NotebookDeleted',
          'NoteCreated',
          'NoteUpdated',
          'NoteMoved',
          'NoteArchived',
          'NoteUnarchived',
          'NoteDeleted',
          // The purge, which says the same thing the deletion said and is the
          // one that arrives after everything else (RN-DSC-013).
          'NotePurged',
          // What a notebook keeps beside its notes: the graph learns that the
          // NAME answers, so an embed of it stops being a pending link. They
          // were missing from this list, and every kept file of every notebook
          // was counted as pending in AWS while every test passed (#185).
          'FileKept',
          'FileDeleted',
        ],
      },
      targets: [new SqsQueue(projectionQueue)],
    });

    const projector = new ServiceLambda(this, 'DiscoveryProjector', {
      entry: join(backend, 'services', 'discovery', 'src', 'main', 'handler.ts'),
      description: 'Maintains the link graph, the vector index and the curation facets.',
      environment: {
        DISCOVERY_TABLE: props.data.discoveryTable.table.tableName,
        CONTENT_BUCKET: props.data.contentBucket.bucketName,
      },
      // Embedding is the slow part, and it is asynchronous by design.
      timeout: Duration.minutes(5),
      memorySize: 1024,
    });

    projector.function.addEventSource(
      new SqsEventSource(projectionQueue, { batchSize: 10, reportBatchItemFailures: true }),
    );
    props.data.discoveryTable.table.grantReadWriteData(projector.function);
    props.data.contentBucket.grantRead(projector.function);
    mandatoryAlarm(this, 'ProjectionDeadLetterDepth', {
      alarmDescription: 'Discovery projector: messages in the dead-letter queue',
      metric: projectionDlq.metricApproximateNumberOfMessagesVisible({
        period: Duration.minutes(5),
      }),
      threshold: 1,
      evaluationPeriods: 1,
      comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: TreatMissingData.NOT_BREACHING,
    });

    // ---- The rebuild of the link graph (#311) -------------------------------

    const reprojection = new LinkReprojection(this, 'LinkReprojection', {
      entry: join(backend, 'apps', 'core-monolith', 'src', 'reproject.handler.ts'),
      stateMachineName: physicalName(props.environment, 'mv-reproject-links'),
      knowledgeTable: props.data.knowledgeTable.table,
      discoveryTable: props.data.discoveryTable.table,
      contentBucket: props.data.contentBucket,
    });
    new CfnOutput(this, 'ReprojectionStateMachineArn', {
      value: reprojection.stateMachine.stateMachineArn,
    });
  }
}
