/**
 * Archiving through the connector (#740): several notes in one call, each
 * saying how it went, and the marks a listing carries.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { HttpKnowledgeGateway } from '../src/adapters/http-gateways.js';
import { TOOL_CATALOG } from '../src/mcp/catalog.js';
import { GatewayError, type AgentCaller } from '../src/mcp/gateway.js';
import { McpToolAdapter, type Gateways } from '../src/mcp/tools.js';

const NOTEBOOK = '01JBQ2X00000000000000000V1';
const FOLDER = '01JBQ2X00000000000000000F1';
const [A, B] = ['01JBQ2X00000000000000000N1', '01JBQ2X00000000000000000N2'] as const;
const caller = {
  userId: 'user-1',
  subscriptionId: '01JBQ2X0000000000000000000',
  bearerToken: 'access.jwt',
} as AgentCaller;

afterEach(() => {
  vi.unstubAllGlobals();
});

function toolsOver(setArchived: (input: { noteId: string; archived: boolean }) => unknown) {
  const work = {
    record: async () => ({ sessionId: 'S', intents: [], intent: 0 }),
  };
  const knowledge = {
    setArchived: async (_caller: unknown, input: { noteId: string; archived: boolean }) =>
      setArchived(input),
  };
  return new McpToolAdapter({
    work,
    knowledge,
    discovery: {},
    access: { connector: async () => null },
  } as unknown as Gateways);
}

const listing = (noteId: string) => ({
  noteId,
  name: `Note ${noteId.slice(-2)}`,
  folderId: FOLDER,
});
const bodyOf = (answer: { content: Array<{ text?: string }> }) =>
  JSON.parse(answer.content[0]?.text ?? '{}') as Record<string, unknown>;

describe('archive_note and unarchive_note', () => {
  it('are writes that destroy nothing, and say when each is used', () => {
    for (const name of ['archive_note', 'unarchive_note']) {
      const tool = TOOL_CATALOG.find((each) => each.name === name);
      expect(tool?.annotations).toEqual({
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
      });
    }
    const back = TOOL_CATALOG.find((each) => each.name === 'unarchive_note');
    expect(back?.description).toContain('only when the person asks');
  });

  it('take several notes in one call, each once', async () => {
    const seen: unknown[] = [];
    const tools = toolsOver((input) => {
      seen.push([input.noteId, input.archived]);
      return listing(input.noteId);
    });
    const answer = await tools.call(
      'archive_note',
      { notebook: NOTEBOOK, notes: [A, B, A.toLowerCase()], session: 'S' },
      caller,
    );
    expect(answer.isError).toBe(false);
    expect(seen).toEqual([
      [A, true],
      [B, true],
    ]);
    expect(bodyOf(answer)).toEqual({ archived: [listing(A), listing(B)] });
  });

  it('say which note was refused, and keep what was done to the others', async () => {
    const tools = toolsOver((input) => {
      if (input.noteId === B) throw new GatewayError('NOT_FOUND', 'Note not found');
      return listing(input.noteId);
    });
    const where = { notebook: NOTEBOOK, session: 'S' };
    const some = await tools.call('unarchive_note', { ...where, notes: [A, B] }, caller);
    expect(some.isError).toBe(false);
    expect(bodyOf(some)).toEqual({
      unarchived: [listing(A)],
      refused: [{ noteId: B, error: 'NOT_FOUND: Note not found' }],
    });
    // None done is a call that failed.
    expect((await tools.call('unarchive_note', { ...where, notes: [B] }, caller)).isError).toBe(
      true,
    );
  });

  it('refuse a call with no note, or with what is not an identifier, before changing any', async () => {
    const seen: unknown[] = [];
    const tools = toolsOver((input) => seen.push(input));
    for (const notes of [[], [A, 'Plano B']]) {
      const answer = await tools.call(
        'archive_note',
        { notebook: NOTEBOOK, notes, session: 'S' },
        caller,
      );
      expect(answer.isError).toBe(true);
      expect(answer.content[0]?.text).toContain('VALIDATION');
    }
    expect(seen).toEqual([]);
  });
});

describe('an archived note over the API', () => {
  const summary = {
    noteId: A,
    notebookId: NOTEBOOK,
    folderId: FOLDER,
    name: 'Plano B',
    position: 'a0',
    updatedAt: '2026-12-22T10:00:00.000Z',
    archived: { at: '2026-12-22T10:00:00.000Z', by: { userId: 'user-1' } },
  };
  const gateway = new HttpKnowledgeGateway('https://api.example.com');

  /** Answers every request, and keeps the paths asked. */
  function api(answer: (path: string) => unknown): string[] {
    const asked: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL, init?: { method?: string }) => {
        const path = new URL(String(url)).pathname;
        asked.push(`${init?.method ?? 'GET'} ${path}`);
        return new Response(JSON.stringify(answer(path)), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );
    return asked;
  }

  it('is archived by its route, and answered as an index lists it', async () => {
    const asked = api(() => summary);
    const input = { notebookId: NOTEBOOK, noteId: A };
    expect(await gateway.setArchived(caller, { ...input, archived: true })).toEqual({
      noteId: A,
      name: 'Plano B',
      folderId: FOLDER,
      position: 'a0',
      archived: true,
    });
    await gateway.setArchived(caller, { ...input, archived: false });
    const path = `/knowledge/notebooks/${NOTEBOOK}/notes/${A}`;
    expect(asked).toEqual([`POST ${path}/archive`, `POST ${path}/unarchive`]);
  });

  it('is moved without being read back, which would be refused', async () => {
    const asked = api(() => summary);
    const moved = await gateway.moveNote(caller, {
      notebookId: NOTEBOOK,
      noteId: A,
      folderId: FOLDER,
    });
    expect(moved).toMatchObject({ noteId: A, archived: true, folderId: FOLDER });
    expect(moved).not.toHaveProperty('revision');
    expect(asked.filter((each) => each.startsWith('GET'))).toEqual([]);
  });
});
