import type { TFunction } from 'i18next';
import type { SubscriptionType } from './session';

/**
 * The words of a type of subscription, as the plan chip says it. A switch over
 * every type, so a type the contracts add is a compile error here until it
 * has its words in both languages (#707), never its code shown to a person.
 */
export function planLabel(type: SubscriptionType, t: TFunction): string {
  switch (type) {
    case 'individual':
      return t('dashboard.plan.individual');
    case 'free':
      return t('dashboard.plan.free');
    case 'enterprise':
      return t('dashboard.plan.enterprise');
  }
}
