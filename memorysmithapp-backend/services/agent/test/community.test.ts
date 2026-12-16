/**
 * The connector of an installation with its community off: none of the
 * catalog's tools is listed, named by whoami or answered, and no skill
 * sends the agent to one.
 */

import { describe, expect, it } from 'vitest';
import { catalogueOf, TOOL_CATALOG } from '../src/mcp/catalog.js';
import { COMMUNITY_TOOLS, withoutCommunityTools } from '../src/mcp/community.js';
import { handleMcpRequest } from '../src/mcp.js';
import { McpToolAdapter } from '../src/mcp/tools.js';
import { SKILLS, skillBodyOf } from '../src/mcp/skills.js';
import { PRODUCTION_DEFAULT } from '../src/mcp/environment.js';
import { communityOf } from '../src/config.js';
import type { AgentCaller } from '../src/mcp/gateway.js';
import type { VerifiedAgentToken } from '../src/auth.js';

const caller = {
  userId: 'user-1',
  subscriptionId: '01JBQ2X0000000000000000000',
  bearerToken: 'access.jwt',
} as AgentCaller;

const token: VerifiedAgentToken = {
  sub: 'user-1',
  clientId: 'proxy-client',
  subscriptionId: '01JBQ2X0000000000000000000',
  payload: {},
};

function adapter(community: boolean): McpToolAdapter {
  return new McpToolAdapter(
    {
      access: { connector: async () => null },
      knowledge: { listNotebooks: async () => [] },
      discovery: {},
      audit: {},
      work: {},
    } as never,
    PRODUCTION_DEFAULT,
    null,
    community,
  );
}

async function listed(community: boolean): Promise<string[]> {
  const response = await handleMcpRequest(
    { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    token,
    adapter(community),
    '',
    PRODUCTION_DEFAULT,
    undefined,
    community,
  );
  const tools = (response as { result: { tools: Array<{ name: string }> } }).result.tools;
  return tools.map((tool) => tool.name);
}

describe('the connector of an installation with its community off', () => {
  it('lists every tool but the community’s, under a catalogue of its own', async () => {
    const on = await listed(true);
    const off = await listed(false);
    expect(on).toEqual(TOOL_CATALOG.map((tool) => tool.name));
    for (const name of COMMUNITY_TOOLS) {
      expect(on).toContain(name);
      expect(off).not.toContain(name);
    }
    expect(off).toHaveLength(on.length - COMMUNITY_TOOLS.size);
    expect(catalogueOf(false).version).not.toBe(catalogueOf(true).version);
  });

  it('answers a call to one as a tool that is not there, and does nothing', async () => {
    const answer = await adapter(false).call(
      'search_community_models',
      { text: 'licitações' },
      caller,
    );
    expect(answer.isError).toBe(true);
    expect(answer.content[0]?.text).toContain('UNKNOWN_TOOL');
    expect(answer.content[0]?.text).toContain(catalogueOf(false).version);
  });

  it('names none of them in whoami', async () => {
    const answer = (await adapter(false).call('whoami', {}, caller)).content[0]?.text ?? '';
    for (const name of COMMUNITY_TOOLS) expect(answer).not.toContain(name);
    expect(answer).toContain(catalogueOf(false).version);
    const on = (await adapter(true).call('whoami', {}, caller)).content[0]?.text ?? '';
    expect(on).toContain('search_community_models');
  });

  it('sends the agent to none of them from a skill', async () => {
    for (const skill of SKILLS) {
      const body = skillBodyOf(skill, false);
      for (const name of COMMUNITY_TOOLS) expect(body).not.toContain(name);
      expect(skillBodyOf(skill, true)).toBe(skill.body);
    }
    // What a skill said of the community is there to be left out: a skill
    // rewritten without it fails here rather than leaving a passage behind.
    const changed = SKILLS.filter((skill) => skillBodyOf(skill, false) !== skill.body);
    expect(changed.map((skill) => skill.name)).toEqual(['design-notebook', 'derive-model']);
  });

  it('takes them out of a list wherever they stand in it, and leaves prose alone', () => {
    expect(
      withoutCommunityTools('Releases `declare_model`, `publish_model`, `withdraw_model`.'),
    ).toBe('Releases `declare_model`.');
    expect(
      withoutCommunityTools('Releases `create_notebook_from_community_model`, `update_notebook`.'),
    ).toBe('Releases `update_notebook`.');
    expect(withoutCommunityTools('a model published to the community')).toBe(
      'a model published to the community',
    );
  });

  it('is on unless the installation says off', () => {
    expect(communityOf({})).toBe(true);
    expect(communityOf({ COMMUNITY: 'on' })).toBe(true);
    expect(communityOf({ COMMUNITY: 'off' })).toBe(false);
  });
});
