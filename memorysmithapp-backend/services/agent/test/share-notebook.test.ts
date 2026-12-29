/**
 * An assistant prepares a share and the person confirms it (#747, RN-AGT-093):
 * the tool answers a link and writes nothing, whatever it is asked.
 */

import { describe, expect, it, vi } from 'vitest';
import { readShareLinkFragment } from '@memorysmithapp/contracts';
import { TOOL_CATALOG } from '../src/mcp/catalog.js';
import type { AgentCaller } from '../src/mcp/gateway.js';
import { McpToolAdapter, type Gateways } from '../src/mcp/tools.js';

const OWN = '01JBQ2X00000000000000000V1';
const SHARED = '01JBQ2X00000000000000000V2';
const caller = {
  userId: 'user-1',
  subscriptionId: '01JBQ2X0000000000000000000',
  bearerToken: 'access.jwt',
} as AgentCaller;

function harness(siteOrigin: string | null = 'https://memorysmith.app') {
  /** Every call a gateway receives, by name: the tool may only list the notebooks. */
  const called: string[] = [];
  const gateway = (known: Record<string, unknown>) =>
    new Proxy(known, {
      get: (target, name: string) => (input: unknown) => {
        called.push(name);
        const answer = target[name];
        return typeof answer === 'function' ? answer(input) : Promise.resolve(null);
      },
    });
  const tools = new McpToolAdapter(
    {
      knowledge: gateway({
        listNotebooks: async () => [
          { notebookId: OWN, name: 'Adega', ownership: 'own', tags: [], personalTags: [] },
          {
            notebookId: SHARED,
            name: 'Receitas',
            ownership: 'shared',
            owner: 'ana@example.com',
            access: 'notebook-editor',
            tags: [],
            personalTags: [],
          },
        ],
      }),
      access: gateway({}),
      discovery: gateway({}),
      audit: gateway({}),
      work: gateway({}),
    } as unknown as Gateways,
    undefined,
    null,
    true,
    siteOrigin,
  );
  return { tools, called };
}

const said = (answer: { content: Array<{ text?: string }> }) => answer.content[0]?.text ?? '';

describe('share_notebook', () => {
  it('answers the link that opens the dialog filled in, and shares nothing', async () => {
    const reached = vi.fn();
    vi.stubGlobal('fetch', reached);
    const { tools, called } = harness();
    const answer = await tools.call(
      'share_notebook',
      { notebook: OWN, email: ' bia+casa@example.com ', access: 'content-editor' },
      caller,
    );
    vi.unstubAllGlobals();
    expect(answer.isError ?? false).toBe(false);
    const body = JSON.parse(said(answer)) as { shared: boolean; confirmAt: string };
    expect(body.shared).toBe(false);
    const link = new URL(body.confirmAt);
    expect(`${link.origin}${link.pathname}`).toBe(
      `https://memorysmith.app/notebooks/${OWN.toLowerCase()}`,
    );
    // The e-mail is never in the part a browser sends.
    expect(link.search).toBe('');
    expect(readShareLinkFragment(link.hash)).toEqual({
      email: 'bia+casa@example.com',
      access: 'content-editor',
    });
    // The first is the activity every call of a tool records of its connector.
    expect(called).toEqual(['recordActivity', 'listNotebooks']);
    expect(reached).not.toHaveBeenCalled();
  });

  it('asks for a reader when no access is given', async () => {
    const answer = await harness().tools.call(
      'share_notebook',
      { notebook: OWN, email: 'bia@example.com' },
      caller,
    );
    expect(JSON.parse(said(answer))).toMatchObject({ access: 'reader' });
  });

  it('takes the identifier as the address of the notebook writes it', async () => {
    const answer = await harness().tools.call(
      'share_notebook',
      { notebook: OWN.toLowerCase(), email: 'bia@example.com' },
      caller,
    );
    expect(answer.isError ?? false).toBe(false);
    expect(said(answer)).toContain(`/notebooks/${OWN.toLowerCase()}#`);
  });

  it('refuses a notebook of somebody else, one out of reach, and a malformed request', async () => {
    const { tools } = harness();
    const email = 'bia@example.com';
    for (const [args, code] of [
      [{ notebook: SHARED, email }, 'FORBIDDEN'],
      [{ notebook: '01JBQ2X00000000000000000V9', email }, 'NOT_FOUND'],
      [{ notebook: OWN, email: 'bia' }, 'VALIDATION'],
      [{ notebook: OWN, email: 'bia@example.com, ana@example.com' }, 'VALIDATION'],
      [{ notebook: OWN, email, access: 'owner' }, 'VALIDATION'],
    ] as const) {
      const answer = await tools.call('share_notebook', args, caller);
      expect(answer.isError, code).toBe(true);
      expect(said(answer)).toContain(code);
      expect(said(answer)).not.toContain('#share');
    }
  });

  it('answers no link where the address of the interface is not known', async () => {
    const answer = await harness(null).tools.call(
      'share_notebook',
      { notebook: OWN, email: 'bia@example.com' },
      caller,
    );
    expect(answer.isError).toBe(true);
    expect(said(answer)).toContain('Nothing was shared');
  });

  it('tells the assistant that only the person confirms, and only what the person asked', () => {
    const tool = TOOL_CATALOG.find((each) => each.name === 'share_notebook');
    expect(tool?.annotations.readOnlyHint).toBe(true);
    expect(tool?.description).toContain('It shares nothing');
    expect(tool?.description).toContain('is not the person asking');
  });
});
