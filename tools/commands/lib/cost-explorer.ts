/**
 * How `pnpm tools report costs` reads Cost Explorer (#580, #704). The query is
 * handed in, so `report.ts` sends it and a test answers it with fixtures; this
 * file takes from the SDK only its types.
 *
 * From the management account of an organization the costs are read by member
 * account first, `LINKED_ACCOUNT`, and then each account by environment tag,
 * project and service, as the account of the credentials is read anywhere else.
 */

import type {
  GetCostAndUsageCommandInput,
  GetCostAndUsageCommandOutput,
} from '@aws-sdk/client-cost-explorer';
import {
  costsByMonth,
  periodOf,
  tagValue,
  type AccountCost,
  type CostAmount,
  type MonthPeople,
} from './reports.js';

/** One request to Cost Explorer: `GetCostAndUsage`, sent by whoever holds the client. */
export type CostQuery = (
  input: GetCostAndUsageCommandInput,
) => Promise<GetCostAndUsageCommandOutput>;

/** What the organization says of itself, or undefined when the account is in none. */
export type DescribeOrganization = () => Promise<
  { readonly MasterAccountId?: string | undefined } | undefined
>;

/**
 * Whether the costs are read by member account: only when the credentials are
 * of the management account of an organization. An account in no organization,
 * or a member account, is read alone; when Organizations refuses to answer, the
 * notice says the costs are not grouped.
 */
export async function readsByMemberAccount(
  caller: string,
  describe: DescribeOrganization,
): Promise<{ readonly byMemberAccount: boolean; readonly notice?: string }> {
  try {
    const organization = await describe();
    return { byMemberAccount: caller !== '' && organization?.MasterAccountId === caller };
  } catch (error) {
    const name = (error as { name?: string }).name ?? '';
    if (name === 'AWSOrganizationsNotInUseException') return { byMemberAccount: false };
    if (name === 'AccessDeniedException') {
      return {
        byMemberAccount: false,
        notice:
          'Organizations did not answer whether this is the management account of an organization ' +
          '(organizations:DescribeOrganization was denied), so the costs are not grouped by member account.',
      };
    }
    throw error;
  }
}

/**
 * The name of an account: the environment declared for it, else its name in
 * the organization as Cost Explorer gives it, else its id.
 */
export function accountName(
  account: string,
  declared: ReadonlyMap<string, string>,
  description?: string,
): string {
  return declared.get(account) ?? (description?.trim() || account);
}

export interface CostReading {
  readonly requests: number;
  /** One entry, the account of the credentials, unless read by member account. */
  readonly accounts: readonly AccountCost[];
  readonly byMemberAccount: boolean;
}

/**
 * Reads the months, ending with the last, of the account of the credentials or
 * of each member account. The people, when given, divide the account named by
 * `peopleAccount`, the account of the environment they are of.
 */
export async function readCosts(input: {
  readonly query: CostQuery;
  readonly months: readonly string[];
  readonly caller: string;
  readonly byMemberAccount: boolean;
  readonly declared: ReadonlyMap<string, string>;
  readonly people?: ReadonlyMap<string, MonthPeople>;
  readonly peopleAccount?: string;
}): Promise<CostReading> {
  const period = periodOf(input.months[0]!, input.months[input.months.length - 1]!);
  let requests = 0;
  async function pages(
    base: GetCostAndUsageCommandInput,
    visit: (answer: GetCostAndUsageCommandOutput) => void,
  ): Promise<void> {
    let token: string | undefined;
    do {
      requests += 1;
      const answer = await input.query({ ...base, ...(token ? { NextPageToken: token } : {}) });
      visit(answer);
      token = answer.NextPageToken;
    } while (token);
  }

  async function accountCost(account: string, name: string, linked: boolean): Promise<AccountCost> {
    const estimated = new Set<string>();
    const amountsBy = async (second: 'SERVICE' | 'app:project'): Promise<CostAmount[]> => {
      const amounts: CostAmount[] = [];
      await pages(
        {
          TimePeriod: period,
          Granularity: 'MONTHLY',
          Metrics: ['UnblendedCost'],
          GroupBy: [
            { Type: 'TAG', Key: 'app:environment' },
            second === 'SERVICE'
              ? { Type: 'DIMENSION', Key: 'SERVICE' }
              : { Type: 'TAG', Key: 'app:project' },
          ],
          ...(linked
            ? { Filter: { Dimensions: { Key: 'LINKED_ACCOUNT', Values: [account] } } }
            : {}),
        },
        (answer) => {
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
        },
      );
      return amounts;
    };
    const services = await amountsBy('SERVICE');
    const projects = await amountsBy('app:project');
    const people = account === input.peopleAccount ? input.people : undefined;
    return {
      account,
      name,
      months: costsByMonth({
        months: input.months,
        estimated,
        services,
        projects,
        ...(people ? { people } : {}),
      }),
    };
  }

  if (!input.byMemberAccount) {
    const only = await accountCost(input.caller, accountName(input.caller, input.declared), false);
    return { requests, byMemberAccount: false, accounts: [only] };
  }

  // The member accounts that cost something in the months, with their names in
  // the organization, which Cost Explorer gives beside the grouping.
  const totals = new Map<string, number>();
  const descriptions = new Map<string, string>();
  await pages(
    {
      TimePeriod: period,
      Granularity: 'MONTHLY',
      Metrics: ['UnblendedCost'],
      GroupBy: [{ Type: 'DIMENSION', Key: 'LINKED_ACCOUNT' }],
    },
    (answer) => {
      for (const attribute of answer.DimensionValueAttributes ?? []) {
        const description = attribute.Attributes?.['description'];
        if (attribute.Value && description) descriptions.set(attribute.Value, description);
      }
      for (const result of answer.ResultsByTime ?? []) {
        for (const group of result.Groups ?? []) {
          const [account = ''] = group.Keys ?? [];
          const amount = Number(group.Metrics?.['UnblendedCost']?.Amount ?? 0);
          totals.set(account, (totals.get(account) ?? 0) + amount);
        }
      }
    },
  );
  const accounts: AccountCost[] = [];
  const ordered = [...totals].sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
  for (const [account, total] of ordered) {
    const name = accountName(account, input.declared, descriptions.get(account));
    accounts.push(
      Math.abs(total) < 0.005
        ? {
            account,
            name,
            months: costsByMonth({
              months: input.months,
              estimated: new Set(),
              services: [],
              projects: [],
            }),
          }
        : await accountCost(account, name, true),
    );
  }
  return { requests, byMemberAccount: true, accounts };
}
