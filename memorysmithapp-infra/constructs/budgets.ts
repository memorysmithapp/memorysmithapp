/**
 * The cost budgets of the account (#279).
 *
 * A budget belongs to the account, not to an environment, and production owns
 * the account, so only production declares them, beside the topic of its
 * alarms, and a delivery of production creates them. Two of them:
 *
 * - the whole account, above the floor it costs standing still, so an alert
 *   says something happened rather than that a month went by; it counts every
 *   product the account runs, `memorysmith-chat` and what carries no tag
 *   included, and is their ceiling (#664);
 * - MemorySmith's staging alone, read through the tags `app:project` and
 *   `app:environment` (#280, #664), so a runaway staging is told apart from the
 *   use of production and from the staging of another product.
 *
 * Both notify the address the alarms notify, which arrives as context from the
 * variable `ALARM_EMAIL` of the delivery and is never in the repository.
 */

import { CfnBudget } from 'aws-cdk-lib/aws-budgets';
import { Construct } from 'constructs';
import type { EnvironmentConfig } from '../config/environments.js';

/** One alert of a budget: the kind of spend and the percentage of the limit. */
export interface BudgetAlert {
  readonly kind: 'ACTUAL' | 'FORECASTED';
  readonly percent: number;
}

/** A budget as this account declares it. */
export interface BudgetSpec {
  readonly name: string;
  /** US dollars a month. */
  readonly limit: number;
  /**
   * Only the cost of the resources carrying every one of these tags, by key;
   * none, the whole account.
   */
  readonly tags?: Readonly<Record<string, string>>;
  readonly alerts: readonly BudgetAlert[];
}

/**
 * The fixed base of the account after 0.11.0 is about US$ 6–7 a month, and
 * October 2026 was forecast just above the 12 it was held at before the
 * dashboards and the daily count of active people were added (#270), so the
 * whole account was held at 20 and staging, which costs cents on a normal day,
 * at 3. Since December 2026 the account also runs `memorysmith-chat`, which
 * holds its own budgets at 20 and, for its staging, 5, so the account is held
 * at 40, MemorySmith's 20 and the chat's (#664). The names differ from the two
 * budgets made by hand before these, which are deleted once these exist,
 * because a budget name is unique in an account.
 */
export const BUDGETS: readonly BudgetSpec[] = [
  {
    name: 'memorysmith-account-monthly',
    limit: 40,
    alerts: [
      { kind: 'ACTUAL', percent: 80 },
      { kind: 'ACTUAL', percent: 100 },
      { kind: 'FORECASTED', percent: 100 },
    ],
  },
  {
    name: 'memorysmith-staging-monthly',
    limit: 3,
    tags: { 'app:project': 'memorysmith', 'app:environment': 'staging' },
    alerts: [
      { kind: 'ACTUAL', percent: 100 },
      { kind: 'FORECASTED', percent: 100 },
    ],
  },
];

/**
 * The cost of what carries every one of `tags`. A filter expression, and not
 * the cost filters, because the cost filters join two values of the same key,
 * `TagKeyValue`, with an OR.
 */
function everyTag(tags: Readonly<Record<string, string>>): CfnBudget.ExpressionProperty {
  const each = Object.entries(tags).map(([key, value]): CfnBudget.ExpressionProperty => ({
    tags: { key, values: [value], matchOptions: ['EQUALS'] },
  }));
  return each.length === 1 ? each[0]! : { and: each };
}

export class CostBudgets extends Construct {
  constructor(scope: Construct, id: string, props: { readonly environment: EnvironmentConfig }) {
    super(scope, id);
    const address = props.environment.alarmEmail;
    if (props.environment.name !== 'production' || !address) {
      throw new Error(
        `The budgets belong to the account, which production owns, and need its address: ${props.environment.name} declares none.`,
      );
    }
    for (const spec of BUDGETS) {
      new CfnBudget(this, spec.name, {
        budget: {
          budgetName: props.environment.installation
            ? spec.name.replace('memorysmith-', `memorysmith-${props.environment.installation}-`)
            : spec.name,
          budgetType: 'COST',
          timeUnit: 'MONTHLY',
          budgetLimit: { amount: spec.limit, unit: 'USD' },
          ...(spec.tags ? { filterExpression: everyTag(spec.tags) } : {}),
        },
        notificationsWithSubscribers: spec.alerts.map((alert) => ({
          notification: {
            notificationType: alert.kind,
            comparisonOperator: 'GREATER_THAN',
            threshold: alert.percent,
            thresholdType: 'PERCENTAGE',
          },
          subscribers: [{ subscriptionType: 'EMAIL', address }],
        })),
      });
    }
  }
}
