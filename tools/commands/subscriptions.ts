/**
 * The requests for a subscription waiting for the platform administrator, and
 * approving one (#705).
 *
 *   pnpm tools subscriptions --environment production
 *   pnpm tools subscriptions --environment production --approve ana@example.com [--status trial]
 *
 * A request only tells the platform administrator that somebody is
 * interested; approving it is this command. `--approve` names the request by
 * its identifier or by the e-mail of who asked, and `--status` is `active`
 * unless said. Once approved, the person's next sign-in lands in their own
 * subscription: their link to the free subscription goes, and its seat is
 * free for somebody else.
 *
 * It signs in as the platform administrator and goes through the routes of the
 * platform, so the approval is the domain's and its trail's.
 */

import { parseArgs } from 'node:util';
import { queueLines, requestNamed, type QueuedSubscription } from './lib/free.js';
import { adminSession, fail, platformEnvironment, Prompts, say } from './lib/platform.js';

const APPROVED = ['active', 'trial'];

const { values } = parseArgs({
  options: {
    environment: { type: 'string', default: 'staging' },
    approve: { type: 'string' },
    status: { type: 'string', default: 'active' },
  },
});
if (!APPROVED.includes(values.status)) {
  fail(`--status is one of ${APPROVED.join(', ')}, not "${values.status}".`);
}

const environment = await platformEnvironment(values.environment);
say(`\nEnvironment ${environment.name}: ${environment.apiOrigin}`);
const prompts = new Prompts();
const token = await adminSession(environment, prompts);
prompts.close();

const queue = await environment.api.call<QueuedSubscription[]>(
  'GET',
  '/access/platform/subscriptions?status=pending_approval',
  token,
);
say(queueLines(queue).join('\n'));

if (values.approve !== undefined) {
  const found = requestNamed(queue, values.approve);
  if (!found.ok) fail(found.error);
  await environment.api.call(
    'POST',
    `/access/platform/subscriptions/${found.value.subscriptionId}/approve`,
    token,
    { status: values.status },
  );
  say(
    `\nApproved ${found.value.subscriptionId} of ${found.value.ownerEmail}: ${values.status}.\n` +
      'Their next sign-in lands in their own subscription, and their seat of the free subscription is free again.',
  );
}
