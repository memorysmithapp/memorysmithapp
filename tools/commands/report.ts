/**
 * Reads what the account costs and who uses an environment, and writes nothing
 * anywhere (#580).
 *
 *   pnpm tools report costs [--month 2026-11] [--months 3] [--environment production] [--json]
 *   pnpm tools report subscriptions --environment production [--json]
 *
 * With credentials of the account (the default chain, AWS_PROFILE). `costs`
 * reads Cost Explorer, grouped by the tags `app:environment` and `app:project`,
 * and divides what serves production by the people of the environment named.
 * `subscriptions` reads the pool, the subscriptions, the connectors and the shares of
 * Access, the keys of the notebooks of Knowledge, and who wrote when in the
 * audit trail: never a name of a notebook, a payload or a note. The reading
 * itself is in `lib/reports.ts`.
 */

import { CloudFormationClient, DescribeStacksCommand } from '@aws-sdk/client-cloudformation';
import {
  CognitoIdentityProviderClient,
  ListUsersCommand,
  type UserType,
} from '@aws-sdk/client-cognito-identity-provider';
import { CostExplorerClient, GetCostAndUsageCommand } from '@aws-sdk/client-cost-explorer';
import {
  DynamoDBClient,
  ScanCommand,
  type AttributeValue,
  type ScanCommandInput,
} from '@aws-sdk/client-dynamodb';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { unmarshall } from '@aws-sdk/util-dynamodb';
import { parseArgs } from 'node:util';
import { declaredEnvironment, stackIdOf } from './lib/environments.js';
import { accountRefusal } from './lib/maintenance.js';
import {
  costLines,
  costsByMonth,
  isMonth,
  lastClosedMonth,
  monthsEndingWith,
  peopleLines,
  peopleOfMonth,
  peopleRows,
  peopleTotals,
  periodOf,
  tagValue,
  type AccountRecord,
  type AuthoredEvent,
  type ConnectorRecord,
  type CostAmount,
  type MonthPeople,
  type SubscriptionRecord,
} from './lib/reports.js';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    environment: { type: 'string', default: 'production' },
    month: { type: 'string' },
    months: { type: 'string', default: '1' },
    json: { type: 'boolean', default: false },
  },
});

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const [report = ''] = positionals;
if (report !== 'costs' && report !== 'subscriptions') {
  fail(`There is no report called "${report}". Choose costs or subscriptions.`);
}

const environment = values.environment;
const declared = declaredEnvironment(environment);
if (!declared) fail(`There is no environment called "${environment}".`);
const region = declared.region ?? 'us-east-1';
const caller = await new STSClient({ region }).send(new GetCallerIdentityCommand({}));
const account = caller.Account ?? '';

if (report === 'subscriptions') {
  const refusal = accountRefusal({
    environment,
    callerAccount: account,
    environmentAccount: declared.account,
  });
  if (refusal) fail(refusal);
  const people = await readPeople();
  const rows = peopleRows(people);
  const totals = peopleTotals(rows, people, new Date());
  process.stdout.write(
    values.json
      ? `${JSON.stringify({ environment, rows, totals }, null, 2)}\n`
      : `${peopleLines({ environment, rows, totals }).join('\n')}\n`,
  );
  process.exit(0);
}

const last = values.month ?? lastClosedMonth(new Date());
if (!isMonth(last)) fail(`--month takes YYYY-MM, not "${last}".`);
const count = Number(values.months);
if (!Number.isInteger(count) || count < 1 || count > 12) fail('--months takes 1 to 12.');
const months = monthsEndingWith(last, count);

const costExplorer = new CostExplorerClient({ region: 'us-east-1' });
let requests = 0;
const estimated = new Set<string>();
async function amountsBy(second: 'SERVICE' | 'app:project'): Promise<CostAmount[]> {
  const amounts: CostAmount[] = [];
  let token: string | undefined;
  do {
    requests += 1;
    const answer = await costExplorer.send(
      new GetCostAndUsageCommand({
        TimePeriod: periodOf(months[0]!, last),
        Granularity: 'MONTHLY',
        Metrics: ['UnblendedCost'],
        GroupBy: [
          { Type: 'TAG', Key: 'app:environment' },
          second === 'SERVICE'
            ? { Type: 'DIMENSION', Key: 'SERVICE' }
            : { Type: 'TAG', Key: 'app:project' },
        ],
        ...(token ? { NextPageToken: token } : {}),
      }),
    );
    for (const result of answer.ResultsByTime ?? []) {
      const month = (result.TimePeriod?.Start ?? '').slice(0, 7);
      if (result.Estimated) estimated.add(month);
      for (const group of result.Groups ?? []) {
        const [tag = '', key = ''] = group.Keys ?? [];
        amounts.push({
          month,
          environment: tagValue(tag),
          key: second === 'SERVICE' ? key : tagValue(key),
          amount: Number(group.Metrics?.['UnblendedCost']?.Amount ?? 0),
        });
      }
    }
    token = answer.NextPageToken;
  } while (token);
  return amounts;
}
const services = await amountsBy('SERVICE');
const projects = await amountsBy('app:project');

// The people to divide by are those of the environment, read only when the
// credentials are of its account; otherwise the costs go without them.
let people: Map<string, MonthPeople> | undefined;
const refusal = accountRefusal({
  environment,
  callerAccount: account,
  environmentAccount: declared.account,
});
if (refusal) {
  console.error(
    `${refusal.replace(' Nothing ran.', '')} The costs go without the cost per person.`,
  );
} else {
  const read = await readPeople();
  people = new Map(months.map((month) => [month, peopleOfMonth(month, read)]));
}

const costs = costsByMonth({
  months,
  estimated,
  services,
  projects,
  ...(people ? { people } : {}),
});
process.stdout.write(
  values.json
    ? `${JSON.stringify({ account, requests, months: costs, peopleOf: environment }, null, 2)}\n`
    : `${costLines({ account, requests, months: costs, peopleOf: environment }).join('\n')}\n`,
);

/**
 * The records the people report reads: the pool, Access, the keys of the
 * notebooks and who wrote when in the trail, each projected to what it needs.
 */
async function readPeople(): Promise<{
  accounts: AccountRecord[];
  subscriptions: SubscriptionRecord[];
  notebooks: string[];
  shares: string[];
  connectors: ConnectorRecord[];
  events: AuthoredEvent[];
}> {
  const stack = stackIdOf(environment, 'Identity');
  const outputs =
    (
      await new CloudFormationClient({ region }).send(
        new DescribeStacksCommand({ StackName: stack }),
      )
    ).Stacks?.[0]?.Outputs ?? [];
  const userPoolId =
    outputs.find((output) => output.OutputKey === 'UserPoolId')?.OutputValue ??
    fail(`${stack} has no UserPoolId output.`);

  const cognito = new CognitoIdentityProviderClient({ region });
  const users: UserType[] = [];
  let pagination: string | undefined;
  do {
    const page = await cognito.send(
      new ListUsersCommand({
        UserPoolId: userPoolId,
        ...(pagination ? { PaginationToken: pagination } : {}),
      }),
    );
    users.push(...(page.Users ?? []));
    pagination = page.PaginationToken;
  } while (pagination);
  const accounts = users.map((user): AccountRecord => {
    const attribute = (name: string): string | undefined =>
      user.Attributes?.find((item) => item.Name === name)?.Value;
    const name = attribute('name');
    return {
      userId: attribute('sub') ?? user.Username ?? '',
      email: attribute('email') ?? user.Username ?? '',
      ...(name ? { name } : {}),
      created: user.UserCreateDate?.toISOString() ?? '',
      modified: user.UserLastModifiedDate?.toISOString() ?? '',
      status: user.UserStatus ?? '',
      enabled: user.Enabled ?? true,
    };
  });

  const access = await scan({
    TableName: `mv-access-${environment}`,
    FilterExpression: 'entity IN (:subscription, :connector, :shared)',
    ExpressionAttributeValues: {
      ':subscription': { S: 'SUBSCRIPTION' },
      ':connector': { S: 'CONNECTOR_BINDING' },
      ':shared': { S: 'SHARED' },
    },
    ProjectionExpression:
      'PK, SK, entity, subscriptionId, ownerId, #status, quota, clientName, expiresAt, #state, granteeUserId',
    ExpressionAttributeNames: { '#status': 'status', '#state': 'state' },
  });
  const subscriptions = access
    .filter((item) => item['entity'] === 'SUBSCRIPTION' && item['SK'] === 'META')
    .map((item) => ({
      subscriptionId: String(item['subscriptionId']),
      ownerId: String(item['ownerId']),
      status: String(item['status']),
      quota: String(item['quota']),
    }));
  const connectors = access
    .filter((item) => item['entity'] === 'CONNECTOR_BINDING' && item['expiresAt'])
    .map((item) => ({
      subscriptionId: String(item['PK']).replace(/^S#/, ''),
      expiresAt: String(item['expiresAt']),
      clientName: String(item['clientName'] ?? 'connector'),
    }));
  const shares = access
    .filter((item) => item['entity'] === 'SHARED' && item['state'] === 'accepted')
    .map((item) => String(item['granteeUserId']));

  // The keys alone: a notebook's name is the customer's.
  const notebooks = (
    await scan({
      TableName: `mv-knowledge-${environment}`,
      FilterExpression: 'entity = :notebook',
      ExpressionAttributeValues: { ':notebook': { S: 'NOTEBOOK' } },
      ProjectionExpression: 'PK',
    })
  ).map((item) => String(item['PK']).split('#')[1] ?? '');

  // Who wrote when, and through what: the payload, which names notes, is never read.
  const events = (
    await scan({
      TableName: `mv-audit-${environment}`,
      ProjectionExpression: '#a.#u, #a.#g.#c, #at, #type',
      ExpressionAttributeNames: {
        '#a': 'authorship',
        '#u': 'userId',
        '#g': 'agent',
        '#c': 'clientName',
        '#at': 'occurredAt',
        '#type': 'type',
      },
    })
  ).flatMap((item): AuthoredEvent[] => {
    const authorship = item['authorship'] as
      { userId?: string; agent?: { clientName?: string } } | undefined;
    if (!authorship?.userId) return [];
    const agent = authorship.agent?.clientName;
    return [
      {
        userId: authorship.userId,
        at: String(item['occurredAt']),
        type: String(item['type']),
        ...(agent ? { agent } : {}),
      },
    ];
  });

  return { accounts, subscriptions, notebooks, shares, connectors, events };
}

async function scan(input: ScanCommandInput): Promise<Record<string, unknown>[]> {
  const dynamo = new DynamoDBClient({ region });
  const items: Record<string, unknown>[] = [];
  let start: Record<string, AttributeValue> | undefined;
  do {
    const page = await dynamo.send(
      new ScanCommand({ ...input, ...(start ? { ExclusiveStartKey: start } : {}) }),
    );
    items.push(...(page.Items ?? []).map((item) => unmarshall(item)));
    start = page.LastEvaluatedKey;
  } while (start);
  return items;
}
