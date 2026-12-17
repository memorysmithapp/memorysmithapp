/**
 * The cost budget of the account an environment runs in (#279, #682).
 *
 * Each environment runs in an account of its own (#679), so the budget of an
 * account is the budget of the environment, declared by its own *Network*
 * stack and created by its own delivery. It counts the whole account, what
 * carries no tag included, the hosted zone, the keys and the tax, because that
 * is what the account is billed. An environment declares one wherever it has an
 * address for the alerts: production always, staging when its delivery carries
 * `ALARM_EMAIL`. The limit is `BUDGET_LIMITS`, or the `BUDGET` of an
 * installation. The budget of the organization over every account lives in its
 * management account, kept by hand, outside this repository (#675).
 */

import { CfnBudget } from 'aws-cdk-lib/aws-budgets';
import { Construct } from 'constructs';
import type { EnvironmentConfig } from '../config/environments.js';

/** One alert of a budget: the kind of spend and the percentage of the limit. */
export interface BudgetAlert {
  readonly kind: 'ACTUAL' | 'FORECASTED';
  readonly percent: number;
}

/**
 * Close to the limit, at it, and when the month is forecast past it. The limits
 * sit just above what the account costs, so an earlier alert would arrive every
 * month and say nothing.
 */
export const BUDGET_ALERTS: readonly BudgetAlert[] = [
  { kind: 'ACTUAL', percent: 95 },
  { kind: 'ACTUAL', percent: 100 },
  { kind: 'FORECASTED', percent: 100 },
];

/**
 * The name of the budget, unique in its account, with the environment in it,
 * because an installation may run both environments in one account. The names
 * of the budgets before #682, `memorysmith-account-monthly` and
 * `memorysmith-staging-monthly` declared by production, are not reused: a
 * delivery of production deletes both and creates this one.
 */
export function budgetName(environment: EnvironmentConfig): string {
  return environment.installation
    ? `memorysmith-${environment.installation}-${environment.name}-monthly`
    : `memorysmith-${environment.name}-monthly`;
}

export class CostBudget extends Construct {
  constructor(scope: Construct, id: string, props: { readonly environment: EnvironmentConfig }) {
    super(scope, id);
    const budget = props.environment.budget;
    if (!budget) {
      throw new Error(
        `The ${props.environment.name} environment declares no budget: it has no address for its alerts, or a limit of 0.`,
      );
    }
    new CfnBudget(this, 'Budget', {
      budget: {
        budgetName: budgetName(props.environment),
        budgetType: 'COST',
        timeUnit: 'MONTHLY',
        budgetLimit: { amount: budget.limit, unit: 'USD' },
      },
      notificationsWithSubscribers: BUDGET_ALERTS.map((alert) => ({
        notification: {
          notificationType: alert.kind,
          comparisonOperator: 'GREATER_THAN',
          threshold: alert.percent,
          thresholdType: 'PERCENTAGE',
        },
        subscribers: [{ subscriptionType: 'EMAIL', address: budget.address }],
      })),
    });
  }
}
