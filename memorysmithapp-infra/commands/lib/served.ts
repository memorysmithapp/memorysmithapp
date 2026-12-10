/**
 * The version an environment serves, read off its stacks (#668), and the steps
 * a delivery of this checkout would cross from it.
 */

import { CloudFormationClient, DescribeStacksCommand } from '@aws-sdk/client-cloudformation';
import { readText } from './repository.js';
import { DELIVERY_ORDER } from './teardown.js';
import { parseUpgrades, servedByStacks, type Upgrades } from './upgrades.js';

/** The steps `upgrades.json` declares. */
export function readUpgrades(): Upgrades {
  return parseUpgrades(readText('memorysmithapp-infra/upgrades.json'));
}

/**
 * The oldest `app:version` among the stacks of the environment, or null when
 * none of them exists, which is a first delivery. A stack that does not exist
 * is skipped; any other failure, a role that may not read the stack included,
 * is thrown, since guessing would let a delivery skip a step.
 */
export async function servedVersionOf(input: {
  readonly region: string;
  readonly stackId: (name: string) => string;
}): Promise<string | null> {
  const client = new CloudFormationClient({ region: input.region });
  const stacks: Array<{ name: string; version: string | undefined }> = [];
  for (const name of DELIVERY_ORDER) {
    const stack = input.stackId(name);
    try {
      const found = await client.send(new DescribeStacksCommand({ StackName: stack }));
      const described = found.Stacks?.[0];
      if (!described || described.StackStatus === 'REVIEW_IN_PROGRESS') continue;
      stacks.push({
        name: stack,
        version: described.Tags?.find((tag) => tag.Key === 'app:version')?.Value,
      });
    } catch (error) {
      if (error instanceof Error && /does not exist/.test(error.message)) continue;
      throw error;
    }
  }
  return servedByStacks(stacks);
}
