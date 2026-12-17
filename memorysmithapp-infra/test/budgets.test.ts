/**
 * The cost budget of the account each environment runs in (#279, #682).
 *
 * Two budgets made by hand overlapped, and the smaller one sat below what the
 * account costs standing still, so it alarmed every month. Then production
 * declared the budgets of an account it shared with staging and the chat, and
 * kept them after both left. These cases read the budget a synthesis declares:
 * where, at which limit, alerting whom.
 */

import { Stack } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { environmentOf } from '../config/environments.js';
import { budgetName, CostBudget } from '../constructs/budgets.js';
import { BUDGET_LIMITS, budgetOf } from '../installation/index.js';
import { appFor, stacksOf } from './stacks.js';

const ADDRESS = 'operator@example.com';

type BudgetResource = {
  Properties: {
    Budget: {
      BudgetName: string;
      BudgetLimit: { Amount: number; Unit: string };
      CostFilters?: Record<string, string[]>;
      FilterExpression?: unknown;
    };
    NotificationsWithSubscribers: Array<{
      Notification: { NotificationType: string; Threshold: number };
      Subscribers: Array<{ SubscriptionType: string; Address: string }>;
    }>;
  };
};

function budgetsOf(template: Template): BudgetResource[] {
  return Object.values(
    template.findResources('AWS::Budgets::Budget') as Record<string, BudgetResource>,
  );
}

const alerts = (budget: BudgetResource): string[] =>
  budget.Properties.NotificationsWithSubscribers.map(
    ({ Notification }) => `${Notification.NotificationType} ${Notification.Threshold}`,
  );

describe.each([
  ['production', 3],
  ['staging', 10],
] as const)('the budget of the %s account', (name, limit) => {
  const { network, all } = stacksOf(appFor(name, { alarmEmail: ADDRESS }));
  const budgets = budgetsOf(Template.fromStack(network));

  it('is one, in the network stack and in no other', () => {
    expect(budgets).toHaveLength(1);
    for (const stack of all.filter((stack) => stack !== network)) {
      Template.fromStack(stack).resourceCountIs('AWS::Budgets::Budget', 0);
    }
  });

  it(`holds the whole account at US$ ${limit}, filtering on no tag`, () => {
    const [budget] = budgets;
    expect(budget?.Properties.Budget.BudgetName).toBe(`memorysmith-${name}-monthly`);
    expect(budget?.Properties.Budget.BudgetLimit).toEqual({ Amount: limit, Unit: 'USD' });
    expect(budget?.Properties.Budget.CostFilters).toBeUndefined();
    expect(budget?.Properties.Budget.FilterExpression).toBeUndefined();
  });

  it('alerts at 95% and 100% of the spend and at 100% of the forecast, the address of the delivery and nobody else', () => {
    const [budget] = budgets;
    expect(budget && alerts(budget)).toEqual(['ACTUAL 95', 'ACTUAL 100', 'FORECASTED 100']);
    for (const { Subscribers } of budget?.Properties.NotificationsWithSubscribers ?? []) {
      expect(Subscribers).toEqual([{ SubscriptionType: 'EMAIL', Address: ADDRESS }]);
    }
  });
});

describe('an account without an address', () => {
  it('holds no budget in staging, whose delivery may carry none', () => {
    for (const stack of stacksOf(appFor('staging')).all) {
      Template.fromStack(stack).resourceCountIs('AWS::Budgets::Budget', 0);
    }
  });

  it('is refused in production, which always holds its budget', () => {
    expect(() => environmentOf(appFor('production').node)).toThrow(/no address to notify/);
  });

  it('cannot be given a budget', () => {
    const app = appFor('staging');
    expect(
      () =>
        new CostBudget(new Stack(app, 'Loose'), 'Budget', { environment: environmentOf(app.node) }),
    ).toThrow(/declares no budget/);
  });
});

describe('the limit of a budget', () => {
  it('is the default of the environment when nothing is given', () => {
    expect(budgetOf('production', ADDRESS)).toEqual({
      limit: BUDGET_LIMITS.production,
      address: ADDRESS,
    });
    expect(budgetOf('staging', ADDRESS, '')).toEqual({
      limit: BUDGET_LIMITS.staging,
      address: ADDRESS,
    });
  });

  it('is what an installation gives, and 0 declares none', () => {
    expect(budgetOf('production', ADDRESS, '25')).toEqual({ limit: 25, address: ADDRESS });
    expect(budgetOf('staging', ADDRESS, '7.50')).toEqual({ limit: 7.5, address: ADDRESS });
    expect(budgetOf('staging', ADDRESS, '0')).toBeUndefined();
  });

  it('refuses anything that is not an amount, or an address that is not one', () => {
    for (const given of ['-5', 'ten', '1e3', '3,50']) {
      expect(() => budgetOf('production', ADDRESS, given)).toThrow(/BUDGET/);
    }
    expect(() => budgetOf('staging', 'not an address')).toThrow(/not an address/);
  });

  it('is never declared without an address', () => {
    expect(budgetOf('production', '', '25')).toBeUndefined();
  });
});

describe('the names of the budgets', () => {
  it('carry the environment, so an installation running both in one account holds two', () => {
    const app = appFor('staging');
    const environment = environmentOf(app.node);
    expect(budgetName({ ...environment, installation: 'acme', name: 'staging' })).toBe(
      'memorysmith-acme-staging-monthly',
    );
    expect(budgetName({ ...environment, installation: 'acme', name: 'production' })).toBe(
      'memorysmith-acme-production-monthly',
    );
  });

  it('never take the names of the budgets before #682, nor those made by hand before #279', () => {
    for (const name of ['production', 'staging'] as const) {
      const environment = environmentOf(appFor(name, { alarmEmail: ADDRESS }).node);
      expect([
        'memorysmith-monthly',
        'memorysmith-monthly-cost',
        'memorysmith-account-monthly',
      ]).not.toContain(budgetName(environment));
    }
  });
});
