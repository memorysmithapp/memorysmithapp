/**
 * Where a delivery puts AWS WAF in front (#709, ADR-040), the API and the
 * connector are served through CloudFront, and the addresses API Gateway gave
 * them answer nobody who did not come through it. An environment without the
 * WAF serves the API straight from API Gateway, and these cases are skipped.
 */

import { CloudFormationClient, DescribeStacksCommand } from '@aws-sdk/client-cloudformation';
import { stackIdOf } from '../../commands/lib/environments.js';
import { expect, test } from './fixtures.js';

/** The id of the HTTP API a stack answers in its `ApiId` output. */
async function apiIdOf(environment: string, region: string, stack: string): Promise<string> {
  const name = stackIdOf(environment, stack);
  const outputs =
    (
      await new CloudFormationClient({ region }).send(
        new DescribeStacksCommand({ StackName: name }),
      )
    ).Stacks?.[0]?.Outputs ?? [];
  const id = outputs.find((output) => output.OutputKey === 'ApiId')?.OutputValue;
  if (!id) throw new Error(`${name} has no ApiId output.`);
  return id;
}

test.describe('the WAF in front of the API and the connector', () => {
  test('answers the API through CloudFront, and refuses its address at API Gateway', async ({
    state,
  }) => {
    const served = await fetch(`${state.surfaces.api}/health`, { cache: 'no-store' });
    test.skip(!served.headers.get('x-amz-cf-id'), 'this environment has no WAF in front');
    expect(served.status).toBe(200);

    for (const stack of ['Api', 'Agent']) {
      const id = await apiIdOf(state.environment, state.region, stack);
      const direct = await fetch(`https://${id}.execute-api.${state.region}.amazonaws.com/health`, {
        cache: 'no-store',
        headers: { 'x-memorysmith-edge': 'a guess' },
      });
      expect(direct.status, stack).toBe(403);
      expect(await direct.text(), stack).toBe('Forbidden');
    }
  });

  test('answers the connector through CloudFront', async ({ state }) => {
    const served = await fetch(`${state.surfaces.mcp}/.well-known/oauth-protected-resource`, {
      cache: 'no-store',
    });
    test.skip(!served.headers.get('x-amz-cf-id'), 'this environment has no WAF in front');
    expect(served.status).toBe(200);
    // What an assistant is told to sign in for names the host it reached.
    const metadata = (await served.json()) as { resource?: string };
    expect(metadata.resource).toContain(new URL(state.surfaces.mcp).host);
  });
});
