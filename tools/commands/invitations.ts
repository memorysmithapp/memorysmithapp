/**
 * Who invited whom to an open installation by sharing a notebook (#741), and,
 * with a flag, how many different e-mails a person may share with in a day.
 *
 *   pnpm tools invitations --environment production
 *   pnpm tools invitations --environment production --daily-emails 50
 *
 * The daily number bounds the messages one account makes the platform send
 * and the e-mails it may ask about (RN-SUB-040); a change takes effect on the
 * next share, with no delivery. The invitations the platform administrator
 * sends are of `onboard`, and `accounts` lists them.
 *
 * It signs in as the platform administrator and goes through the routes of the
 * platform. An enterprise installation has no invitation and answers so.
 */

import { parseArgs } from 'node:util';
import {
  invitationLines,
  parseDailyEmails,
  type MemberInvitationsView,
} from './lib/invitations.js';
import { adminSession, fail, platformEnvironment, Prompts, say } from './lib/platform.js';

const ROUTE = '/access/platform/member-invitations';

const { values } = parseArgs({
  options: {
    environment: { type: 'string', default: 'staging' },
    'daily-emails': { type: 'string' },
  },
});

let dailyEmails: number | null = null;
if (values['daily-emails'] !== undefined) {
  const parsed = parseDailyEmails(values['daily-emails']);
  if (!parsed.ok) fail(parsed.error);
  dailyEmails = parsed.value;
}

const environment = await platformEnvironment(values.environment);
say(`\nEnvironment ${environment.name}: ${environment.apiOrigin}`);
const prompts = new Prompts();
const token = await adminSession(environment, prompts);
prompts.close();

if (dailyEmails !== null) {
  await environment.api.call('PUT', ROUTE, token, { dailyEmails });
  say('The daily number of e-mails was changed.');
}
const view = await environment.api.call<MemberInvitationsView>('GET', ROUTE, token);
say(invitationLines(view).join('\n'));
