/**
 * The core deployable: the modular monolith behind api.memorysmith.app, plus
 * the outbox relay that drains its stream (ADR-005).
 *
 * Splitting into six deployables later means instantiating six of these and
 * changing the composition root; the tables, the bucket and the bus do not
 * move (ADR-005).
 */

import type { NoticeWiring } from './identity.stack.js';
import { CfnOutput, Duration, Lazy, Size, Stack, type StackProps } from 'aws-cdk-lib';
import { HttpApi, CorsHttpMethod, DomainName, HttpMethod } from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpIamAuthorizer } from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import { Rule } from 'aws-cdk-lib/aws-events';
import { SqsQueue } from 'aws-cdk-lib/aws-events-targets';
import { PolicyStatement } from 'aws-cdk-lib/aws-iam';
import {
  Architecture,
  Code,
  LayerVersion,
  type IFunction,
  Runtime,
  StartingPosition,
} from 'aws-cdk-lib/aws-lambda';
import { DynamoEventSource, SqsDlq, SqsEventSource } from 'aws-cdk-lib/aws-lambda-event-sources';
import { Queue } from 'aws-cdk-lib/aws-sqs';
import { ComparisonOperator, TreatMissingData } from 'aws-cdk-lib/aws-cloudwatch';
import { mandatoryAlarm } from '../constructs/alarms.js';
import { ARecord, RecordTarget, type IHostedZone } from 'aws-cdk-lib/aws-route53';
import { ApiGatewayv2DomainProperties, CloudFrontTarget } from 'aws-cdk-lib/aws-route53-targets';
import {
  AllowedMethods,
  CacheCookieBehavior,
  CacheHeaderBehavior,
  CachePolicy,
  CacheQueryStringBehavior,
  Distribution,
  Function as CloudFrontFunction,
  FunctionCode,
  FunctionEventType,
  FunctionRuntime,
  OriginProtocolPolicy,
  OriginRequestPolicy,
  PriceClass,
  ResponseHeadersPolicy,
  ViewerProtocolPolicy,
} from 'aws-cdk-lib/aws-cloudfront';
import { HttpOrigin } from 'aws-cdk-lib/aws-cloudfront-origins';
import type { ICertificate } from 'aws-cdk-lib/aws-certificatemanager';
import type { IUserPool } from 'aws-cdk-lib/aws-cognito';
import type { Construct } from 'constructs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { ServiceLambda } from '../constructs/service-lambda.js';
import { accessLogOf } from '../constructs/access-log.js';
import { hostOf } from '../constructs/deployment.js';
import { ApiEdge, edgeSecretOf } from '../constructs/edge-protection.js';
import { EDGE_HEADER, EDGE_SECRET_VARIABLE, UPLOAD_PROBE } from '@memorysmithapp/contracts';
import type { DataStack } from './data.stack.js';
import {
  developmentOrigins,
  physicalName,
  type EnvironmentConfig,
} from '../config/environments.js';

const here = dirname(fileURLToPath(import.meta.url));
const backend = join(here, '..', '..', 'memorysmithapp-backend');

/**
 * The browser the renderer of prints carries (#263): the compressed Chromium
 * of `@sparticuz/chromium`, as the portability service depends on it — the
 * version the lockfile pins, built for x86_64 and for the Amazon Linux of the
 * runtime. It is a layer, because esbuild bundles code and not a binary.
 */
const chromiumBinaries = join(
  dirname(
    createRequire(join(backend, 'services', 'portability', 'package.json')).resolve(
      '@sparticuz/chromium',
    ),
  ),
  '..',
  'bin',
);

/**
 * Where the connector proxy records which connector a token belongs to
 * (ADR-009). The one route of the API authorized by IAM instead of by a token:
 * no session calls it, and only the role of svc-agent may invoke it.
 */
export const CONNECTOR_BINDING_ROUTE = '/access/connector-bindings';

/**
 * How long a deletion waits before the purge walks what it invalidated. It is
 * far longer than the window ADR-003 leaves open, which is the point: a note
 * written into a folder at the instant of its removal has to be in the table
 * before the walk, or its bytes would be the one thing a deletion left behind.
 */
export const PURGE_DELAY = Duration.minutes(1);

/**
 * The query strings the public route of the community catalog reads, which
 * its edge keeps a copy apart for: the words, the language, every tag asked,
 * the size of a page and where it starts. A test reads them off the route.
 */
export const CATALOG_QUERY_STRINGS = ['q', 'language', 'tag', 'limit', 'cursor'] as const;

/**
 * The paths the edge of the community catalog forwards to the API: the public
 * route and everything under it (catalog-http.ts), and nothing else. Any other
 * path is answered `404` at the edge and never reaches the API.
 */
export const CATALOG_PATHS = ['/public/catalog', '/public/catalog/*'] as const;

/**
 * Where the API writes an object wearing the tag the content bucket expires
 * with every version in a day (`lifecycle=export`): the upload of an import,
 * which a browser puts through a link the API signs and a kept export is
 * copied to, and the draft of a preview. Tagging is granted there and nowhere
 * else, so no revision of a note or a file can be tagged to expire (INV-08).
 */
export const API_TAGGED_OBJECTS = ['s/*/imports/*', 's/*/previews/*'] as const;

/**
 * Where the transfer worker writes an object wearing that tag: the copy of a
 * model an import of a notebook created from it reads, an upload like any
 * other (#729). An export it builds is kept untagged (RN-PRT-020), and the
 * entries an import stages are discarded by revision, so it tags nothing else.
 */
export const TRANSFER_TAGGED_OBJECTS = ['s/*/imports/*'] as const;

export interface ApiStackProps extends StackProps {
  readonly environment: EnvironmentConfig;
  readonly data: DataStack;
  /** Absent on the default endpoints of AWS, with the certificates (#342). */
  readonly hostedZone?: IHostedZone | undefined;
  readonly certificate?: ICertificate | undefined;
  readonly apiDomainName: string;
  /** The host the parts of an upload are sent to, and its certificate (#241). */
  readonly uploadsDomainName: string;
  readonly uploadsCertificate?: ICertificate | undefined;
  /** The host a kept file and an export are read from, and its certificate (#255). */
  readonly filesDomainName: string;
  readonly filesCertificate?: ICertificate | undefined;
  readonly cognitoIssuer: string;
  /** The app client of the connector proxy, whose tokens write as a connector. */
  readonly connectorClientId: string;
  /**
   * The app client of the interface. The API proves a current password by
   * authenticating with it before setting a new one (#168, RN-ACC-023), which
   * is how a change is told apart from a recovery without widening the scopes
   * of the token the browser holds.
   */
  readonly webClientId: string;
  readonly frontendOrigin: string;
  /** The pool whose accounts record the language they are written to in (RN-ACC-018). */
  readonly userPool: IUserPool;
  /** How the open edition's own messages leave, when it sends any (#705). */
  readonly notices?: NoticeWiring | null;
}

/** How many prints and previews are drawn at the same time: the others wait in the queue. */
const PRINTS_AT_ONCE = 10;

export class ApiStack extends Stack {
  readonly apiOrigin: string;
  /** Where the parts of an upload are sent (#241). */
  readonly uploadsOrigin: string;
  /**
   * Where anybody reads the community catalog, through the edge (#360), or
   * null where the environment keeps no community.
   */
  readonly catalogOrigin: string | null;
  readonly httpApi: HttpApi;
  /**
   * The distribution the API is served through, where the WAF is in front
   * (#709, ADR-040); its direct address then answers only what carries the
   * header of the edge.
   */
  readonly edge: ApiEdge | null;

  constructor(scope: Construct, id: string, props: ApiStackProps) {
    super(scope, id, props);

    /** What a function behind the WAF checks every request for, or nothing (#709). */
    const edgeSecret: Record<string, string> = props.environment.waf
      ? { [EDGE_SECRET_VARIABLE]: edgeSecretOf(props.environment) }
      : {};

    /**
     * Where a transfer is handed over (RN-PRT-019). Building the archive of a
     * notebook means reading every note of it, which is exactly what does not
     * fit in the 29 seconds of the API.
     */
    const transferDlq = new Queue(this, 'TransferDeadLetter', {
      queueName: physicalName(props.environment, 'mv-transfer-dlq'),
      retentionPeriod: Duration.days(14),
    });

    const transferQueue = new Queue(this, 'TransferQueue', {
      queueName: physicalName(props.environment, 'mv-transfer'),
      // Longer than the timeout of the worker, or the same job is delivered
      // again while the first invocation is still building the archive.
      visibilityTimeout: Duration.minutes(16),
      deadLetterQueue: { queue: transferDlq, maxReceiveCount: 3 },
    });

    /**
     * Where a print is handed to its renderer (#263, RN-PRT-031). Starting a
     * browser and drawing a note does not fit in the 29 seconds of the API
     * either. A message is never retried: a person is waiting on it, and the
     * renderer leaves the reason when it cannot make the file.
     */
    const printDlq = new Queue(this, 'PrintDeadLetter', {
      queueName: physicalName(props.environment, 'mv-print-dlq'),
      retentionPeriod: Duration.days(4),
    });
    const printQueue = new Queue(this, 'PrintQueue', {
      queueName: physicalName(props.environment, 'mv-print'),
      // Longer than the timeout of the renderer.
      visibilityTimeout: Duration.minutes(6),
      deadLetterQueue: { queue: printDlq, maxReceiveCount: 1 },
    });

    /**
     * The community catalog (#360), which an installation of somebody else
     * keeps only when it says so: without it there is no edge, no public
     * route and no address of it, and the core refuses its paths.
     */
    const community = props.environment.community;
    const catalogEdge = community ? this.catalogEdge(props) : null;
    this.catalogOrigin = catalogEdge ? `https://${catalogEdge.distributionDomainName}` : null;

    const environment = {
      ACCESS_TABLE: props.data.accessTable.table.tableName,
      KNOWLEDGE_TABLE: props.data.knowledgeTable.table.tableName,
      DISCOVERY_TABLE: props.data.discoveryTable.table.tableName,
      PORTABILITY_TABLE: props.data.portabilityTable.table.tableName,
      AUDIT_TABLE: props.data.auditTable.table.tableName,
      CONTENT_BUCKET: props.data.contentBucket.bucketName,
      EVENT_BUS_NAME: props.data.eventBus.eventBusName,
      COGNITO_ISSUER: props.cognitoIssuer,
      TRANSFER_QUEUE_URL: transferQueue.queueUrl,
      PRINT_QUEUE_URL: printQueue.queueUrl,
      CONNECTOR_CLIENT_ID: props.connectorClientId,
      USER_POOL_ID: props.userPool.userPoolId,
      WEB_CLIENT_ID: props.webClientId,
      // Where a signed part is answered, instead of the bucket's own name (#241).
      UPLOADS_ORIGIN: `https://${props.uploadsDomainName}`,
      // Where a link to a kept file or an export is answered (#255).
      FILES_ORIGIN: `https://${props.filesDomainName}`,
      // The edge a withdrawal empties, and who an author is told from (#360).
      ...(catalogEdge ? { CATALOG_DISTRIBUTION_ID: catalogEdge.distributionId } : {}),
      // Off, every path of the community answers 404 before it reaches a route.
      COMMUNITY: community ? 'on' : 'off',
      // The edition (#705): the open one has a free subscription and invites.
      EDITION: props.environment.socialProviders ? 'open' : 'enterprise',
      // A connector stays bound to its refresh token as long as the app clients keep it (#707).
      SESSION_DAYS: String(props.environment.sessionDays),
      ...(props.notices?.environment ?? {}),
      ...edgeSecret,
    };

    const api = new ServiceLambda(this, 'CoreApi', {
      latencyAlarm: true,
      entry: join(backend, 'apps', 'core-monolith', 'src', 'handler.ts'),
      description: 'MemorySmith core API: access, knowledge, discovery and audit reads.',
      environment,
      timeout: Duration.seconds(29),
      memorySize: 1024,
    });

    /**
     * What the API does on an account of the pool: writes its language and
     * its name, reads the name back, and changes the password of whoever
     * proved the current one (RN-ACC-018, RN-ACC-021, RN-ACC-023). The last
     * one is three actions, because a change is an authentication, a set and
     * the end of the other sessions.
     */
    props.userPool.grant(
      api.function,
      'cognito-idp:AdminUpdateUserAttributes',
      'cognito-idp:AdminGetUser',
      'cognito-idp:AdminInitiateAuth',
      'cognito-idp:AdminSetUserPassword',
      'cognito-idp:AdminUserGlobalSignOut',
    );
    props.notices?.grant(api.function);
    // Whom the notices of the open edition go to, and whom the enterprise
    // edition leaves out of its members and its migration: the platform
    // administrators of the pool (#705, #707).
    if (props.notices || !props.environment.socialProviders) {
      props.userPool.grant(api.function, 'cognito-idp:ListUsersInGroup');
    }
    props.data.accessTable.table.grantReadWriteData(api.function);
    props.data.knowledgeTable.table.grantReadWriteData(api.function);
    props.data.discoveryTable.table.grantReadWriteData(api.function);
    props.data.portabilityTable.table.grantReadWriteData(api.function);
    transferQueue.grantSendMessages(api.function);
    printQueue.grantSendMessages(api.function);
    /**
     * Read and put, and deliberately NOT delete. `grantReadWrite` carries
     * `s3:DeleteObject*`, which includes deleting a version, and only ONE
     * principal in this system may do that: the purge worker below
     * (RN-KNW-047). The API writes revisions and never destroys one.
     */
    props.data.contentBucket.grantRead(api.function);
    grantUntaggedPut(props.data.contentBucket, api.function, API_TAGGED_OBJECTS);
    /**
     * Deleting a kept export destroys its bytes (RN-PRT-020), and on a
     * versioned bucket that means deleting a VERSION. It is scoped to
     * `exports/` and to nothing else, so no revision of a note is within its
     * reach: the one principal allowed to destroy one of those is the purge
     * worker below (INV-08). The version is the one the worker recorded when
     * it wrote the archive, so nothing is listed to find it. A version a
     * notebook model kept before #431 is a kept export too, under `models/`
     * (#353), and is destroyed the same way when its notebook is deleted.
     */
    api.function.addToRolePolicy(
      new PolicyStatement({
        actions: ['s3:DeleteObject', 's3:DeleteObjectVersion'],
        resources: [
          props.data.contentBucket.arnForObjects('s/*/exports/*'),
          props.data.contentBucket.arnForObjects('s/*/models/*'),
        ],
      }),
    );
    /**
     * An upload in parts is thrown away by deleting its row, and a finish
     * destroys the parts it joined (RN-PRT-027, RN-PRT-028): the same delete of
     * a version, scoped to `uploads/` and to nothing else — an upload is not a
     * file yet, and no revision of a file or a note is within its reach.
     */
    api.function.addToRolePolicy(
      new PolicyStatement({
        actions: ['s3:DeleteObject', 's3:DeleteObjectVersion'],
        resources: [props.data.contentBucket.arnForObjects('s/*/uploads/*')],
      }),
    );
    // The API READS the trail and can never write it: the Deny travels with
    // the grant (PE4).
    props.data.auditTable.grantRead(api.function);
    /**
     * The community catalog (#360): a withdrawal empties the edge of the public
     * route, and the operator's withdrawal tells the author, from the address
     * of the environment and from no other.
     */
    if (catalogEdge) {
      api.function.addToRolePolicy(
        new PolicyStatement({
          actions: ['cloudfront:CreateInvalidation'],
          resources: [
            `arn:aws:cloudfront::${this.account}:distribution/${catalogEdge.distributionId}`,
          ],
        }),
      );
    }

    const publicCatalog = community ? this.publicCatalogFunction(props) : null;

    /**
     * The deletion of the versions notebook models kept before #431 (#434,
     * ADR-028): a function of its own, so that what starts it — the staging
     * command and the workflow of production maintenance — may invoke it and
     * reach no table and no bucket, as the rebuild of the link graph is run
     * (ADR-017). Its role finds the records of the versions, deletes each as
     * its owner deleting it would — the archive by its revision under
     * `models/`, the record, the counter of what it occupied — and says the
     * entries of the catalog again. It reaches no notebook and no note.
     *
     * Invoked with `job: "discard-file-requests"`, the same function discards
     * the file requests and the inline uploads left open when they were retired
     * (#469, #468): the records, the counters of the room they reserved, and the
     * parts by their revision under `uploads/`. One function for both keeps the
     * roles that deliver, which may invoke it, as they are.
     */
    const forgetVersions = new ServiceLambda(this, 'ForgetModelVersions', {
      entry: join(backend, 'apps', 'core-monolith', 'src', 'forget-model-versions.handler.ts'),
      description: 'MemorySmith maintenance: deletes the versions models kept before #431.',
      functionName: physicalName(props.environment, 'mv-forget-model-versions'),
      environment: {
        PORTABILITY_TABLE: props.data.portabilityTable.table.tableName,
        CONTENT_BUCKET: props.data.contentBucket.bucketName,
      },
      timeout: Duration.minutes(5),
      memorySize: 512,
    });
    forgetVersions.function.addToRolePolicy(
      new PolicyStatement({
        actions: [
          'dynamodb:Scan',
          'dynamodb:Query',
          'dynamodb:GetItem',
          'dynamodb:PutItem',
          'dynamodb:UpdateItem',
          'dynamodb:DeleteItem',
        ],
        resources: [props.data.portabilityTable.table.tableArn],
      }),
    );
    forgetVersions.function.addToRolePolicy(
      new PolicyStatement({
        actions: ['s3:DeleteObject', 's3:DeleteObjectVersion'],
        resources: [
          props.data.contentBucket.arnForObjects('s/*/models/*'),
          props.data.contentBucket.arnForObjects('s/*/uploads/*'),
        ],
      }),
    );

    // ---- The outbox relay ---------------------------------------------------

    const relayDlq = new Queue(this, 'RelayDeadLetter', {
      queueName: physicalName(props.environment, 'mv-outbox-dlq'),
      retentionPeriod: Duration.days(14),
    });

    const relay = new ServiceLambda(this, 'OutboxRelay', {
      entry: join(backend, 'apps', 'core-monolith', 'src', 'relay.handler.ts'),
      description: 'Drains the transactional outbox into the event bus.',
      environment: {
        KNOWLEDGE_TABLE: props.data.knowledgeTable.table.tableName,
        EVENT_BUS_NAME: props.data.eventBus.eventBusName,
      },
      timeout: Duration.seconds(30),
    });

    relay.function.addEventSource(
      new DynamoEventSource(props.data.knowledgeTable.table, {
        startingPosition: StartingPosition.TRIM_HORIZON,
        batchSize: 25,
        retryAttempts: 3,
        onFailure: new SqsDlq(relayDlq),
      }),
    );
    props.data.knowledgeTable.table.grantReadWriteData(relay.function);
    props.data.eventBus.grantPutEventsTo(relay.function);

    // The same relay over mv-access, whose outbox nothing drained until a
    // share of a notebook had to reach the trail (RN-ACC-024). Access events
    // move no counter, so it only reads the stream and publishes.
    const accessRelay = new ServiceLambda(this, 'AccessOutboxRelay', {
      entry: join(backend, 'apps', 'core-monolith', 'src', 'access-relay.handler.ts'),
      description: 'Drains the transactional outbox of Access into the event bus.',
      environment: {
        ACCESS_TABLE: props.data.accessTable.table.tableName,
        EVENT_BUS_NAME: props.data.eventBus.eventBusName,
      },
      timeout: Duration.seconds(30),
    });

    accessRelay.function.addEventSource(
      new DynamoEventSource(props.data.accessTable.table, {
        startingPosition: StartingPosition.TRIM_HORIZON,
        batchSize: 25,
        retryAttempts: 3,
        onFailure: new SqsDlq(relayDlq),
      }),
    );
    props.data.eventBus.grantPutEventsTo(accessRelay.function);

    // The depth of the relay dead-letter queue is one of the four mandatory
    // alarms: a message sitting there is an event that never
    // reached the trail.
    mandatoryAlarm(this, 'RelayDeadLetterDepth', {
      alarmDescription: 'Outbox relay: messages in the dead-letter queue',
      metric: relayDlq.metricApproximateNumberOfMessagesVisible({ period: Duration.minutes(5) }),
      threshold: 1,
      evaluationPeriods: 1,
      comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: TreatMissingData.NOT_BREACHING,
    });

    // ---- The purge ----------------------------------------------------------

    /**
     * What a deletion invalidated stops existing (RN-KNW-047). The queue is
     * fed by the deletion events themselves and delivers with a DELAY, which
     * is what closes the window ADR-003 leaves open: a note that landed in a
     * folder at the instant of its removal is already in the table when the
     * worker walks it.
     */
    const purgeDlq = new Queue(this, 'PurgeDeadLetter', {
      queueName: physicalName(props.environment, 'mv-purge-dlq'),
      retentionPeriod: Duration.days(14),
    });

    const purgeQueue = new Queue(this, 'PurgeQueue', {
      queueName: physicalName(props.environment, 'mv-purge'),
      deliveryDelay: PURGE_DELAY,
      // Longer than the timeout of the worker, or the same message is
      // delivered again while the first invocation is still purging.
      visibilityTimeout: Duration.minutes(16),
      deadLetterQueue: { queue: purgeDlq, maxReceiveCount: 5 },
    });

    new Rule(this, 'DeletionsToPurge', {
      eventBus: props.data.eventBus,
      description: 'Every deletion feeds the purge of what it invalidated.',
      eventPattern: {
        source: ['memorysmith.knowledge'],
        detailType: [
          'NoteDeleted',
          'TemplateDeleted',
          'GuidanceDeleted',
          // An agent profile deleted on its own (#586).
          'AgentProfileDeleted',
          'FolderRemoved',
          'NotebookDeleted',
          // The bytes of a file deleted on its own (#372).
          'FileDeleted',
          // The rows of a table deleted on its own (#366).
          'TableDeleted',
        ],
      },
      targets: [new SqsQueue(purgeQueue)],
    });

    const purge = new ServiceLambda(this, 'ContentPurge', {
      entry: join(backend, 'apps', 'core-monolith', 'src', 'purge.handler.ts'),
      description: 'Destroys the content and the items a deletion invalidated.',
      environment: {
        KNOWLEDGE_TABLE: props.data.knowledgeTable.table.tableName,
        CONTENT_BUCKET: props.data.contentBucket.bucketName,
        PURGE_QUEUE_URL: purgeQueue.queueUrl,
        // A purged notebook keeps its life in the trail and loses what
        // happened inside it (RN-AUD-011).
        AUDIT_TABLE: props.data.auditTable.table.tableName,
      },
      // A subtree larger than one invocation continues in a new message, so
      // the ceiling is what one message should hold open and not what a
      // notebook holds.
      timeout: Duration.minutes(15),
    });

    // One message at a time: each carries a whole deletion, and a batch would
    // make one slow purge hold up four others.
    purge.function.addEventSource(new SqsEventSource(purgeQueue, { batchSize: 1 }));
    props.data.knowledgeTable.table.grantReadWriteData(purge.function);
    // What did not fit in one invocation carries on in a message of its own.
    purgeQueue.grantSendMessages(purge.function);
    props.data.contentBucket.grantRead(purge.function);

    /**
     * The one policy in the system that destroys a byte. It is written by hand
     * rather than taken from a grant helper, because `grantDelete` and
     * `grantReadWrite` hand out more than this and to more principals than
     * this one: listing the versions of an object and deleting them belongs to
     * this role and to no other.
     */
    purge.function.addToRolePolicy(
      new PolicyStatement({
        actions: ['s3:DeleteObject', 's3:DeleteObjectVersion'],
        resources: [props.data.contentBucket.arnForObjects('*')],
      }),
    );
    purge.function.addToRolePolicy(
      new PolicyStatement({
        actions: ['s3:ListBucketVersions'],
        resources: [props.data.contentBucket.bucketArn],
      }),
    );

    /**
     * And the one principal that may remove an entry of the trail (INV-06,
     * RN-AUD-011). It is the same worker for the same reason: what destroys is
     * one thing, reached through a port of its own. Every other role of the
     * system keeps its explicit Deny.
     */
    props.data.auditTable.grantTrailPurge(purge.function);

    // A message in this queue is content that was deleted and still exists,
    // which is a promise of the product left unkept.
    mandatoryAlarm(this, 'PurgeDeadLetterDepth', {
      alarmDescription: 'Content purge: messages in the dead-letter queue',
      metric: purgeDlq.metricApproximateNumberOfMessagesVisible({ period: Duration.minutes(5) }),
      threshold: 1,
      evaluationPeriods: 1,
      comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: TreatMissingData.NOT_BREACHING,
    });

    // ---- The transfer worker ------------------------------------------------

    const transfers = new ServiceLambda(this, 'TransferWorker', {
      entry: join(backend, 'apps', 'core-monolith', 'src', 'transfer.handler.ts'),
      description: 'Builds the archive of an export, and records how far it got.',
      environment: {
        KNOWLEDGE_TABLE: props.data.knowledgeTable.table.tableName,
        PORTABILITY_TABLE: props.data.portabilityTable.table.tableName,
        // An IMPORT writes as the person who asked for it, so the worker
        // resolves the role they hold where the API resolves it (RN-PRT-018).
        ACCESS_TABLE: props.data.accessTable.table.tableName,
        // An export may carry the history of the notebook (RN-PRT-022), and an
        // import brings one back (RN-PRT-023).
        AUDIT_TABLE: props.data.auditTable.table.tableName,
        // Read for the system table alone, which a dashboard may draw from (#517).
        DISCOVERY_TABLE: props.data.discoveryTable.table.tableName,
        CONTENT_BUCKET: props.data.contentBucket.bucketName,
      },
      // A notebook of thousands of notes is read note by note from the object
      // store: the ceiling is what one notebook should hold open.
      timeout: Duration.minutes(15),
      memorySize: 1024,
    });

    // One at a time: each message is a whole notebook, and a batch would make
    // one large export hold up the others.
    transfers.function.addEventSource(new SqsEventSource(transferQueue, { batchSize: 1 }));
    /**
     * An export READS the notebook and an import WRITES one, through the same
     * use cases the API writes with: the same quota, the same limits and the
     * same events, which reach the outbox of this table (RN-PRT-018).
     */
    props.data.knowledgeTable.table.grantReadWriteData(transfers.function);
    props.data.portabilityTable.table.grantReadWriteData(transfers.function);
    // Read alone: the worker resolves a role and never changes one.
    props.data.accessTable.table.grantReadData(transfers.function);
    // Read alone: the projections are written by the projector, from events (#517).
    props.data.discoveryTable.table.grantReadData(transfers.function);
    props.data.contentBucket.grantRead(transfers.function);
    // It tags the copy of a model under `imports/` and nothing else (#729):
    // an export is kept untagged (RN-PRT-020), and the entries an import
    // stages are discarded by revision.
    grantUntaggedPut(props.data.contentBucket, transfers.function, TRANSFER_TAGGED_OBJECTS);
    /**
     * An import discards its upload once it ends, whichever way it ended
     * (RN-PRT-014). The API used to hold this, because the import used to run
     * there; it runs HERE now, and the permission travels with the work.
     *
     * It is a delete of the current object under `imports/` and nowhere else,
     * and never of a version: on a versioned bucket it leaves a marker, the
     * lifecycle rule of the tag expires what is left, and no revision of a
     * note is within its reach (INV-08).
     */
    transfers.function.addToRolePolicy(
      new PolicyStatement({
        actions: ['s3:DeleteObject'],
        resources: [props.data.contentBucket.arnForObjects('s/*/imports/*')],
      }),
    );
    /**
     * The finish of an upload in parts runs here since #480: it joins the
     * parts, reads the whole back to hold it to its hash, copies it where a
     * file lives and destroys what it joined, the delete of a version the API
     * holds for `uploads/` and for nothing else.
     */
    transfers.function.addToRolePolicy(
      new PolicyStatement({
        actions: ['s3:DeleteObject', 's3:DeleteObjectVersion'],
        resources: [props.data.contentBucket.arnForObjects('s/*/uploads/*')],
      }),
    );
    /**
     * The trail, read and appended to and nothing else: an export may carry
     * the history of a notebook and an import writes one back, keeping the
     * person and the instant each entry carried (RN-PRT-022, RN-PRT-023).
     * Altering an entry is denied here as everywhere, and removing one belongs
     * to the purge alone (INV-06).
     */
    props.data.auditTable.grantReadAndAppend(transfers.function);

    // A message here is an export somebody asked for and will never get.
    mandatoryAlarm(this, 'TransferDeadLetterDepth', {
      alarmDescription: 'Transfer worker: messages in the dead-letter queue',
      metric: transferDlq.metricApproximateNumberOfMessagesVisible({ period: Duration.minutes(5) }),
      threshold: 1,
      evaluationPeriods: 1,
      comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: TreatMissingData.NOT_BREACHING,
    });

    // ---- The renderer of prints and previews (#263, #260) -------------------

    const chromium = new LayerVersion(this, 'Chromium', {
      code: Code.fromAsset(chromiumBinaries),
      compatibleArchitectures: [Architecture.X86_64],
      compatibleRuntimes: [Runtime.NODEJS_24_X],
      description: 'The compressed Chromium the renderer of prints opens pages in.',
    });

    const printer = new ServiceLambda(this, 'PrintRenderer', {
      entry: join(backend, 'apps', 'core-monolith', 'src', 'print.handler.ts'),
      description:
        'Opens the print or the preview page of a note as the person who asked, and saves it as a PDF or a PNG.',
      environment: {
        CONTENT_BUCKET: props.data.contentBucket.bucketName,
        // The page is opened on the application, and reaches its API and the
        // host its pictures are served on — and nothing else.
        SITE_ORIGIN: props.frontendOrigin,
        API_ORIGIN: `https://${props.apiDomainName}`,
        FILES_ORIGIN: `https://${props.filesDomainName}`,
        CHROMIUM_DIRECTORY: '/opt',
      },
      // The binary is built for x86_64 only, and it unpacks into /tmp.
      architecture: Architecture.X86_64,
      layers: [chromium],
      memorySize: 2048,
      ephemeralStorageSize: Size.mebibytes(1024),
      // A whole notebook is drawn and saved in one invocation (#746).
      timeout: Duration.minutes(5),
    });
    // One job at a time: a browser draws one page well, and a batch would
    // make one long note hold up the others.
    printer.function.addEventSource(
      new SqsEventSource(printQueue, { batchSize: 1, maxConcurrency: PRINTS_AT_ONCE }),
    );
    // It writes the file, or the reason there is none, under `prints/` and
    // `previews/` alone, and reads only the draft a preview draws (#260),
    // which the API kept under `previews/`: the page reads everything else
    // through the API, as the person who asked.
    // Each of them tagged to expire in a day, and nothing it may tag but them.
    printer.function.addToRolePolicy(
      new PolicyStatement({
        actions: ['s3:PutObject', 's3:PutObjectTagging'],
        resources: [
          props.data.contentBucket.arnForObjects('s/*/prints/*'),
          props.data.contentBucket.arnForObjects('s/*/previews/*'),
        ],
      }),
    );
    props.data.contentBucket.grantRead(printer.function, 's/*/previews/*');

    mandatoryAlarm(this, 'PrintDeadLetterDepth', {
      alarmDescription: 'Print renderer: messages in the dead-letter queue',
      metric: printDlq.metricApproximateNumberOfMessagesVisible({ period: Duration.minutes(5) }),
      threshold: 1,
      evaluationPeriods: 1,
      comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: TreatMissingData.NOT_BREACHING,
    });

    // ---- The HTTP surface ---------------------------------------------------

    // Behind the WAF the host of the API is its distribution's, and API Gateway
    // keeps no domain of its own (#709).
    const waf = props.environment.waf;
    const domain =
      props.hostedZone && props.certificate && !waf
        ? new DomainName(this, 'ApiDomain', {
            domainName: props.apiDomainName,
            certificate: props.certificate,
          })
        : undefined;

    this.httpApi = new HttpApi(this, 'HttpApi', {
      apiName: 'memorysmith-api',
      defaultIntegration: new HttpLambdaIntegration('CoreIntegration', api.function),
      corsPreflight: {
        allowOrigins: [props.frontendOrigin, ...developmentOrigins(props.environment)],
        allowMethods: [
          CorsHttpMethod.GET,
          CorsHttpMethod.POST,
          CorsHttpMethod.PUT,
          CorsHttpMethod.PATCH,
          CorsHttpMethod.DELETE,
          CorsHttpMethod.OPTIONS,
        ],
        allowHeaders: ['authorization', 'content-type'],
        // What answered, readable by the interface and by a test,
        // and the id its log lines are found by.
        exposeHeaders: ['x-memorysmith-environment', 'x-memorysmith-version', 'x-correlation-id'],
        maxAge: Duration.hours(1),
      },
      ...(domain ? { defaultDomainMapping: { domainName: domain } } : {}),
    });

    // One line per request the gateway answered, its refusals included.
    accessLogOf(this, 'ApiAccessLogs', this.httpApi);

    // The gateway refuses an unsigned request before it reaches the function,
    // and the function checks that the gateway did.
    this.httpApi.addRoutes({
      path: CONNECTOR_BINDING_ROUTE,
      methods: [HttpMethod.POST],
      integration: new HttpLambdaIntegration('ConnectorBindingIntegration', api.function),
      authorizer: new HttpIamAuthorizer(),
    });

    // Anybody, an account or none, reaches the catalog on these paths (#360);
    // the function answers what an entry says and nothing else.
    if (publicCatalog) {
      const catalogIntegration = new HttpLambdaIntegration(
        'PublicCatalogIntegration',
        publicCatalog,
      );
      this.httpApi.addRoutes({
        path: '/public/catalog',
        methods: [HttpMethod.GET],
        integration: catalogIntegration,
      });
      this.httpApi.addRoutes({
        path: '/public/catalog/{proxy+}',
        methods: [HttpMethod.GET],
        integration: catalogIntegration,
      });
    }

    this.edge = waf
      ? new ApiEdge(this, 'ApiEdge', {
          environment: props.environment,
          waf,
          surface: 'api',
          httpApi: this.httpApi,
          domainName: props.hostedZone ? props.apiDomainName : undefined,
          certificate: props.hostedZone ? props.certificate : undefined,
        })
      : null;

    // The same record, moved to the distribution when the WAF is in front:
    // an alias changed in place, so the host never stops resolving (#709).
    const apiTarget = this.edge
      ? new CloudFrontTarget(this.edge.distribution)
      : domain
        ? new ApiGatewayv2DomainProperties(domain.regionalDomainName, domain.regionalHostedZoneId)
        : null;
    if (props.hostedZone && apiTarget) {
      new ARecord(this, 'ApiRecord', {
        zone: props.hostedZone,
        recordName: props.apiDomainName,
        target: RecordTarget.fromAlias(apiTarget),
      });
    } else {
      // What the next synthesis of the delivery reads back as this host (#342).
      new CfnOutput(this, 'ApiHost', {
        value: this.edge
          ? this.edge.distribution.distributionDomainName
          : hostOf(this.httpApi.apiEndpoint),
      });
    }

    this.apiOrigin = `https://${props.apiDomainName}`;
    // Where the functional suite finds the address API Gateway gave the API,
    // which answers nobody but its distribution behind the WAF (#709).
    new CfnOutput(this, 'ApiId', { value: this.httpApi.apiId });

    /**
     * The host the parts of an upload are sent to (#241, RN-PRT-027). A part is
     * signed by S3 exactly as before, for the bucket's own host, and answered on
     * this one: CloudFront forwards every query string and every header but
     * Host, so S3 receives the very request that was signed — same path, same
     * query, its own host — and checks the signature itself. Nothing re-signs,
     * nothing authorises in between, and no function sees the bytes, so the
     * 6 MB of a request stays out of the way.
     *
     * Caching is off and every method is allowed: what reaches the bucket is
     * only what a signature of S3 already allows, and the bucket keeps blocking
     * public access. The Origin header travels too, so the CORS of the bucket
     * answers the site as it does on the bucket's own host.
     *
     * One path is answered by the host itself: `GET /probe` (#467), with `200`
     * and the fixed body of `UPLOAD_PROBE`, by a function at the edge, so no
     * request reaches the bucket or a Lambda. An agent's code fetches it before
     * it opens an upload: every other unsigned GET here answers `403`, as the
     * egress proxy of a chat that blocks the host does, so only that body says
     * the sandbox reaches this host.
     */
    const uploadsOriginOfBucket = new HttpOrigin(
      props.data.contentBucket.bucketRegionalDomainName,
      {
        protocolPolicy: OriginProtocolPolicy.HTTPS_ONLY,
      },
    );
    const probe = new CloudFrontFunction(this, 'UploadsProbe', {
      comment: 'Answers GET /probe on the upload host, at the edge (#467)',
      runtime: FunctionRuntime.JS_2_0,
      code: FunctionCode.fromInline(`
function handler(event) {
  return {
    statusCode: 200,
    statusDescription: 'OK',
    headers: {
      'content-type': { value: 'text/plain; charset=utf-8' },
      'cache-control': { value: 'no-store' },
      'access-control-allow-origin': { value: '*' },
    },
    body: { encoding: 'text', data: ${JSON.stringify(UPLOAD_PROBE.body)} },
  };
}
`),
    });
    const uploads = new Distribution(this, 'UploadsDistribution', {
      comment: `MemorySmith uploads (${props.environment.name})`,
      ...(props.uploadsCertificate
        ? { domainNames: [props.uploadsDomainName], certificate: props.uploadsCertificate }
        : {}),
      priceClass: PriceClass.PRICE_CLASS_100,
      defaultBehavior: {
        origin: uploadsOriginOfBucket,
        allowedMethods: AllowedMethods.ALLOW_ALL,
        cachePolicy: CachePolicy.CACHING_DISABLED,
        originRequestPolicy: OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
        viewerProtocolPolicy: ViewerProtocolPolicy.HTTPS_ONLY,
      },
      additionalBehaviors: {
        [UPLOAD_PROBE.path]: {
          origin: uploadsOriginOfBucket,
          allowedMethods: AllowedMethods.ALLOW_GET_HEAD,
          cachePolicy: CachePolicy.CACHING_DISABLED,
          viewerProtocolPolicy: ViewerProtocolPolicy.HTTPS_ONLY,
          functionAssociations: [{ function: probe, eventType: FunctionEventType.VIEWER_REQUEST }],
        },
      },
    });
    if (props.hostedZone) {
      new ARecord(this, 'UploadsRecord', {
        zone: props.hostedZone,
        recordName: props.uploadsDomainName,
        target: RecordTarget.fromAlias(new CloudFrontTarget(uploads)),
      });
    } else {
      new CfnOutput(this, 'UploadsHost', { value: uploads.distributionDomainName });
    }
    this.uploadsOrigin = `https://${props.uploadsDomainName}`;

    /**
     * The host a kept file and an export are read from (#255, RN-KNW-075).
     * The same arrangement as the uploads host, in the other direction: the
     * API signs the GET for the bucket's own host and answers it on this one,
     * and CloudFront hands S3 the very request it signed, so the link expires
     * when it always did and an altered one is refused by S3 itself.
     *
     * It is a distribution of its own, with a certificate of its own, rather
     * than a second name on the uploads one: a read allows only a read, and the
     * headers it adds are for what a browser renders. `files.{zone}` is an
     * origin apart from the product's, which is what keeps something somebody
     * uploaded from ever running as the application; `nosniff` and a policy
     * that sandboxes the document and allows no script make that hold by
     * header too — an SVG opened in its own tab runs nothing, while a picture,
     * a PDF and a recording still show where they are opened.
     *
     * It answers the site with CORS on a read, and nothing else (#466,
     * RN-KNW-090): the files page reads the bytes of a kept file with `fetch`
     * to check it against the person's original, which a canvas cannot do
     * with an `<img>` of another origin. Only the product's own origin, only
     * GET and HEAD, no credentials: what a script of the site can read is what
     * the signed link already let anyone holding it download.
     */
    const filesHeaders = new ResponseHeadersPolicy(this, 'FilesHeaders', {
      comment: `MemorySmith files (${props.environment.name})`,
      corsBehavior: {
        accessControlAllowCredentials: false,
        accessControlAllowHeaders: ['*'],
        accessControlAllowMethods: ['GET', 'HEAD'],
        accessControlAllowOrigins: [props.frontendOrigin],
        // A kept export is read by ranges to show what it holds (#484): the
        // page learns the size of the whole from the range it was answered.
        accessControlExposeHeaders: ['Content-Range', 'Content-Length', 'Accept-Ranges'],
        originOverride: true,
      },
      securityHeadersBehavior: {
        contentTypeOptions: { override: true },
        contentSecurityPolicy: {
          contentSecurityPolicy:
            "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox",
          override: true,
        },
      },
    });
    /**
     * Why not `CachingDisabled`, as on the uploads host: under it CloudFront
     * drops the `response-content-type` and `response-content-disposition`
     * of the query before it reaches S3, while forwarding every other
     * parameter, so S3 sees a request it never signed and answers
     * `SignatureDoesNotMatch` — found on staging, where a plain signed GET
     * passed and one naming its disposition did not. Those two are what make
     * a PDF open where it is opened and save under its name where it is
     * saved (RN-KNW-075), so they have to arrive. A query string travels
     * whole when the cache policy names it, and naming it needs a TTL above
     * zero; the default stays at zero and S3 sends no Cache-Control, so
     * nothing is kept, and a link is its own key anyway.
     */
    const filesCache = new CachePolicy(this, 'FilesCache', {
      comment: `MemorySmith files (${props.environment.name}): the whole signed query reaches S3`,
      defaultTtl: Duration.seconds(0),
      minTtl: Duration.seconds(0),
      maxTtl: Duration.seconds(1),
      queryStringBehavior: CacheQueryStringBehavior.all(),
      headerBehavior: CacheHeaderBehavior.none(),
      cookieBehavior: CacheCookieBehavior.none(),
    });
    const files = new Distribution(this, 'FilesDistribution', {
      comment: `MemorySmith files (${props.environment.name})`,
      ...(props.filesCertificate
        ? { domainNames: [props.filesDomainName], certificate: props.filesCertificate }
        : {}),
      priceClass: PriceClass.PRICE_CLASS_100,
      defaultBehavior: {
        origin: new HttpOrigin(props.data.contentBucket.bucketRegionalDomainName, {
          protocolPolicy: OriginProtocolPolicy.HTTPS_ONLY,
        }),
        allowedMethods: AllowedMethods.ALLOW_GET_HEAD_OPTIONS,
        cachePolicy: filesCache,
        originRequestPolicy: OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
        responseHeadersPolicy: filesHeaders,
        viewerProtocolPolicy: ViewerProtocolPolicy.HTTPS_ONLY,
      },
    });
    if (props.hostedZone) {
      new ARecord(this, 'FilesRecord', {
        zone: props.hostedZone,
        recordName: props.filesDomainName,
        target: RecordTarget.fromAlias(new CloudFrontTarget(files)),
      });
    } else {
      new CfnOutput(this, 'FilesHost', { value: files.distributionDomainName });
    }
  }

  /**
   * The edge in front of the public route of the community catalog (#356,
   * #360). Anonymous reads are kept a minute, so a crowd reading the catalog
   * does not become Lambda and DynamoDB; a withdrawal empties it at once,
   * which is the API's one CloudFront permission. It answers on the
   * distribution's own host, so no certificate or record is needed, and it
   * carries the CORS of the site itself: the Origin of a request is not part
   * of what it keeps, so the gateway's answer to it cannot be.
   *
   * It forwards the paths of the public route alone (`CATALOG_PATHS`). Its
   * origin is the API, reached behind the WAF at its own address with the
   * header of the edge, so a path outside the catalog would reach every
   * route of the API past the WAF; the default behavior answers `404` by a
   * function at the edge instead, and nothing behind it runs.
   */
  private catalogEdge(props: ApiStackProps): Distribution {
    const catalogCors = new ResponseHeadersPolicy(this, 'CatalogHeaders', {
      comment: `MemorySmith catalog (${props.environment.name})`,
      corsBehavior: {
        accessControlAllowCredentials: false,
        accessControlAllowHeaders: ['content-type'],
        accessControlAllowMethods: ['GET', 'HEAD', 'OPTIONS'],
        accessControlAllowOrigins: [props.frontendOrigin, ...developmentOrigins(props.environment)],
        accessControlExposeHeaders: ['x-memorysmith-environment', 'x-memorysmith-version'],
        originOverride: true,
      },
    });
    const catalogCache = new CachePolicy(this, 'CatalogCache', {
      comment: `MemorySmith catalog (${props.environment.name}): a minute at the edge`,
      defaultTtl: Duration.seconds(60),
      minTtl: Duration.seconds(0),
      maxTtl: Duration.minutes(5),
      // Every query string the public route reads
      // (memorysmithapp-backend/services/portability/src/adapters/catalog-http.ts),
      // so a page, a tag or a limit is never answered with another one's copy.
      queryStringBehavior: CacheQueryStringBehavior.allowList(...CATALOG_QUERY_STRINGS),
      headerBehavior: CacheHeaderBehavior.none(),
      cookieBehavior: CacheCookieBehavior.none(),
    });
    // Behind the WAF it reaches the API at its own address, with the header
    // of the edge, so the rate per address of the API's own distribution
    // never counts the edge of the catalog (#709).
    const api = props.environment.waf
      ? new HttpOrigin(Lazy.string({ produce: () => hostOf(this.httpApi.apiEndpoint) }), {
          protocolPolicy: OriginProtocolPolicy.HTTPS_ONLY,
          customHeaders: { [EDGE_HEADER]: edgeSecretOf(props.environment) },
        })
      : new HttpOrigin(props.apiDomainName, {
          protocolPolicy: OriginProtocolPolicy.HTTPS_ONLY,
        });
    const catalog = {
      origin: api,
      allowedMethods: AllowedMethods.ALLOW_GET_HEAD_OPTIONS,
      cachePolicy: catalogCache,
      originRequestPolicy: OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
      responseHeadersPolicy: catalogCors,
      viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
    };
    const elsewhere = new CloudFrontFunction(this, 'CatalogElsewhere', {
      comment: 'Answers 404 at the edge of the catalog to any path outside it',
      runtime: FunctionRuntime.JS_2_0,
      code: FunctionCode.fromInline(`
function handler(event) {
  return {
    statusCode: 404,
    statusDescription: 'Not Found',
    headers: {
      'content-type': { value: 'application/json' },
      'cache-control': { value: 'no-store' },
    },
    body: { encoding: 'text', data: '{"code":"NOT_FOUND","message":"Not found"}' },
  };
}
`),
    });
    return new Distribution(this, 'CatalogDistribution', {
      comment: `MemorySmith community catalog (${props.environment.name})`,
      priceClass: PriceClass.PRICE_CLASS_100,
      defaultBehavior: {
        origin: api,
        allowedMethods: AllowedMethods.ALLOW_GET_HEAD,
        cachePolicy: CachePolicy.CACHING_DISABLED,
        viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        functionAssociations: [
          { function: elsewhere, eventType: FunctionEventType.VIEWER_REQUEST },
        ],
      },
      additionalBehaviors: Object.fromEntries(CATALOG_PATHS.map((path) => [path, catalog])),
    });
  }

  /**
   * The public route of the catalog, a function of its own (#356): what it
   * may reach is what makes it safe to answer anybody. It reads the catalog
   * partition of the portability table and nothing else of it, the status of
   * a subscription and no other attribute of the access table, and what a
   * published model notebook is read with as it stands (#431, ADR-028): the
   * items of the knowledge table, the content of notes, Guidance and
   * Templates, and the trail of the notebook through its index. It writes
   * nothing, and every read starts from a catalog entry (INV-02).
   */
  private publicCatalogFunction(props: ApiStackProps): IFunction {
    const publicCatalog = new ServiceLambda(this, 'PublicCatalog', {
      entry: join(backend, 'apps', 'core-monolith', 'src', 'catalog.handler.ts'),
      description: 'MemorySmith community catalog: the public, read-only route.',
      environment: {
        PORTABILITY_TABLE: props.data.portabilityTable.table.tableName,
        ACCESS_TABLE: props.data.accessTable.table.tableName,
        KNOWLEDGE_TABLE: props.data.knowledgeTable.table.tableName,
        AUDIT_TABLE: props.data.auditTable.table.tableName,
        CONTENT_BUCKET: props.data.contentBucket.bucketName,
        // Only the catalog's own edge and the connector reach it behind the WAF (#709).
        ...(props.environment.waf
          ? { [EDGE_SECRET_VARIABLE]: edgeSecretOf(props.environment) }
          : {}),
      },
      timeout: Duration.seconds(20),
      memorySize: 512,
    });
    publicCatalog.function.addToRolePolicy(
      new PolicyStatement({
        actions: ['dynamodb:GetItem', 'dynamodb:Query'],
        resources: [props.data.portabilityTable.table.tableArn],
        conditions: { 'ForAllValues:StringEquals': { 'dynamodb:LeadingKeys': ['CATALOG'] } },
      }),
    );
    publicCatalog.function.addToRolePolicy(
      new PolicyStatement({
        actions: ['dynamodb:GetItem'],
        resources: [props.data.accessTable.table.tableArn],
        conditions: {
          'ForAllValues:StringEquals': { 'dynamodb:Attributes': ['PK', 'SK', 'status'] },
          StringEqualsIfExists: { 'dynamodb:Select': 'SPECIFIC_ATTRIBUTES' },
        },
      }),
    );
    publicCatalog.function.addToRolePolicy(
      new PolicyStatement({
        actions: ['dynamodb:GetItem', 'dynamodb:Query'],
        resources: [
          props.data.knowledgeTable.table.tableArn,
          `${props.data.knowledgeTable.table.tableArn}/index/*`,
        ],
      }),
    );
    publicCatalog.function.addToRolePolicy(
      new PolicyStatement({
        actions: ['dynamodb:Query'],
        resources: [`${props.data.auditTable.table.tableArn}/index/*`],
      }),
    );
    publicCatalog.function.addToRolePolicy(
      new PolicyStatement({
        actions: ['s3:GetObject', 's3:GetObjectVersion'],
        resources: [props.data.contentBucket.arnForObjects('s/*/c/*')],
      }),
    );
    if (props.data.contentBucket.encryptionKey) {
      props.data.contentBucket.encryptionKey.grantDecrypt(publicCatalog.function);
    }
    return publicCatalog.function;
  }
}

/**
 * Put on every object of the bucket, and nothing that changes an object
 * already written: `grantPut` also carries `s3:PutObjectTagging` and
 * `s3:PutObjectVersionTagging` on the whole bucket, and a tag is what the
 * lifecycle rule of the bucket expires every version by, so a function holding
 * them could have any revision destroyed (INV-08). S3 asks `s3:PutObjectTagging`
 * of a write that carries tags too, so a tagged write is allowed only under
 * `tagged`, and an untagged one everywhere.
 */
function grantUntaggedPut(
  bucket: DataStack['contentBucket'],
  fn: IFunction,
  tagged: readonly string[],
): void {
  fn.addToRolePolicy(
    new PolicyStatement({
      actions: ['s3:PutObject', 's3:AbortMultipartUpload'],
      resources: [bucket.arnForObjects('*')],
    }),
  );
  if (tagged.length === 0) return;
  fn.addToRolePolicy(
    new PolicyStatement({
      actions: ['s3:PutObjectTagging'],
      resources: tagged.map((pattern) => bucket.arnForObjects(pattern)),
    }),
  );
}
