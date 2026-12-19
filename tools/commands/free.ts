/**
 * The free subscription of an open installation (#705): what it allows and
 * how full it is, and, with a flag, its limits.
 *
 *   pnpm tools free --environment production
 *   pnpm tools free --environment production --daily-limit 1000 --seats 100
 *   pnpm tools free --environment production --seats none
 *
 * Changing a limit creates the free subscription when the installation has
 * none yet. `none` clears a limit, meaning no limit. The change takes effect
 * with no delivery: the next request of a person of it obeys the daily limit,
 * and the next person to sign in meets the ceiling of seats.
 *
 * It signs in as the platform administrator and goes through the routes of the
 * platform, so the change is the domain's and its trail's, never a write into
 * a table. An enterprise installation has no free subscription and refuses it.
 */

import { parseArgs } from 'node:util';
import { freeLines, parseLimit, type FreeView } from './lib/free.js';
import { adminSession, fail, platformEnvironment, Prompts, say } from './lib/platform.js';

const { values } = parseArgs({
  options: {
    environment: { type: 'string', default: 'staging' },
    'daily-limit': { type: 'string' },
    seats: { type: 'string' },
  },
});

const change: { dailyLimit?: number | null; seatCeiling?: number | null } = {};
if (values['daily-limit'] !== undefined) {
  const parsed = parseLimit(values['daily-limit'], '--daily-limit');
  if (!parsed.ok) fail(parsed.error);
  change.dailyLimit = parsed.value;
}
if (values.seats !== undefined) {
  const parsed = parseLimit(values.seats, '--seats');
  if (!parsed.ok) fail(parsed.error);
  change.seatCeiling = parsed.value;
}

const environment = await platformEnvironment(values.environment);
say(`\nEnvironment ${environment.name}: ${environment.apiOrigin}`);
const prompts = new Prompts();
const token = await adminSession(environment, prompts);
prompts.close();

if (Object.keys(change).length > 0) {
  await environment.api.call('PUT', '/access/platform/free', token, change);
  say('The free subscription was changed.');
}
const view = await environment.api.call<FreeView>('GET', '/access/platform/free', token);
say(freeLines(view).join('\n'));
