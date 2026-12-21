/**
 * The community catalog of an installation, as its platform administrator acts
 * on it (RN-PRT-100).
 *
 *   pnpm tools catalog withdraw --environment production --model <publicId> --reason "<text>"
 *
 * `withdraw` takes a published model out of the community: its entry goes and
 * the edge forgets it, as when its owner withdraws it. The owner reads, on the
 * model and in the trail of its notebook, that the operator of the installation
 * withdrew it and why, and may publish it again, as a new publication. Nothing
 * created from it is touched. `--model` is the public identifier of the model,
 * the 26 characters at the end of its address in the community.
 *
 * It signs in as the platform administrator and goes through the routes of the
 * platform, so the withdrawal is the domain's and its trail's, and reaches no
 * note (INV-12). An installation with its community off has nothing to
 * withdraw, and refuses it.
 */

import { parseArgs } from 'node:util';
import { withdrawalOf, withdrawalPath, withdrawnLines } from './lib/catalog.js';
import { adminSession, fail, platformEnvironment, Prompts, say } from './lib/platform.js';
import { isNotFound } from './lib/product-api.js';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    environment: { type: 'string', default: 'staging' },
    model: { type: 'string' },
    reason: { type: 'string' },
  },
});

const withdrawal = withdrawalOf({
  subcommand: positionals[0],
  model: values.model,
  reason: values.reason,
});
if (!withdrawal.ok) fail(withdrawal.error);

const environment = await platformEnvironment(values.environment);
say(`\nEnvironment ${environment.name}: ${environment.apiOrigin}`);
const prompts = new Prompts();
const token = await adminSession(environment, prompts);
prompts.close();

try {
  await environment.api.call('POST', withdrawalPath(withdrawal.value.publicId), token, {
    reason: withdrawal.value.reason,
  });
} catch (error) {
  if (isNotFound(error)) {
    fail(
      `No model of the community is published as ${withdrawal.value.publicId} in ${environment.name}, or its community is off: nothing was done.`,
    );
  }
  throw error;
}
say(withdrawnLines(withdrawal.value).join('\n'));
