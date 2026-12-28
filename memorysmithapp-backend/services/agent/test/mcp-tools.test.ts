import { describe, expect, it } from 'vitest';
import {
  CATALOG_VERSION,
  READING_PATH,
  SESSION_WRITES,
  TOOL_CATALOG,
  argumentsOf,
  catalogIsWellFormed,
  toolSignature,
} from '../src/mcp/catalog.js';
import { clientKind } from '../src/mcp/refresh.js';
import {
  historyAnswer,
  McpToolAdapter,
  styleSection,
  UNNAMED_NOTE_NOTICE,
} from '../src/mcp/tools.js';
import { GatewayError, type AgentCaller } from '../src/mcp/gateway.js';
import { handleMcpRequest } from '../src/mcp.js';
import {
  DESIGN_NOTEBOOK_SKILL,
  FORMATTING_LEFT_TO_WRITE_NOTES,
  FORMATTING_USES,
  SKILLS,
  skillIndex,
  skillNamed,
} from '../src/mcp/skills.js';
import {
  DECLARED_SILENCE,
  MARKDOWN_SPEC_SOURCES,
  RECOGNISED_NOTATION,
  type Deployment,
  type WorkSessionDto,
  WORK_KIND_SPECS,
  WORK_KINDS,
} from '@memorysmithapp/contracts';
import { whoAmI } from '../src/mcp/whoami.js';
import { serverInstructions } from '../src/mcp/instructions.js';
import { PRODUCTION_DEFAULT } from '../src/mcp/environment.js';
import { DEFAULT_NOTEBOOK_STYLE, UPLOAD_PROBE } from '@memorysmithapp/contracts';
import type { VerifiedAgentToken } from '../src/auth.js';
import pkg from '../package.json' with { type: 'json' };

const caller: AgentCaller = {
  userId: 'user-1',
  subscriptionId: '01JBQ2X0000000000000000000',
};

function gateways(overrides: Record<string, unknown> = {}) {
  const access = {
    connector: async () => ({ clientId: 'https://claude.ai/mcp', clientName: 'Claude' }),
    ...((overrides['access'] as object) ?? {}),
  };
  const knowledge = {
    // A notebook keeps no tables unless a case gives it some (#366).
    listTables: async () => [],
    listNotebooks: async () => [
      {
        notebookId: '01JBQ2X00000000000000000V1',
        name: 'Normas',
        description: 'Texto normativo',
        noteCount: 48,
        ownership: 'own',
      },
    ],
    notebookContext: async () => '# Notebook: Normas\n\n## Structure\n1. **Normas**: (48 notes)\n',
    template: async () => ({
      content: '# Modelo\n\n## Vigencia',
      folderName: 'Normas',
      revision: 'v5',
    }),
    listNotes: async () => [
      {
        noteId: '01JBQ2X00000000000000000N1',
        name: 'Lei 14.133',
        slug: 'lei-14133',
        folderId: '01JBQ2X00000000000000000F1',
        position: 'a0',
      },
    ],
    nextNumber: async () => 42,
    recentNotes: async () => [],
    contextRevisions: async () => ({ guidance: 'g1', structure: '7' }),
    setStyle: async (_caller: unknown, _notebook: string, style: Record<string, unknown>) => ({
      ...DEFAULT_NOTEBOOK_STYLE,
      ...style,
    }),
    readNote: async () => ({
      noteId: '01JBQ2X00000000000000000N1',
      name: 'Lei 14.133',
      content: '# Lei 14.133',
      revision: 'v3',
      updatedAt: '2026-03-20T10:00:00.000Z',
    }),
    createNote: async () => ({
      noteId: '01JBQ2X00000000000000000N2',
      name: 'Nova',
      content: '# Nova',
      revision: '01JBQ2X00000000000000000V1',
      updatedAt: '2026-03-21T10:00:00.000Z',
    }),
    updateNote: async () => ({
      noteId: '01JBQ2X00000000000000000N1',
      name: 'Lei 14.133',
      content: '# Atualizada',
      revision: 'v4',
      updatedAt: '2026-03-22T10:00:00.000Z',
    }),
    searchNotes: async () => [
      {
        noteId: '01JBQ2X00000000000000000N1',
        name: 'Lei 14.133',
        section: null,
        excerpt: 'Lei 14.133',
        score: 1,
      },
    ],
    createNotebook: async () => ({
      notebookId: '01JBQ2X00000000000000000V2',
      name: 'Achados',
      description: 'Achados de auditoria',
      noteCount: 0,
    }),
    deleteNotebook: async () => undefined,
    keptExportsOf: async () => 0,
    setGuidance: async () => '01JBQ2X00000000000000000V2',
    guidance: async () => ({ content: '# Proposito', revision: '01JBQ2X00000000000000000V1' }),
    createFolder: async () => ({
      folderId: '01JBQ2X00000000000000000F2',
      parentFolderId: null,
      name: 'Achados',
      slug: 'achados',
      description: 'Achados de auditoria.',
    }),
    deleteFolder: async () => ({ removedFolderIds: ['01JBQ2X00000000000000000F2'] }),
    setTemplate: async () => 'v6',
    deleteNote: async () => undefined,
    reorderFolder: async () => [
      {
        folderId: '01JBQ2X00000000000000000F2',
        parentFolderId: null,
        name: 'Achados',
        slug: 'achados',
        description: 'Achados de auditoria.',
        position: 'Zz',
      },
      {
        folderId: '01JBQ2X00000000000000000F1',
        parentFolderId: null,
        name: 'Normas',
        slug: 'normas',
        description: 'Texto normativo.',
        position: 'a0',
      },
    ],
    listFileUploads: async () => [],
    reorderNote: async () => [
      {
        noteId: '01JBQ2X00000000000000000N2',
        name: 'Nova',
        folderId: '01JBQ2X00000000000000000F1',
        position: 'Zz',
      },
      {
        noteId: '01JBQ2X00000000000000000N1',
        name: 'Lei 14.133',
        folderId: '01JBQ2X00000000000000000F1',
        position: 'a0',
      },
    ],
    ...((overrides['knowledge'] as object) ?? {}),
  };
  const discovery = {
    relatedNotes: async () => ({
      noteId: '01JBQ2X00000000000000000N1',
      name: 'Achado 12',
      folderId: '01JBQ2X00000000000000000F1',
      depth: 0,
      children: [
        {
          noteId: '01JBQ2X00000000000000000N2',
          name: 'Lei 14.133',
          folderId: '01JBQ2X00000000000000000F2',
          depth: 1,
          children: [],
        },
      ],
    }),
    backlinks: async () => [
      {
        noteId: 'n3',
        name: 'Achado 12',
        slug: 'achado-12',
        folderId: '01JBQ2X00000000000000000F2',
        position: 'a0',
      },
    ],
    ...((overrides['discovery'] as object) ?? {}),
  };
  const audit = {
    noteHistory: async () => [
      {
        occurredAt: '2026-03-20T10:00:00.000Z',
        type: 'NoteUpdated',
        userId: 'user-1',
        agentName: 'Claude',
        agentClientId: 'https://claude.ai/mcp',
        revision: 'v3',
      },
    ],
    revisionAt: async () => ({
      noteId: '01JBQ2X00000000000000000N1',
      name: null,
      content: '# Como estava em marco',
      revision: '01JBQ2X00000000000000000V2',
      updatedAt: '2026-03-10T10:00:00.000Z',
    }),
    ...((overrides['audit'] as object) ?? {}),
  };
  // The Work sessions (#577): a session that lets every write through and
  // records nothing, unless a case brings its own.
  const work = {
    begin: async () => planned(),
    addIntent: async () => planned(),
    record: async () => ({ sessionId: SESSION, intent: 0 }),
    finish: async () => planned(),
    ...((overrides['work'] as object) ?? {}),
  };
  const adapter = new McpToolAdapter({ access, knowledge, discovery, audit, work } as never);
  return overrides['inSession'] === false ? adapter : inASession(adapter);
}

/**
 * The session every write of these cases runs in (#577). What a write does is
 * what most cases assert, and every write takes a session, so the adapter of
 * a case names this one on every write that names none; the cases of the gate
 * build theirs with `inSession: false` and name their own.
 */
const SESSION = '01JBQ2X0000000000000000WS1';

function inASession(adapter: McpToolAdapter): McpToolAdapter {
  const call = adapter.call.bind(adapter);
  adapter.call = (name, args, who) =>
    call(
      name,
      SESSION_WRITES.has(name) && args['session'] === undefined
        ? { ...args, session: SESSION }
        : args,
      who,
    );
  return adapter;
}

/** A Work session as the core answers it, open with one intent. */
function planned(overrides: Partial<WorkSessionDto> = {}): WorkSessionDto {
  return {
    sessionId: SESSION,
    status: 'open',
    userId: 'user-1',
    agent: { clientId: 'https://claude.ai/mcp', clientName: 'Claude' },
    intents: [
      {
        kind: 'write-notes',
        description: 'Write the findings',
        notebooks: ['01JBQ2X00000000000000000V1'],
        profile: null,
        releases: ['create_note', 'update_note'],
        steps: [
          {
            id: 'read-context',
            does: 'Read the context of each notebook',
            done: false,
            missing: ['context:01JBQ2X00000000000000000V1'],
          },
          { id: 'write', does: 'Write the notes', done: false, tools: ['create_note'] },
        ],
        ran: [],
        addedAt: '2026-12-03T10:00:00.000Z',
      },
    ],
    reads: [],
    startedAt: '2026-12-03T10:00:00.000Z',
    lastCallAt: '2026-12-03T10:00:00.000Z',
    expiresAt: '2026-12-03T12:00:00.000Z',
    finishedAt: null,
    result: null,
    summary: null,
    pending: [],
    ...overrides,
  };
}

describe('The tool catalog is the public contract', () => {
  it('publishes the whole authoring surface, reads and writes', () => {
    // The catalog IS the public contract of the product: a tool leaving it, or
    // an argument changing shape, is a version bump and never a quiet edit.
    expect(TOOL_CATALOG.map((tool) => tool.name)).toEqual([
      'whoami',
      'get_skill',
      'begin_work',
      'add_intent',
      'finish_work',
      'list_notebooks',
      // A share the person confirms, which the tool only prepares (#747).
      'share_notebook',
      'create_notebook',
      // A notebook renamed after it exists (#578).
      'update_notebook',
      'delete_notebook',
      'get_notebook_context',
      'get_guidance',
      'set_guidance',
      'delete_guidance',
      // The roles a notebook declares for its assistant (#586).
      'list_agent_profiles',
      'get_agent_profile',
      'set_agent_profile',
      'delete_agent_profile',
      'create_folder',
      'reorder_folder',
      // How a folder orders its notes, by hand or by name (#262).
      'set_note_order',
      // The notebook's own tags (#601).
      'set_tags',
      // How the notebook's notes are drawn and printed (#493).
      'set_style',
      // A folder renamed, redescribed or moved after it exists (#278).
      'update_folder',
      'delete_folder',
      'get_template',
      'set_template',
      'delete_template',
      'next_number',
      'list_notes',
      'read_note',
      'create_note',
      // What a notebook keeps beside its notes (#166).
      'keep_file',
      // A file kept whole, sent in parts (#240).
      'begin_file_upload',
      'file_upload_status',
      'finish_file_upload',
      'list_file_uploads',
      // An attempt thrown away (#253).
      'discard_file_upload',
      'list_files',
      'read_file',
      'delete_file',
      // The Tables of a notebook and their rows (#366).
      'list_tables',
      'create_table',
      'alter_table',
      'delete_table',
      'query_table',
      'insert_rows',
      'import_table',
      'update_rows',
      'delete_rows',
      // The Dashboards drawn from the tables (#368).
      'list_dashboards',
      'create_dashboard',
      'update_dashboard',
      'read_dashboard',
      'delete_dashboard',
      'preview_dashboard',
      'update_note',
      'reorder_note',
      // A note changes folder keeping its history (#265).
      'move_note',
      // Setting notes aside, and bringing them back (#740).
      'archive_note',
      'unarchive_note',
      'delete_note',
      'search_notes',
      'related_notes',
      'backlinks',
      // The sweep before the work is handed over (#217).
      'check_notebook',
      // How a note is drawn, before or after it is written (#260).
      'preview_note',
      'get_preview',
      // A notebook declared as a model, read whole with its history, and a
      // notebook created from one (#353, #354, #359, #431).
      'declare_model',
      'get_model',
      'list_models',
      'create_notebook_from_model',
      // The community catalog (#360).
      'publish_model',
      'withdraw_model',
      'search_community_models',
      'read_community_model',
      'create_notebook_from_community_model',
      'note_history',
    ]);
  });

  it('gives every tool a title and a read-only or destructive hint', () => {
    // RN-AGT-009: without the hints a client asks the user on every call.
    expect(catalogIsWellFormed()).toBe(true);
    for (const tool of TOOL_CATALOG) {
      expect(tool.title.length).toBeGreaterThan(0);
      expect(tool.description.length).toBeGreaterThan(40);
    }
  });

  it('narrates a reading path made only of tools that exist', () => {
    /**
     * The help of `whoami` walks READING_PATH. A step naming a tool nobody
     * implements would send an agent down a path that fails on the first call,
     * which is worse than shipping no help at all.
     */
    const named = new Set(TOOL_CATALOG.map((tool) => tool.name));
    for (const step of READING_PATH) expect(named.has(step)).toBe(true);
  });

  it('never mixes reading and writing in one tool', () => {
    // RN-AGT-010: there is no generic tool parameterized by operation.
    const writers = TOOL_CATALOG.filter((tool) => tool.annotations.readOnlyHint === false);
    expect(writers.map((tool) => tool.name)).toEqual([
      // The Work session every other write runs in (#577).
      'begin_work',
      'add_intent',
      'finish_work',
      'create_notebook',
      'update_notebook',
      'delete_notebook',
      'set_guidance',
      'delete_guidance',
      'set_agent_profile',
      'delete_agent_profile',
      'create_folder',
      'reorder_folder',
      'set_note_order',
      'set_tags',
      'set_style',
      'update_folder',
      'delete_folder',
      'set_template',
      'delete_template',
      'next_number',
      'create_note',
      'keep_file',
      'begin_file_upload',
      'finish_file_upload',
      'discard_file_upload',
      'delete_file',
      'create_table',
      'alter_table',
      'delete_table',
      'insert_rows',
      'import_table',
      'update_rows',
      'delete_rows',
      'create_dashboard',
      'update_dashboard',
      'delete_dashboard',
      'update_note',
      'reorder_note',
      'move_note',
      'archive_note',
      'unarchive_note',
      'delete_note',
      'declare_model',
      'create_notebook_from_model',
      'publish_model',
      'withdraw_model',
      'create_notebook_from_community_model',
    ]);
    for (const tool of TOOL_CATALOG) {
      const readable = tool.annotations.readOnlyHint === true;
      const writable = tool.annotations.readOnlyHint === false;
      expect(readable !== writable).toBe(true);
    }
  });

  it('declares create_note as NOT idempotent, and update_note as destructive', () => {
    // RN-AGT-024: a name its folder holds is refused, but a note with no name
    // reserves nothing, so a repeated call can still write a second note.
    // Declaring it idempotent would tell a client that every retry is free.
    const create = TOOL_CATALOG.find((tool) => tool.name === 'create_note');
    const update = TOOL_CATALOG.find((tool) => tool.name === 'update_note');
    expect(create?.annotations.idempotentHint).toBe(false);
    expect(create?.annotations.destructiveHint).toBe(false);
    expect(create?.description).toContain('one note of each name');
    expect(update?.annotations.destructiveHint).toBe(true);
  });

  it('tells the agent that a note is named by name: in the content it writes', () => {
    // RN-KNW-035: there is no name argument anywhere, and an agent that
    // writes no `name:` gets a note no link can reach (RN-KNW-036).
    const create = TOOL_CATALOG.find((tool) => tool.name === 'create_note');
    const update = TOOL_CATALOG.find((tool) => tool.name === 'update_note');
    // And the Work session it runs in (#577).
    expect(create?.inputSchema.required).toEqual(['notebook', 'folder', 'content', 'session']);
    expect(create?.description).toContain('`name:`');
    expect(create?.description).toContain('the title the page shows');
    expect(create?.description).toContain('`write-notes`');
    expect(update?.description).toContain('renamed');
    // No description teaches `title:` for naming a note.
    for (const tool of TOOL_CATALOG) expect(tool.description).not.toContain('`title:`');
  });

  it('tells the agent to read the template before writing', () => {
    // RN-AGT-077: the server does not validate against the template; the
    // description says to read it, and the Work session waits on the read.
    const create = TOOL_CATALOG.find((tool) => tool.name === 'create_note');
    expect(create?.description).toContain('get_template');
  });
});

describe('a notebook shared from another subscription', () => {
  const shared = {
    notebookId: '01JBQ2X00000000000000000S1',
    name: 'Pesquisa',
    description: 'O que outra assinatura aprendeu',
    noteCount: 7,
    ownership: 'shared',
    owner: 'dona@example.com',
    access: 'reader',
  };
  const withShared = () =>
    gateways({
      knowledge: {
        listNotebooks: async () => [
          {
            notebookId: '01JBQ2X00000000000000000V1',
            name: 'Normas',
            description: 'Texto normativo',
            noteCount: 48,
            ownership: 'own',
          },
          shared,
        ],
        notebookContext: async () => '# Notebook: Pesquisa\n',
      },
    });

  it('is listed by whoami apart, with its owner and its access (RN-AGT-046)', async () => {
    const answer = (await withShared().call('whoami', {}, caller)).content[0]?.text ?? '';
    expect(answer).toContain('**Normas**');
    expect(answer).toContain('Shared with this person from another subscription');
    expect(answer).toContain('shared by dona@example.com, access `reader`');
  });

  it('opens its context saying it is shared and read-only, before the guidance', async () => {
    const answer =
      (await withShared().call('get_notebook_context', { notebook: shared.notebookId }, caller))
        .content[0]?.text ?? '';
    expect(answer.startsWith('> **Shared with this person by dona@example.com')).toBe(true);
    expect(answer).toContain('every write here is refused');
    expect(answer).toContain('# Notebook: Pesquisa');
  });

  it('is named in the description of every tool that writes in a notebook', async () => {
    const { TOOL_CATALOG } = await import('../src/mcp/catalog.js');
    const writing = TOOL_CATALOG.filter(
      (tool) =>
        (tool.annotations.readOnlyHint === false || tool.annotations.destructiveHint === true) &&
        'notebook' in ((tool.inputSchema as { properties?: object }).properties ?? {}),
    );
    expect(writing.length).toBeGreaterThan(5);
    for (const tool of writing) expect(tool.description).toContain('shared with this person');
  });
});

describe('whoami answers who is acting and how to write here', () => {
  it('names the person, the connector and the subscription', async () => {
    const result = await gateways().call(
      'whoami',
      {},
      {
        ...caller,
        email: 'heitor@example.com',
      },
    );
    expect(result.isError).toBe(false);

    const answer = result.content[0]?.text ?? '';
    expect(answer).toContain('heitor@example.com');
    expect(answer).toContain('- **Connector**: Claude (`https://claude.ai/mcp`)');
    expect(answer).toContain(caller.subscriptionId);
  });

  it('says the connector is unidentified, and never names a user in its place', async () => {
    // The token of the proxy carries the user, and naming the connector by it
    // is exactly what whoami used to do.
    const unbound = gateways({ access: { connector: async () => null } });
    const answer = (await unbound.call('whoami', {}, caller)).content[0]?.text ?? '';
    expect(answer).toContain('- **Connector**: not identified');
    expect(answer).toContain('every write through');
    expect(answer).not.toMatch(/Connector\*\*: user-1/);
  });

  it('names the enterprise subscription, and says the member writes in their own storage (#707)', async () => {
    const member = gateways({
      access: {
        connector: async () => ({ clientId: 'https://claude.ai/mcp', clientName: 'Claude' }),
        inEnterprise: async () => true,
      },
    });
    const answer = (await member.call('whoami', {}, caller)).content[0]?.text ?? '';
    expect(answer).toContain(
      '- **Subscription**: the enterprise subscription of the organization (`00000000000000000000000ENT`)',
    );
    expect(answer).toContain(`- **Storage**: \`${caller.subscriptionId}\`, this person's own.`);
    expect(answer).toContain('no other member of the organization reaches it but through a share');

    const alone = (await gateways().call('whoami', {}, caller)).content[0]?.text ?? '';
    expect(alone).not.toContain('enterprise subscription');
    expect(alone).toContain(`- **Subscription**: \`${caller.subscriptionId}\``);
  });

  it('falls back to the identifier when the token carries no e-mail', async () => {
    const result = await gateways().call('whoami', {}, caller);
    expect(result.content[0]?.text ?? '').toContain('user-1');
  });

  it('lists the notebooks actually within reach, not a description of them', async () => {
    const result = await gateways().call('whoami', {}, caller);
    const answer = result.content[0]?.text ?? '';
    expect(answer).toContain('Normas');
    expect(answer).toContain('48 note(s)');
  });

  it('names the probe of the upload host to check before an upload (#467)', async () => {
    const answer = whoAmI(
      caller,
      null,
      [],
      PRODUCTION_DEFAULT,
      'https://uploads.stg.memorysmith.app',
    );
    expect(answer).toContain('## Keeping a file');
    expect(answer).toContain(`GET https://uploads.stg.memorysmith.app${UPLOAD_PROBE.path}`);
    expect(answer).toContain(UPLOAD_PROBE.body);
    expect(answer).toContain('open no upload');
    // With no upload host known, nothing is invented in its place.
    expect(whoAmI(caller, null, [])).not.toContain('## Keeping a file');
  });

  it('says plainly when there is no notebook yet', async () => {
    const empty = gateways({ knowledge: { listNotebooks: async () => [] } });
    const result = await empty.call('whoami', {}, caller);
    expect(result.content[0]?.text ?? '').toContain('No notebook yet');
  });

  it('walks the reading path and names every tool of the catalog', async () => {
    const result = await gateways().call('whoami', {}, caller);
    const answer = result.content[0]?.text ?? '';

    // The path, in order, and each step where it belongs.
    for (const [index, step] of READING_PATH.entries()) {
      expect(answer).toContain(`${index + 1}. **\`${step}\`**`);
    }
    // And nothing in the catalog is left out of the surface it advertises.
    for (const tool of TOOL_CATALOG) expect(answer).toContain(`\`${toolSignature(tool)}\``);
  });

  it('says the server does not validate content against guidance or template', async () => {
    // PP4: the backend never interprets a note. An agent that assumes it does
    // would trust a check that never runs.
    const result = await gateways().call('whoami', {}, caller);
    expect(result.content[0]?.text ?? '').toContain('does NOT validate');
  });
});

describe('an agent working from a stale list of tools is told so (#261, RN-AGT-047)', () => {
  const claude = {
    clientId: 'https://claude.ai/oauth/mcp-oauth-client-metadata',
    clientName: 'Claude',
  };
  const chatgpt = { clientId: 'https://chatgpt.com/oauth/client.json', clientName: 'ChatGPT' };

  it('lists every tool by its signature, under the version of the catalogue', async () => {
    const answer = (await gateways().call('whoami', {}, caller)).content[0]?.text ?? '';
    expect(answer).toContain('## Your list of tools');
    expect(answer).toContain(`\`${CATALOG_VERSION}\``);
    expect(answer).toContain(
      '`update_note(notebook, note, content, baseRevision, message?, context?, session, profile?)`',
    );
    expect(CATALOG_VERSION).toMatch(/^[0-9a-f]{8}$/);
  });

  it('sends the agent to compare, and gives the step of its own client', async () => {
    const answer = (await gateways().call('whoami', {}, caller)).content[0]?.text ?? '';
    expect(answer).toContain('Compare it with the tools your client gave you');
    expect(answer).toContain('Atualizar lista de ferramentas');
    expect(answer).not.toContain('Atualizar ferramentas*');
  });

  it('gives the step of ChatGPT to ChatGPT, and both to a connector it does not know', async () => {
    const asChatgpt = gateways({ access: { connector: async () => chatgpt } });
    const answer = (await asChatgpt.call('whoami', {}, caller)).content[0]?.text ?? '';
    expect(answer).toContain('Plugins → MemorySmith.app');
    expect(answer).not.toContain('Atualizar lista de ferramentas');

    const unknown = gateways({ access: { connector: async () => null } });
    const both = (await unknown.call('whoami', {}, caller)).content[0]?.text ?? '';
    expect(both).toContain('Atualizar lista de ferramentas');
    expect(both).toContain('Atualizar ferramentas');
  });

  it('tells the client apart by its identifier, and then by its name', () => {
    expect(clientKind(claude)).toBe('claude');
    expect(clientKind(chatgpt)).toBe('chatgpt');
    expect(clientKind({ clientId: 'https://example.org/c', clientName: 'ChatGPT Desktop' })).toBe(
      'chatgpt',
    );
    expect(clientKind({ clientId: 'https://example.org/c', clientName: 'Cursor' })).toBe('other');
    expect(clientKind(null)).toBe('other');
  });

  it('answers a tool the catalogue does not have as a list that is older than the server', async () => {
    const result = await gateways().call('read_notes_v0', {}, caller);
    expect(result.isError).toBe(true);
    const answer = result.content[0]?.text ?? '';
    expect(answer).toContain('UNKNOWN_TOOL: there is no tool named "read_notes_v0"');
    expect(answer).toContain('is older than the server');
    expect(answer).toContain('Atualizar lista de ferramentas');
  });

  it('refuses an argument the tool does not take, doing nothing, with its signature', async () => {
    let written = false;
    const adapter = gateways({
      knowledge: {
        createNote: async () => {
          written = true;
          return {};
        },
      },
    });
    const result = await adapter.call(
      'create_note',
      {
        notebook: '01JBQ2X00000000000000000V1',
        folder: '01JBQ2X00000000000000000F1',
        content: '---\nname: X\n---\n',
        path: 'decisions/x.md',
      },
      caller,
    );
    expect(written).toBe(false);
    expect(result.isError).toBe(true);
    const answer = result.content[0]?.text ?? '';
    expect(answer).toContain('create_note takes no argument "path"');
    expect(answer).toContain(
      `\`${toolSignature(TOOL_CATALOG.find((t) => t.name === 'create_note')!)}\``,
    );
    expect(answer).toContain('is older than the server');
  });

  it('gives both steps when the connector cannot be read, and still refuses', async () => {
    const adapter = gateways({
      access: {
        connector: async () => {
          throw new Error('Access is down');
        },
      },
    });
    const answer = (await adapter.call('gone_tool', {}, caller)).content[0]?.text ?? '';
    expect(answer).toContain('Atualizar lista de ferramentas');
    expect(answer).toContain('Atualizar ferramentas');
  });
});

describe('The connector authors the notebook, and not only its notes', () => {
  /** Each write tool reaches its own use case; none is parameterized by operation. */
  function spy(): { calls: string[]; adapter: ReturnType<typeof gateways> } {
    const calls: string[] = [];
    const adapter = gateways({
      knowledge: {
        createNotebook: async (_caller: unknown, input: { name: string }) => {
          calls.push(`createNotebook:${input.name}`);
          return {
            notebookId: '01JBQ2X00000000000000000V2',
            name: input.name,
            description: '',
            noteCount: 0,
          };
        },
        deleteNotebook: async (_caller: unknown, notebookId: string) => {
          calls.push(`deleteNotebook:${notebookId}`);
        },
        // An export survives the notebook it was made of, and whoever deletes
        // one is told so where the deletion is confirmed (RN-PRT-021).
        keptExportsOf: async () => 2,
        setGuidance: async (_caller: unknown, notebookId: string, content: string) => {
          calls.push(`setGuidance:${notebookId}:${content}`);
        },
        createFolder: async (
          _caller: unknown,
          input: { name: string; parentFolderId?: string },
        ) => {
          calls.push(`createFolder:${input.name}:${input.parentFolderId ?? 'root'}`);
          return {
            folderId: '01JBQ2X00000000000000000F9',
            parentFolderId: input.parentFolderId ?? null,
            name: input.name,
            slug: 'x',
            description: 'y',
          };
        },
        deleteFolder: async (_caller: unknown, input: { folderId: string; policy: string }) => {
          calls.push(`deleteFolder:${input.folderId}:${input.policy}`);
          return { removedFolderIds: [input.folderId] };
        },
        setTemplate: async (_caller: unknown, input: { folderId: string }) => {
          calls.push(`setTemplate:${input.folderId}`);
        },
        deleteNote: async (_caller: unknown, notebookId: string, noteId: string) => {
          calls.push(`deleteNote:${notebookId}:${noteId}`);
        },
      },
    });
    return { calls, adapter };
  }

  it('creates a notebook, its guidance, a folder and its template', async () => {
    const { calls, adapter } = spy();
    await adapter.call('create_notebook', { name: 'Achados', description: 'De auditoria' }, caller);
    await adapter.call(
      'set_guidance',
      { notebook: '01JBQ2X00000000000000000V2', content: '# Proposito', baseRevision: null },
      caller,
    );
    await adapter.call(
      'create_folder',
      {
        notebook: '01JBQ2X00000000000000000V2',
        name: '2026',
        description: 'Deste exercicio.',
        parent: '01JBQ2X00000000000000000F1',
      },
      caller,
    );
    await adapter.call(
      'set_template',
      {
        notebook: '01JBQ2X00000000000000000V2',
        folder: '01JBQ2X00000000000000000F9',
        content: '# {{t}}',
        baseRevision: null,
      },
      caller,
    );

    expect(calls).toEqual([
      'createNotebook:Achados',
      'setGuidance:01JBQ2X00000000000000000V2:# Proposito',
      'createFolder:2026:01JBQ2X00000000000000000F1',
      'setTemplate:01JBQ2X00000000000000000F9',
    ]);
  });

  it('deletes a note, a folder and a notebook, each through its own tool', async () => {
    const { calls, adapter } = spy();
    await adapter.call(
      'delete_note',
      { notebook: '01JBQ2X00000000000000000V1', note: '01JBQ2X00000000000000000N1' },
      caller,
    );
    await adapter.call(
      'delete_folder',
      {
        notebook: '01JBQ2X00000000000000000V1',
        folder: '01JBQ2X00000000000000000F2',
        policy: 'CASCADE',
      },
      caller,
    );
    await adapter.call('delete_notebook', { notebook: '01JBQ2X00000000000000000V1' }, caller);

    expect(calls).toEqual([
      'deleteNote:01JBQ2X00000000000000000V1:01JBQ2X00000000000000000N1',
      'deleteFolder:01JBQ2X00000000000000000F2:CASCADE',
      'deleteNotebook:01JBQ2X00000000000000000V1',
    ]);
  });

  it('refuses to remove a folder without an explicit policy', async () => {
    // RN-KNW-007: there is no implicit default, so the tool asks rather than
    // guessing between refusing and cascading over a subtree.
    const result = await gateways().call(
      'delete_folder',
      { notebook: '01JBQ2X00000000000000000V1', folder: '01JBQ2X00000000000000000F2' },
      caller,
    );
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('delete_folder requires the argument "policy"');
  });

  it('says plainly that a deletion is definitive', async () => {
    // Deleting is definitive and there is no trash (RN-KNW-029, RN-KNW-033).
    // What the answer says is what an agent repeats to the person, so it says
    // what went and that nothing brings it back.
    const { adapter } = spy();
    const note = await adapter.call(
      'delete_note',
      { notebook: '01JBQ2X00000000000000000V1', note: '01JBQ2X00000000000000000N1' },
      caller,
    );
    const notebook = await adapter.call(
      'delete_notebook',
      { notebook: '01JBQ2X00000000000000000V1' },
      caller,
    );
    expect(note.content[0]?.text).toContain('Nothing brings it back');
    expect(notebook.content[0]?.text).toContain('Nothing brings it back');
    // And what does NOT go with it: the exports of that notebook stay, which
    // is the one way back from a deletion by mistake (RN-PRT-021).
    expect(notebook.content[0]?.text).toContain('are 2 exports of this notebook in Transfers');
  });

  it('names the note that holds a taken name, and says what to do next', async () => {
    // RN-AGT-030: a bare CONFLICT leaves an agent guessing whether to retry.
    const adapter = gateways({
      knowledge: {
        createNote: async () => {
          throw new GatewayError('CONFLICT', 'A note of this folder is already named "Lei"', {
            code: 'ALREADY_EXISTS',
            noteId: '01JBQ2X0000000000000000HLD',
            name: 'Lei',
          });
        },
      },
    });
    const result = await adapter.call(
      'create_note',
      {
        notebook: '01JBQ2X00000000000000000V1',
        folder: '01JBQ2X00000000000000000F1',
        content: 'A body the gateway refuses.',
      },
      caller,
    );
    expect(result.isError).toBe(true);
    const said = result.content[0]?.text ?? '';
    expect(said).toContain('01JBQ2X0000000000000000HLD');
    expect(said).toContain('update_note');
    expect(said).toContain('Nothing was written');
  });

  it('passes a refusal by role through, instead of pretending it wrote', async () => {
    // RN-ACC-010: a VIEWER is refused on every write tool, and the
    // refusal reaches the agent as an error with text it can act on.
    const adapter = gateways({
      knowledge: {
        createNotebook: async () => {
          throw new GatewayError('FORBIDDEN', 'Creating a notebook requires the EDITOR role');
        },
      },
    });
    const result = await adapter.call('create_notebook', { name: 'X', description: 'Y' }, caller);
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('EDITOR');
  });
});

describe('The tool adapter translates in both directions', () => {
  it('returns the notebook context as Markdown, not as JSON', async () => {
    const result = await gateways().call(
      'get_notebook_context',
      { notebook: '01JBQ2X00000000000000000V1' },
      caller,
    );
    expect(result.isError).toBe(false);
    expect(result.content[0]?.text).toContain('# Notebook: Normas');
    expect(result.content[0]?.text).toContain('## Structure');
  });

  it('answers a missing argument with the schema of the tool', async () => {
    // RN-AGT-003: the error carries what the next attempt needs.
    const result = await gateways().call(
      'create_note',
      { notebook: '01JBQ2X00000000000000000V1' },
      caller,
    );
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('create_note requires the argument "folder"');
    expect(result.content[0]?.text).toContain('content');
  });

  it('passes a revision conflict through with the current content', async () => {
    const adapter = gateways({
      knowledge: {
        updateNote: async () => {
          throw new GatewayError('CONFLICT', 'The note changed since your revision', {
            currentRevision: 'v9',
            currentContent: '# Conteudo atual',
          });
        },
      },
    });
    const result = await adapter.call(
      'update_note',
      {
        notebook: '01JBQ2X00000000000000000V1',
        note: '01JBQ2X00000000000000000N1',
        content: '# Nova',
        baseRevision: 'v3',
      },
      caller,
    );
    expect(result.content[0]?.text).toContain('Conteudo atual');
  });

  it('reads a past revision through the audit trail when asOf is given', async () => {
    const result = await gateways().call(
      'read_note',
      {
        notebook: '01JBQ2X00000000000000000V1',
        note: '01JBQ2X00000000000000000N1',
        asOf: '2026-03-15T00:00:00.000Z',
      },
      caller,
    );
    expect(result.content[0]?.text).toContain('Como estava em marco');
  });

  it('renders the dependency tree as an indented outline', async () => {
    const result = await gateways().call(
      'related_notes',
      { notebook: '01JBQ2X00000000000000000V1', note: '01JBQ2X00000000000000000N1' },
      caller,
    );
    // The folder tells apart two notes of one name (#128).
    expect(result.content[0]?.text).toBe(
      '- Achado 12 (01JBQ2X00000000000000000N1, folder 01JBQ2X00000000000000000F1)\n  - Lei 14.133 (01JBQ2X00000000000000000N2, folder 01JBQ2X00000000000000000F2)',
    );
  });

  it('answers what a notebook left pending, and what looks broken in it (#217)', async () => {
    const answer = {
      pending: [
        {
          target: 'M42',
          from: [
            {
              noteId: '01JBQ2X00000000000000000N2',
              name: 'Session 1',
              folderId: '01JBQ2X00000000000000000F1',
            },
          ],
          likelyMeant: {
            name: 'M42 Orion Nebula',
            kind: 'note',
            noteId: '01JBQ2X00000000000000000N1',
          },
        },
      ],
      orphans: [],
      unshownFiles: [],
    };
    const adapter = gateways({ discovery: { checkNotebook: async () => answer } });
    const result = await adapter.call(
      'check_notebook',
      { notebook: '01JBQ2X00000000000000000V1' },
      caller,
    );
    expect(result.isError).toBe(false);
    expect(JSON.parse(result.content[0]?.text ?? '')).toEqual({
      pending: answer.pending,
      orphans: [],
      unshownFiles: [],
      openUploads: [],
      notices: [],
      noticesRead: { notes: 0, of: 0, complete: true },
      staleContext: [],
    });
  });

  it('says what is still on its way: an upload left open, a file shown nowhere (#253, #469)', async () => {
    const note = {
      noteId: '01JBQ2X00000000000000000N2',
      name: 'Ata',
      folderId: '01JBQ2X00000000000000000F1',
    };
    const adapter = gateways({
      discovery: {
        checkNotebook: async () => ({
          pending: [
            { target: 'quadro.jpg', from: [note], likelyMeant: null },
            { target: 'foto.png', from: [note], likelyMeant: null },
            { target: 'Próxima reunião', from: [note], likelyMeant: null },
          ],
          orphans: [],
          unshownFiles: ['figura-original.jpg'],
        }),
      },
      knowledge: {
        listFileUploads: async () => [
          {
            transferId: '01JBQ2X00000000000000000P1',
            kind: 'agent',
            status: 'running',
            notebookId: '01JBQ2X00000000000000000V1',
            notebookName: 'Atas',
            requestedAt: '2026-09-27T10:00:00.000Z',
            finishedAt: null,
            done: 0,
            total: 1,
            bytes: 5000,
            failure: null,
            fileName: 'foto.png',
            upload: {
              mimeType: 'image/png',
              purpose: 'A foto',
              platform: 'Claude',
              sha256: 'a'.repeat(64),
              partSize: 8388608,
              partCount: 1,
              received: [],
              lastPartAt: null,
            },
          },
        ],
      },
    });
    const result = await adapter.call(
      'check_notebook',
      { notebook: '01JBQ2X00000000000000000V1' },
      caller,
    );
    const answer = JSON.parse(result.content[0]?.text ?? '') as {
      pending: Array<{ target: string; waitingFor?: string }>;
      unshownFiles: string[];
      openUploads: Array<{ kind: string; name: string; openedBy: string | null }>;
    };
    expect(answer.pending.map((each) => each.target)).toEqual([
      'quadro.jpg',
      'foto.png',
      'Próxima reunião',
    ]);
    // Nothing waits on the person any more (#469): no pending link says it does.
    expect(answer.pending.some((each) => 'waitingFor' in each)).toBe(false);
    expect(answer.unshownFiles).toEqual(['figura-original.jpg']);
    expect(answer.openUploads.map((each) => [each.kind, each.name, each.openedBy])).toEqual([
      ['upload', 'foto.png', 'Claude'],
    ]);
  });

  it('has no request_file any more, and its call is refused as a tool it does not serve (#469)', async () => {
    expect(TOOL_CATALOG.some((tool) => tool.name === 'request_file')).toBe(false);
    const refused = await gateways().call(
      'request_file',
      { notebook: '01JBQ2X00000000000000000V1', name: 'quadro.jpg' },
      caller,
    );
    expect(refused.isError).toBe(true);
  });

  it('throws an upload away when asked to (#253)', async () => {
    const discarded: string[] = [];
    const adapter = gateways({
      knowledge: {
        discardFileUpload: async (_caller: unknown, upload: string) => {
          discarded.push(upload);
        },
      },
    });
    const result = await adapter.call(
      'discard_file_upload',
      { upload: '01JBQ2X00000000000000000P1' },
      caller,
    );
    expect(result.isError).toBe(false);
    expect(discarded).toEqual(['01JBQ2X00000000000000000P1']);
  });

  it('reads an identifier in either case, and passes it on in its canonical form (#247)', async () => {
    const asked: string[] = [];
    const adapter = gateways({
      knowledge: {
        readNote: async (_caller: unknown, notebookId: string, noteId: string) => {
          asked.push(notebookId, noteId);
          return { noteId, name: 'Nota', content: '', revision: 'r1', updatedAt: '' };
        },
      },
      discovery: {
        checkNotebook: async (_caller: unknown, notebookId: string) => {
          asked.push(notebookId);
          return { pending: [], orphans: [] };
        },
        noteLinks: async () => [],
      },
    });
    const notebook = '01jbq2x00000000000000000v1';
    const note = '01jbq2x00000000000000000n1';
    await adapter.call('read_note', { notebook, note }, caller);
    await adapter.call('check_notebook', { notebook }, caller);
    expect(asked).toEqual([
      '01JBQ2X00000000000000000V1',
      '01JBQ2X00000000000000000N1',
      '01JBQ2X00000000000000000V1',
    ]);
  });

  it('refuses an argument that is not an identifier the same way in every tool (#248)', async () => {
    let reached = false;
    const adapter = gateways({
      discovery: {
        checkNotebook: async () => {
          reached = true;
          return { pending: [], orphans: [] };
        },
      },
    });
    for (const [tool, args] of [
      ['check_notebook', { notebook: 'abc' }],
      ['get_notebook_context', { notebook: 'abc' }],
      ['list_files', { notebook: 'abc' }],
      ['read_note', { notebook: '01JBQ2X00000000000000000V1', note: 'abc' }],
      ['file_upload_status', { upload: 'abc' }],
    ] as const) {
      const result = await adapter.call(tool, args, caller);
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toMatch(/^VALIDATION: .* is not an identifier: "abc"/);
    }
    expect(reached).toBe(false);
  });

  it('says something useful when the connector reaches no notebook', async () => {
    const adapter = gateways({ knowledge: { listNotebooks: async () => [] } });
    const result = await adapter.call('list_notebooks', {}, caller);
    expect(result.isError).toBe(false);
    expect(result.content[0]?.text).toContain('reaches no notebook yet');
  });
});

describe('The MCP transport', () => {
  const token: VerifiedAgentToken = {
    sub: 'user-1',
    clientId: 'https://claude.ai/mcp',
    subscriptionId: '01JBQ2X0000000000000000000',
    payload: {},
  };

  it('lists the catalog on tools/list', async () => {
    const response = await handleMcpRequest(
      { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      token,
      gateways(),
    );
    expect(response).not.toBeNull();
    const tools = (response as { result: { tools: unknown[] } }).result.tools;
    expect(tools).toHaveLength(TOOL_CATALOG.length);
  });

  it('refuses a tool call from a token with no subscription', async () => {
    const unbound: VerifiedAgentToken = { sub: 'user-1', clientId: 'x', payload: {} };
    const response = await handleMcpRequest(
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_notebooks' } },
      unbound,
      gateways(),
    );
    const result = (response as { result: { isError: boolean; content: Array<{ text: string }> } })
      .result;
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('not bound to a subscription');
  });

  it('announces the version of the service manifest on the handshake, never a literal', async () => {
    const response = await handleMcpRequest(
      { jsonrpc: '2.0', id: 1, method: 'initialize' },
      token,
      gateways(),
    );
    const { serverInfo } = (
      response as { result: { serverInfo: { name: string; version: string } } }
    ).result;
    expect(serverInfo.name).toBe('memorysmith-mcp');
    // Compared against the manifest, not against a number written here: a
    // literal in the test would have to be edited on every release, which is
    // the very failure this fixes.
    expect(serverInfo.version).toBe(pkg.version);
  });

  async function initialize(
    params: Record<string, unknown> = {},
    deployment?: Deployment,
    siteOrigin?: string,
  ) {
    const response = await handleMcpRequest(
      { jsonrpc: '2.0', id: 1, method: 'initialize', params },
      token,
      gateways(),
      '',
      deployment,
      siteOrigin,
    );
    return (
      response as {
        result: {
          protocolVersion: string;
          serverInfo: {
            name: string;
            title: string;
            version: string;
            description: string;
            icons?: Array<{ src: string; mimeType: string; sizes: string[] }>;
            websiteUrl?: string;
          };
        };
      }
    ).result;
  }

  it('says who it is: a title, a description, PNG icons and the website of its site', async () => {
    const { serverInfo } = await initialize({}, undefined, 'https://memorysmith.app');
    expect(serverInfo.title).toBe('MemorySmith.app');
    expect(serverInfo.description).toBe(
      'Structured knowledge we build and keep with the AI assistants we already use every day.',
    );
    expect(serverInfo.websiteUrl).toBe('https://memorysmith.app');
    // PNG is what a client that renders icons must accept, served by the site.
    expect(serverInfo.icons).toEqual([
      { src: 'https://memorysmith.app/symbol-48.png', mimeType: 'image/png', sizes: ['48x48'] },
      { src: 'https://memorysmith.app/symbol-192.png', mimeType: 'image/png', sizes: ['192x192'] },
    ]);
  });

  it('names the environment in the title outside production, and its icons come from its own site', async () => {
    const staging: Deployment = {
      environment: 'staging',
      version: '0.9.0-rc.1+a1b2c3d',
      commit: 'a1b2c3d',
    };
    const { serverInfo } = await initialize({}, staging, 'https://stg.memorysmith.app');
    expect(serverInfo.title).toBe('MemorySmith.app (staging)');
    expect(serverInfo.version).toBe('0.9.0-rc.1+a1b2c3d');
    expect(
      serverInfo.icons?.every((icon) => icon.src.startsWith('https://stg.memorysmith.app/')),
    ).toBe(true);
  });

  it('declares no icon and no website when it does not know its site', async () => {
    const { serverInfo } = await initialize();
    expect(serverInfo).not.toHaveProperty('icons');
    expect(serverInfo).not.toHaveProperty('websiteUrl');
  });

  it('answers in the revision a client asks for when it speaks it, and in the newest otherwise', async () => {
    expect((await initialize({ protocolVersion: '2025-11-25' })).protocolVersion).toBe(
      '2025-11-25',
    );
    // A client that still asks for the older revision is not told a newer one
    // it may disconnect from.
    expect((await initialize({ protocolVersion: '2025-06-18' })).protocolVersion).toBe(
      '2025-06-18',
    );
    expect((await initialize({ protocolVersion: '2024-11-05' })).protocolVersion).toBe(
      '2025-11-25',
    );
    expect((await initialize()).protocolVersion).toBe('2025-11-25');
  });

  it('answers notifications with no body', async () => {
    const response = await handleMcpRequest(
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      token,
      gateways(),
    );
    expect(response).toBeNull();
  });
});

describe('skills: the method, indexed by whoami', () => {
  it('indexes every registered skill, derived from the registry', async () => {
    const result = await gateways().call('whoami', {}, caller);
    const help = result.content[0]?.text ?? '';

    // Derived, not transcribed: every skill in the registry shows up with the
    // task it teaches, and nothing else can (RN-AGT-018).
    for (const skill of SKILLS) {
      expect(help).toContain(skill.name);
      expect(help).toContain(skill.task);
    }
    expect(help).toContain('get_skill');
  });

  it('serves the body of a skill by name', async () => {
    const result = await gateways().call('get_skill', { name: 'design-notebook' }, caller);

    expect(result.isError).toBe(false);
    expect(result.content[0]?.text).toBe(skillNamed('design-notebook')?.body);
  });

  it('teaches the practices a notebook is built with, each as the product implements it', () => {
    const body = skillNamed('design-notebook')?.body ?? '';

    for (const section of [
      '## The guidance',
      '## Short notes, one concept each',
      '## Folders and subfolders',
      '## Properties and tags',
      '## Maps of content',
      '## Templates',
      '## Formatting that earns its place',
    ]) {
      expect(body).toContain(section);
    }
    // The two mistakes the skill was first written for, stated positively: a
    // guidance opening with the heading the Notebook Context already prints,
    // and a folder that receives notes with no template.
    expect(body).toContain('Open with the paragraph that says what the notebook is');
    // Said both ways, since a smaller model read it as "the paragraph after the
    // title" (#314), and again in the order of the work.
    expect(body).toContain('and never with a\n  heading.**');
    expect(body).toContain('whose first line\n   is its first paragraph, never a heading');
    expect(body).toContain('Every folder that receives notes has its own template');
    expect(body).toContain('Open the template with the frontmatter block');
    expect(body).toContain('headings from `#`');
    // What the product does, where a practice could promise more than that.
    expect(body).toContain('a subfolder too');
    expect(body).toContain('reorder_folder');
    expect(body).toContain('`tags: [contracts, procurement]`');
    expect(body).toContain('`convert-inline-tags`');
    // What six agents writing one notebook showed the skill had to teach (#132):
    // the three parts of a description, subfolders created with their first
    // note, names without the kind of the folder, maps kept as notes arrive,
    // and records that multiply numbered by the folder.
    expect(body).toContain('the question its notes');
    expect(body).toContain('Create a subfolder when its first note arrives');
    expect(body).toContain('the folder says what kind of note it is');
    expect(body).toContain('Add the line of a map with the note it points at');
    expect(body).toContain('`next_number`');
    expect(body).toContain('`[[EV-00042|reads only the name key]]`');
    // And no interview. With material in the conversation the agent builds
    // from it and says so; without it, it proposes and the person confirms
    // (#252): Claude and ChatGPT read the old sentence in opposite ways.
    expect(body).not.toContain('samples');
    expect(body).toContain('build the notebook from it without\nasking first');
    expect(body).toContain('confirm it before creating anything');
  });

  it('says when a notebook uses each form the page draws, keyed by the specification', () => {
    const body = skillNamed('design-notebook')?.body ?? '';
    const drawn = RECOGNISED_NOTATION.filter((entry) => entry.reader === 'reading-surface').map(
      (entry) => entry.id,
    );
    const taught = Object.keys(FORMATTING_USES);

    // Every form the page draws is taught here or left to write-notes, never
    // both, and nothing is keyed by a form the specification no longer has.
    expect([...taught, ...FORMATTING_LEFT_TO_WRITE_NOTES].sort()).toEqual([...drawn].sort());
    for (const id of taught) expect(FORMATTING_LEFT_TO_WRITE_NOTES.has(id)).toBe(false);
    for (const use of Object.values(FORMATTING_USES)) expect(body).toContain(use);
    // The syntax comes from the specification, and not from this file.
    const mermaid = RECOGNISED_NOTATION.find((entry) => entry.id === 'mermaid');
    expect(body).toContain(mermaid?.syntax ?? 'mermaid');
  });

  it('leaves the numbers of the headings and the contents to the style, and the notes written before to the person (#536)', () => {
    const notes = skillNamed('write-notes')?.body ?? '';
    expect(notes).toContain(
      'Never number a heading by hand, and never write a contents as a list.',
    );
    expect(notes).toContain('`set_style` (`numbering`, `contents`)');
    expect(notes).toContain('a contents\nin one note is a `contents` block');
    expect(notes).toContain('never strip those numbers\non your own');
    expect(notes).toContain('remove them only when the person\nasks');
    const design = skillNamed('design-notebook')?.body ?? '';
    expect(design).toContain('whether the headings are numbered');
    expect(design).toContain(
      'Never write numbers into the headings of a guidance or a\n  template',
    );
    expect(design).toContain('with no number of yours: numbering them is the style');
  });

  it('teaches the captions of figures, listings and equations, written with their keyword and no number (#564)', () => {
    const notes = skillNamed('write-notes')?.body ?? '';
    for (const keyword of ['`Table:`', '`Figure:`', '`Listing:`', '`Equation:`']) {
      expect(notes).toContain(keyword);
    }
    expect(notes).toContain('never `Figure 3 —` or any number');
    expect(notes).toContain('lists `listings` and `equations`');
    for (const id of ['figure-caption', 'listing-caption', 'equation-caption']) {
      expect(FORMATTING_USES[id]).toContain('write the keyword, never a number');
    }
    const design = skillNamed('design-notebook')?.body ?? '';
    expect(design).toContain('headings, figures, tables, listings, equations and\n  attachments');
  });

  it('builds the notation skill from the declaration, never beside it', async () => {
    const body = skillNamed('write-notes')?.body ?? '';

    // Every declared form and its effect are in the text. Discovery tests the
    // same declaration against its extractors, so a notation that stops being
    // read stops being taught (RN-AGT-017).
    for (const entry of RECOGNISED_NOTATION) {
      expect(body).toContain(entry.syntax);
      expect(body).toContain(entry.effect);
    }
  });

  it('teaches what the product deliberately does not read', () => {
    const body = skillNamed('write-notes')?.body ?? '';

    // The half an agent gets wrong is not the notation it mistyped, it is the
    // one it believed in, so the list of what does nothing is part of the
    // skill and not an appendix.
    //
    // It was read off `recognised: false` until specification v0.4.0 stopped
    // carrying the field, and the assertion below is why that mattered: the
    // list went empty and this test said so instead of passing on nothing.
    expect(DECLARED_SILENCE.length).toBeGreaterThan(0);
    for (const entry of DECLARED_SILENCE) {
      expect(body).toContain(entry.syntax);
      expect(body).toContain(entry.effect);
    }
  });

  it('teaches the closing rule, which answers every form it does not list', () => {
    const body = skillNamed('write-notes')?.body ?? '';

    // §8 of the profile: a form outside the table may still be drawn, never
    // carries meaning, and never supports a conformance claim. It is the one
    // sentence that answers "I wrote something and got nothing" for every
    // undescribed form at once, which is why the profile traded a catalogue
    // for it in v0.4.0 and why the skill states it rather than a list.
    expect(body).toContain('is not part of the notation');
    expect(body).toContain('never carries meaning');
  });

  it('teaches when a source is a link, when it earns a note, and when it is embedded', () => {
    // #133: a notebook that cited every excerpt with a note of its own spent
    // 693 of its 811 notes on evidence a link would have carried.
    const body = skillNamed('write-notes')?.body ?? '';
    expect(body).toContain('## Citing a source');
    expect(body).toContain('A source with an address of its own is cited where it is used');
    expect(body).toContain('A source earns a note of its own');
    expect(body).toContain('A passage many notes cite is embedded, not copied');
    expect(body).toContain('![[Load test of 2026-09-15#^p95]]');
  });

  it('says what nesting one form in another costs, and leaves the choice to the agent', () => {
    // #259: agents put tables in callouts and long code in cells. Both are
    // valid and both render; the skill helps decide, and forbids neither.
    // #310: what read as a table squeezed into a callout was a callout title
    // drawn as columns (#296), so the skill no longer warns against the table.
    const body = skillNamed('write-notes')?.body ?? '';
    expect(body).toContain('## Putting one form inside another');
    expect(body).toContain('A table inside a callout.');
    expect(body).toContain('It is drawn as any table is');
    expect(body).not.toContain('dilutes');
    expect(body).toContain('Code inside a table cell.');
    expect(body).toContain('the block goes after the table');
    expect(body).toContain('It is your call');
  });

  it('teaches the title of a callout: a few words, and the rule in the body (#310)', () => {
    const body = skillNamed('write-notes')?.body ?? '';
    expect(body).toContain('## The title of a callout');
    expect(body).toContain('> [!rule] A means, not an end\n> The software is **a means**');
    expect(body).toContain('a callout whose title is a whole sentence');
    expect(body).not.toContain('the rules of a table inside a callout');
  });

  it('names each source of the notation, and survives one without a version', () => {
    const body = skillNamed('write-notes')?.body ?? '';

    // Obsidian is credited without a version because it publishes
    // documentation and not a specification. Reading `version` as required is
    // how the skill served `Obsidian undefined`.
    for (const source of MARKDOWN_SPEC_SOURCES) {
      expect(body).toContain(source.name);
      expect(body).toContain(source.url);
    }
    expect(body).not.toContain('undefined');
  });
  it('answers an unknown skill with the ones that exist, not with a bare refusal', async () => {
    const result = await gateways().call('get_skill', { name: 'no-such-skill' }, caller);

    expect(result.isError).toBe(true);
    const text = result.content[0]?.text ?? '';
    expect(text).toContain('NOT_FOUND');
    expect(text).toContain('design-notebook');
  });

  it('refuses a call with no name, saying which argument is missing', async () => {
    const result = await gateways().call('get_skill', {}, caller);

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('name');
  });
});

describe('the connector hands over the Markdown the author wrote (RN-AGT-015)', () => {
  it('never expands an embed: read_note returns the notation verbatim', async () => {
    const body = 'The rule in full:\n\n![[Lei 14.133#Article 75]]\n';
    const adapter = gateways({
      knowledge: {
        readNote: async () => ({
          noteId: '01JBQ2X00000000000000000N1',
          name: 'Direct contracting',
          content: body,
          revision: 'v3',
          updatedAt: '2026-03-20T10:00:00.000Z',
        }),
      },
    });

    const result = await adapter.call(
      'read_note',
      { notebook: '01JBQ2X00000000000000000V1', note: '01JBQ2X00000000000000000N1' },
      caller,
    );
    const text = result.content[0]?.text ?? '';

    // The agent that wants the target reads the target. Expanding here would
    // hand it content it never asked for, and hide whose words those are.
    expect(text).toContain('![[Lei 14.133#Article 75]]');
  });
});

describe('writing guidance and template carries the revision (RN-KNW-034)', () => {
  it('refuses set_guidance with no baseRevision, and says what is missing', async () => {
    const result = await gateways().call(
      'set_guidance',
      { notebook: '01JBQ2X00000000000000000V1', content: '# New' },
      caller,
    );

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('baseRevision');
  });

  it('accepts an explicit null, which is what an empty slot asserts', async () => {
    const result = await gateways().call(
      'set_guidance',
      { notebook: '01JBQ2X00000000000000000V1', content: '# New', baseRevision: null },
      caller,
    );

    // Null is not the absence of the argument: it is a claim about the state,
    // and the server checks it like any other revision.
    expect(result.isError).toBe(false);
  });

  it('refuses set_template with no baseRevision', async () => {
    const result = await gateways().call(
      'set_template',
      {
        notebook: '01JBQ2X00000000000000000V1',
        folder: '01JBQ2X00000000000000000F1',
        content: '# T',
      },
      caller,
    );

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('baseRevision');
  });

  it('reads the guidance with the revision a write has to echo back', async () => {
    const result = await gateways({
      knowledge: {
        guidance: async () => ({ content: '# Proposito', revision: 'v7' }),
      },
    }).call('get_guidance', { notebook: '01JBQ2X00000000000000000V1' }, caller);

    expect(result.isError).toBe(false);
    expect(result.content[0]?.text).toContain('v7');
  });

  it('reads the template with the revision a write has to echo back', async () => {
    const result = await gateways().call(
      'get_template',
      { notebook: '01JBQ2X00000000000000000V1', folder: '01JBQ2X00000000000000000F1' },
      caller,
    );

    // The same shape get_guidance answers: without the revision, replacing a
    // Template that exists had no path that succeeded.
    expect(result.isError).toBe(false);
    expect(JSON.parse(result.content[0]?.text ?? '')).toEqual({
      content: '# Modelo\n\n## Vigencia',
      revision: 'v5',
    });
  });

  it('answers the revision each write produced, so the next one needs no read', async () => {
    const guidance = await gateways().call(
      'set_guidance',
      { notebook: '01JBQ2X00000000000000000V1', content: '# New', baseRevision: null },
      caller,
    );
    const template = await gateways().call(
      'set_template',
      {
        notebook: '01JBQ2X00000000000000000V1',
        folder: '01JBQ2X00000000000000000F1',
        content: '# T',
        baseRevision: null,
      },
      caller,
    );

    expect(JSON.parse(guidance.content[0]?.text ?? '')).toEqual({
      revision: '01JBQ2X00000000000000000V2',
    });
    expect(JSON.parse(template.content[0]?.text ?? '')).toEqual({ revision: 'v6' });
  });

  it('says what to do when the notebook has no guidance yet', async () => {
    const result = await gateways({ knowledge: { guidance: async () => null } }).call(
      'get_guidance',
      { notebook: '01JBQ2X00000000000000000V1' },
      caller,
    );

    expect(result.content[0]?.text).toContain('baseRevision: null');
  });
});

/**
 * An agent connected to staging writes exactly as it would in production, and
 * nothing in a notebook tells the two apart, so the connector says it
 * (RN-AGT-026). In production it says nothing.
 */
describe('the connector declares where it runs, outside production', () => {
  const token: VerifiedAgentToken = {
    sub: 'user-1',
    clientId: 'proxy-client',
    subscriptionId: '01JBQ2X0000000000000000000',
    payload: {},
  };
  const staging = {
    environment: 'staging',
    version: '0.6.0-rc.12+a1b2c3d',
    commit: 'a1b2c3d',
  } as const;

  async function handshake(deployment?: typeof staging) {
    const response = await handleMcpRequest(
      { jsonrpc: '2.0', id: 1, method: 'initialize' },
      token,
      gateways(),
      '',
      deployment,
    );
    return (
      response as {
        result: { serverInfo: { version: string }; instructions?: string };
      }
    ).result;
  }

  it('announces the version it runs, and says that what is written there is disposable', async () => {
    const result = await handshake(staging);
    expect(result.serverInfo.version).toBe('0.6.0-rc.12+a1b2c3d');
    expect(result.instructions).toContain('staging');
    expect(result.instructions).toContain('0.6.0-rc.12+a1b2c3d');
    expect(result.instructions).toContain('disposable');
    // Before anything else the instructions say, the skills included.
    expect(result.instructions?.startsWith('This is the staging environment')).toBe(true);
  });

  it('opens whoami with the environment and the version', async () => {
    const adapter = new McpToolAdapter(
      {
        access: { connector: async () => null },
        knowledge: { listNotebooks: async () => [] },
        discovery: {},
        audit: {},
      } as never,
      staging,
    );
    const answer = (await adapter.call('whoami', {}, caller)).content[0]?.text ?? '';
    expect(answer.startsWith('## Where this is')).toBe(true);
    expect(answer).toContain('0.6.0-rc.12+a1b2c3d');
  });

  it('says none of it in production', async () => {
    const result = await handshake();
    // The instructions are sent in production too, for the skills, and never
    // with a word about the environment.
    expect(result.instructions).not.toContain('environment of MemorySmith');
    expect(result.instructions).not.toContain('disposable');
    const answer = (await gateways().call('whoami', {}, caller)).content[0]?.text ?? '';
    expect(answer).not.toContain('## Where this is');
  });
});

/**
 * The path an agent actually takes passes through the method of its task
 * (RN-AGT-028). A round of agents against staging measured why: the ones that
 * read the skill of their task wrote the notebook the method describes, and the
 * ones that went from list_notebooks to a write never saw a skill.
 */
describe('the path an agent takes passes through the method of its task', () => {
  const token: VerifiedAgentToken = {
    sub: 'user-1',
    clientId: 'proxy-client',
    subscriptionId: '01JBQ2X0000000000000000000',
    payload: {},
  };
  const staging: Deployment = {
    environment: 'staging',
    version: '0.6.0-rc.12+a1b2c3d',
    commit: 'a1b2c3d',
  };

  async function instructions(deployment?: Deployment): Promise<string> {
    const response = await handleMcpRequest(
      { jsonrpc: '2.0', id: 1, method: 'initialize' },
      token,
      gateways(),
      '',
      deployment,
    );
    return (response as { result: { instructions?: string } }).result.instructions ?? '';
  }

  const description = (name: string): string =>
    TOOL_CATALOG.find((tool) => tool.name === name)?.description ?? '';

  it('sends the agent to whoami and indexes every skill in the handshake, in any environment', async () => {
    for (const text of [await instructions(), await instructions(staging)]) {
      expect(text).toContain('`whoami` before any other tool');
      expect(text).toContain('get_skill');
      expect(text).toMatch(/BEFORE you start/);
      for (const skill of SKILLS) {
        expect(text).toContain(skill.name);
        expect(text).toContain(skill.task);
      }
    }
  });

  it('prints one index in the handshake and in whoami, so the two cannot disagree', async () => {
    const help = (await gateways().call('whoami', {}, caller)).content[0]?.text ?? '';
    const handshake = await instructions();
    for (const line of skillIndex()) {
      expect(help).toContain(line);
      expect(handshake).toContain(line);
    }
    // The heading agent-eval reads the index under.
    expect(help).toContain('## Skills');
  });

  it('no longer calls list_notebooks the place to start, and sends the agent to whoami', () => {
    expect(description('list_notebooks')).not.toContain('Start here');
    expect(description('list_notebooks')).toContain('Call whoami before it');
    expect(description('whoami')).toContain('before any other tool');
  });

  it('asks for the method before a notebook is created, and says when to confirm the structure (#252)', () => {
    const create = description('create_notebook');
    expect(create).toContain(`\`${DESIGN_NOTEBOOK_SKILL}\``);
    expect(create).toContain('Build it from the material the person brought');
    expect(create).toContain('propose a structure and confirm it first when there is none');
    expect(create).not.toContain('samples');
    expect(create.indexOf('BEFORE calling it')).toBeLessThan(create.indexOf('set_guidance'));
  });

  it('cites no skill the registry does not have', async () => {
    const empty = gateways({ knowledge: { listNotebooks: async () => [] } });
    const served = [
      ...TOOL_CATALOG.map((tool) => tool.description),
      (await empty.call('whoami', {}, caller)).content[0]?.text ?? '',
      (await empty.call('list_notebooks', {}, caller)).content[0]?.text ?? '',
      await instructions(),
    ].join('\n');
    // A skill is the one thing served in backticks with a hyphen in its name.
    // The access names of a share are values an answer carries, not skills,
    // and so is the name of the system table (#517), and the result of a Work
    // session given up (#577).
    const values = new Set(['content-editor', 'notebook-editor', 'system-notes', 'given-up']);
    const cited = [...served.matchAll(/`([a-z0-9]+(?:-[a-z0-9]+)+)`/g)]
      .map((match) => match[1])
      .filter((name) => !values.has(name ?? ''));

    expect(cited.length).toBeGreaterThan(0);
    for (const name of cited) expect(skillNamed(name ?? '')).toBeDefined();
  });

  it('tells an account with no notebook that the connector can create one', async () => {
    const empty = gateways({ knowledge: { listNotebooks: async () => [] } });
    for (const tool of ['whoami', 'list_notebooks']) {
      const answer = (await empty.call(tool, {}, caller)).content[0]?.text ?? '';
      expect(answer).toContain('create_notebook');
      expect(answer).toContain(DESIGN_NOTEBOOK_SKILL);
      expect(answer).toContain('EDITOR');
      expect(answer).not.toMatch(/ask the owner/i);
      expect(answer).not.toContain('Nothing below will return content');
      expect(answer).not.toContain('samples');
      expect(answer).toContain('build from what they brought');
    }
  });

  it('asks for the person before a guidance that exists is replaced', () => {
    expect(description('set_guidance')).toContain('confirm with the person before replacing it');
  });

  it('says a template opens with the block that carries name:', () => {
    const template = description('set_template');
    expect(template).toContain('`name:`');
    expect(template).toContain('`---`');
    expect(template).toContain('headings from `#`');
  });

  it('answers a write that leaves a note with no name with a notice beside the null', async () => {
    const unnamed = {
      noteId: '01JBQ2X00000000000000000N2',
      name: null,
      content: 'name: Nova\n\nNo block opens this note.',
      revision: '01JBQ2X00000000000000000V1',
      updatedAt: '2026-03-21T10:00:00.000Z',
    };
    const adapter = gateways({
      knowledge: { createNote: async () => unnamed, updateNote: async () => unnamed },
    });

    const answers = [
      await adapter.call(
        'create_note',
        {
          notebook: '01JBQ2X00000000000000000V1',
          folder: '01JBQ2X00000000000000000F1',
          content: unnamed.content,
        },
        caller,
      ),
      await adapter.call(
        'update_note',
        {
          notebook: '01JBQ2X00000000000000000V1',
          note: '01JBQ2X00000000000000000N2',
          content: unnamed.content,
          baseRevision: 'v0',
        },
        caller,
      ),
    ];

    for (const answer of answers) {
      expect(answer.isError).toBe(false);
      // One JSON document, which a client reading the answer as JSON still parses.
      expect(answer.content).toHaveLength(1);
      const parsed = JSON.parse(answer.content[0]?.text ?? '') as Record<string, unknown>;
      expect(Object.keys(parsed)[0]).toBe('notice');
      expect(parsed['notice']).toBe(UNNAMED_NOTE_NOTICE);
      expect(parsed['name']).toBeNull();
      expect(parsed['revision']).toBe('01JBQ2X00000000000000000V1');
    }
  });

  it('says nothing more about a note that has a name', async () => {
    const answer = await gateways().call(
      'create_note',
      {
        notebook: '01JBQ2X00000000000000000V1',
        folder: '01JBQ2X00000000000000000F1',
        content: '---\nname: Nova\n---',
      },
      caller,
    );
    expect(JSON.parse(answer.content[0]?.text ?? '')).not.toHaveProperty('notice');
  });
});

describe('a folder orders its notes by hand or by name (#262, RN-AGT-048)', () => {
  const folder = (noteOrder: string) => ({
    folderId: '01JBQ2X00000000000000000F1',
    parentFolderId: null,
    name: 'Atas',
    slug: 'atas',
    description: 'Uma ata por reunião.',
    position: 'a0',
    noteOrder,
  });

  it('creates a folder ordered by name when asked, and by hand when not', async () => {
    const asked: Array<string | undefined> = [];
    const adapter = gateways({
      knowledge: {
        createFolder: async (_caller: unknown, input: { noteOrder?: string }) => {
          asked.push(input.noteOrder);
          return folder(input.noteOrder ?? 'manual');
        },
      },
    });
    const base = {
      notebook: '01JBQ2X00000000000000000V1',
      name: 'Atas',
      description: 'Uma ata por reunião.',
    };
    await adapter.call('create_folder', { ...base, noteOrder: 'alphabetical' }, caller);
    await adapter.call('create_folder', base, caller);
    expect(asked).toEqual(['alphabetical', undefined]);
  });

  it('sets the order of a folder and answers the folder as it now is', async () => {
    const asked: string[] = [];
    const adapter = gateways({
      knowledge: {
        setNoteOrder: async (_caller: unknown, input: { folderId: string; noteOrder: string }) => {
          asked.push(`${input.folderId}:${input.noteOrder}`);
          return folder(input.noteOrder);
        },
      },
    });
    const result = await adapter.call(
      'set_note_order',
      {
        notebook: '01JBQ2X00000000000000000V1',
        folder: '01JBQ2X00000000000000000F1',
        noteOrder: 'alphabetical',
      },
      caller,
    );
    expect(result.isError).toBe(false);
    expect(asked).toEqual(['01JBQ2X00000000000000000F1:alphabetical']);
    expect(JSON.parse(result.content[0]?.text ?? '{}')).toMatchObject({
      noteOrder: 'alphabetical',
    });
  });

  it('refuses an order that is neither of the two, saying which they are', async () => {
    const result = await gateways().call(
      'set_note_order',
      {
        notebook: '01JBQ2X00000000000000000V1',
        folder: '01JBQ2X00000000000000000F1',
        noteOrder: 'by-date',
      },
      caller,
    );
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('"manual" or "alphabetical"');
  });

  it('teaches, while designing a notebook, which folders order their notes by name', () => {
    const body = skillNamed('design-notebook')?.body ?? '';
    expect(body).toContain('Each folder says how its notes are ordered.');
    expect(body).toContain('noteOrder: alphabetical');
    expect(body).toContain('set_note_order');
  });

  it('tells the agent where a note goes in a folder ordered by name, and that it is not moved', () => {
    const describe = (name: string) => TOOL_CATALOG.find((tool) => tool.name === name)?.description;
    expect(describe('reorder_note')).toContain('orders its notes by name refuses it');
    expect(describe('create_note')).toContain('appears by its name');
    expect(describe('list_notes')).toContain('lists them by name');
    expect(describe('set_note_order')).toContain('Ata 2 comes before Ata 10');
  });
});

describe('the connector orders what it writes (RN-AGT-029)', () => {
  it('passes the anchor of a creation, and none when there is none', async () => {
    const seen: Array<Record<string, unknown>> = [];
    const record =
      (answer: unknown) =>
      async (_caller: unknown, input: Record<string, unknown>): Promise<unknown> => {
        seen.push(input);
        return answer;
      };
    const adapter = gateways({
      knowledge: {
        createFolder: record({
          folderId: 'f3',
          parentFolderId: null,
          name: 'Glossário',
          slug: 'glossario',
          description: 'Termos.',
          position: 'a0V',
        }),
        createNote: record({
          noteId: '01JBQ2X00000000000000000N2',
          name: 'Nova',
          content: '---\nname: Nova\n---',
          revision: '01JBQ2X00000000000000000V1',
          updatedAt: '2026-03-21T10:00:00.000Z',
        }),
      },
    });

    await adapter.call(
      'create_folder',
      {
        notebook: '01JBQ2X00000000000000000V1',
        name: 'Glossário',
        description: 'Termos.',
        after: '01JBQ2X00000000000000000F1',
      },
      caller,
    );
    await adapter.call(
      'create_folder',
      { notebook: '01JBQ2X00000000000000000V1', name: 'Fontes', description: 'De onde vem.' },
      caller,
    );
    await adapter.call(
      'create_note',
      {
        notebook: '01JBQ2X00000000000000000V1',
        folder: '01JBQ2X00000000000000000F1',
        content: '---\nname: Nova\n---',
        after: '01JBQ2X00000000000000000N1',
      },
      caller,
    );

    expect(seen[0]).toMatchObject({ afterFolderId: '01JBQ2X00000000000000000F1' });
    expect(seen[1]).not.toHaveProperty('afterFolderId');
    expect(seen[2]).toMatchObject({ afterNoteId: '01JBQ2X00000000000000000N1' });
  });

  it('asks a reorder where the item goes, and reads null as first', async () => {
    const seen: Array<Record<string, unknown>> = [];
    const record = async (_caller: unknown, input: Record<string, unknown>) => {
      seen.push(input);
      return [];
    };
    const adapter = gateways({ knowledge: { reorderFolder: record, reorderNote: record } });

    const missing = await adapter.call(
      'reorder_folder',
      { notebook: '01JBQ2X00000000000000000V1', folder: '01JBQ2X00000000000000000F2' },
      caller,
    );
    await adapter.call(
      'reorder_folder',
      { notebook: '01JBQ2X00000000000000000V1', folder: '01JBQ2X00000000000000000F2', after: null },
      caller,
    );
    await adapter.call(
      'reorder_note',
      {
        notebook: '01JBQ2X00000000000000000V1',
        note: '01JBQ2X00000000000000000N2',
        after: '01JBQ2X00000000000000000N1',
      },
      caller,
    );

    // A missing anchor is a mistake worth an error, never a default.
    expect(missing.isError).toBe(true);
    expect(missing.content[0]?.text).toContain('"after"');
    expect(seen).toEqual([
      {
        notebookId: '01JBQ2X00000000000000000V1',
        folderId: '01JBQ2X00000000000000000F2',
        afterFolderId: null,
      },
      {
        notebookId: '01JBQ2X00000000000000000V1',
        noteId: '01JBQ2X00000000000000000N2',
        afterNoteId: '01JBQ2X00000000000000000N1',
      },
    ]);
  });

  it('answers the siblings in their new order', async () => {
    const folders = await gateways().call(
      'reorder_folder',
      { notebook: '01JBQ2X00000000000000000V1', folder: '01JBQ2X00000000000000000F2', after: null },
      caller,
    );
    const notes = await gateways().call(
      'reorder_note',
      { notebook: '01JBQ2X00000000000000000V1', note: '01JBQ2X00000000000000000N2', after: null },
      caller,
    );

    const ids = (answer: { content: Array<{ text?: string }> }, key: string) =>
      (JSON.parse(answer.content[0]?.text ?? '') as Array<Record<string, string>>).map(
        (each) => each[key],
      );
    expect(ids(folders, 'folderId')).toEqual([
      '01JBQ2X00000000000000000F2',
      '01JBQ2X00000000000000000F1',
    ]);
    expect(ids(notes, 'noteId')).toEqual([
      '01JBQ2X00000000000000000N2',
      '01JBQ2X00000000000000000N1',
    ]);
  });

  it('issues the next number of a folder as a write that is not idempotent', async () => {
    // RN-AGT-036: a second call issues another number, so a retry is not free.
    const tool = TOOL_CATALOG.find((each) => each.name === 'next_number');
    expect(tool?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
    });
    const answer = await gateways().call(
      'next_number',
      { notebook: '01JBQ2X00000000000000000V1', folder: '01JBQ2X00000000000000000F1' },
      caller,
    );
    expect(JSON.parse(answer.content[0]?.text ?? '')).toEqual({
      folder: '01JBQ2X00000000000000000F1',
      number: 42,
    });
  });

  it('declares both reorders as writes that destroy nothing', () => {
    for (const name of ['reorder_folder', 'reorder_note']) {
      const tool = TOOL_CATALOG.find((each) => each.name === name);
      expect(tool?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    }
  });
});

describe('a note moves to another folder, keeping its history (#265, RN-AGT-049)', () => {
  const moved = {
    noteId: '01JBQ2X00000000000000000N1',
    name: 'Lei 14.133',
    folderId: '01JBQ2X00000000000000000F2',
    folder: ['Achados'],
    position: 'a0',
    revision: 'v3',
    updatedAt: '2026-03-22T10:00:00.000Z',
  };

  it('declares a write that destroys nothing, signed with its optional anchor', () => {
    const tool = TOOL_CATALOG.find((each) => each.name === 'move_note');
    expect(tool?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(tool && toolSignature(tool)).toBe(
      'move_note(notebook, note, folder, after?, context?, session, profile?)',
    );
    // What it keeps, and the one way it must never be done.
    expect(tool?.description).toContain('whole history');
    expect(tool?.description).toContain('a link finds a note by its name');
    expect(tool?.description).toContain('never by creating a copy and deleting the original');
    // A shared notebook refuses it as it refuses every write (RN-AGT-046).
    expect(tool?.description).toContain('FORBIDDEN, naming its owner');
  });

  it('passes the destination and the anchor in their canonical case, and answers the note where it now is', async () => {
    const seen: Array<Record<string, unknown>> = [];
    const adapter = gateways({
      knowledge: {
        moveNote: async (_caller: unknown, input: Record<string, unknown>) => {
          seen.push(input);
          return moved;
        },
      },
    });

    const answer = await adapter.call(
      'move_note',
      {
        notebook: '01jbq2x00000000000000000v1',
        note: '01JBQ2X00000000000000000N1',
        folder: '01jbq2x00000000000000000f2',
        after: '01JBQ2X00000000000000000N3',
      },
      caller,
    );
    await adapter.call(
      'move_note',
      {
        notebook: '01JBQ2X00000000000000000V1',
        note: '01JBQ2X00000000000000000N1',
        folder: '01JBQ2X00000000000000000F2',
      },
      caller,
    );

    expect(answer.isError).toBe(false);
    expect(JSON.parse(answer.content[0]?.text ?? '')).toEqual(moved);
    expect(seen).toEqual([
      {
        notebookId: '01JBQ2X00000000000000000V1',
        noteId: '01JBQ2X00000000000000000N1',
        folderId: '01JBQ2X00000000000000000F2',
        afterNoteId: '01JBQ2X00000000000000000N3',
      },
      {
        notebookId: '01JBQ2X00000000000000000V1',
        noteId: '01JBQ2X00000000000000000N1',
        folderId: '01JBQ2X00000000000000000F2',
      },
    ]);
  });

  it('asks for the destination before anything is moved', async () => {
    const answer = await gateways().call(
      'move_note',
      { notebook: '01JBQ2X00000000000000000V1', note: '01JBQ2X00000000000000000N1' },
      caller,
    );
    expect(answer.isError).toBe(true);
    expect(answer.content[0]?.text).toContain('move_note requires the argument "folder"');
  });

  it('names the note that holds the name in the destination, and says nothing was moved', async () => {
    const adapter = gateways({
      knowledge: {
        moveNote: async () => {
          throw new GatewayError('CONFLICT', 'A note of this folder is already named "Lei"', {
            code: 'ALREADY_EXISTS',
            noteId: '01JBQ2X0000000000000000HLD',
            name: 'Lei',
          });
        },
      },
    });
    const result = await adapter.call(
      'move_note',
      {
        notebook: '01JBQ2X00000000000000000V1',
        note: '01JBQ2X00000000000000000N1',
        folder: '01JBQ2X00000000000000000F2',
      },
      caller,
    );
    const said = result.content[0]?.text ?? '';
    expect(result.isError).toBe(true);
    expect(said).toContain('ALREADY_EXISTS');
    expect(said).toContain('01JBQ2X0000000000000000HLD');
    expect(said).toContain('Nothing was moved');
    // Not the words of a create retried after a lost answer.
    expect(said).not.toContain('retried');
  });

  it('teaches both skills that a note changes folder with move_note, never by create and delete', () => {
    const design = skillNamed('design-notebook')?.body ?? '';
    const write = skillNamed('write-notes')?.body ?? '';
    expect(design).toContain('`move_note`');
    expect(design).toContain('lifecycle by folder');
    expect(write).toContain('## Moving a note to another folder');
    expect(write).toContain('never by `create_note` in the new\nfolder followed by `delete_note`');
  });
});

describe('A file is kept whole, sent in parts (#240, RN-PRT-027, RN-AGT-041)', () => {
  const transfer = (upload: Record<string, unknown>) => ({
    transferId: '01JBQ2X0000000000000000VP1',
    kind: 'agent',
    status: 'running',
    notebookId: '01JBQ2X00000000000000000V1',
    notebookName: 'Atas',
    requestedAt: '2026-09-26T12:00:00.000Z',
    finishedAt: null,
    done: 0,
    total: 3,
    bytes: 20_000_000,
    failure: null,
    fileName: 'quadro.jpg',
    upload: {
      mimeType: 'image/jpeg',
      purpose: 'A foto do quadro, para a ata',
      platform: 'Claude',
      sha256: 'a'.repeat(64),
      partSize: 8_388_608,
      partCount: 3,
      received: [],
      lastPartAt: null,
      ...upload,
    },
  });

  it('answers an address per part by URL, and what to do with them', async () => {
    let sent: Record<string, unknown> | null = null;
    const answer = await gateways({
      knowledge: {
        beginFileUpload: async (_caller: unknown, input: Record<string, unknown>) => {
          sent = input;
          return {
            transfer: transfer({}),
            missing: [1, 2, 3],
            targets: [1, 2, 3].map((part) => ({ part, url: `https://store/p${part}` })),
            expiresAt: '2026-09-26T13:00:00.000Z',
          };
        },
      },
    }).call(
      'begin_file_upload',
      {
        notebook: '01JBQ2X00000000000000000V1',
        name: 'quadro.jpg',
        mimeType: 'image/jpeg',
        size: 20_000_000,
        sha256: 'A'.repeat(64),
        purpose: 'A foto do quadro, para a ata',
      },
      caller,
    );

    expect(answer.isError).toBe(false);
    // The hash travels as the API reads it, whatever case the agent typed.
    expect(sent).toMatchObject({
      notebookId: '01JBQ2X00000000000000000V1',
      sha256: 'a'.repeat(64),
    });
    expect(sent).not.toHaveProperty('transport');
    const body = JSON.parse(answer.content[0]?.text ?? '') as Record<string, unknown>;
    expect(body['targets']).toHaveLength(3);
    // The host the parts go to, which a client that allows hosts one by one
    // has to be told about (#241, #243).
    expect(body['partsHost']).toBe('store');
    expect(body['missing']).toEqual([1, 2, 3]);
    expect(String(body['next'])).toContain('PUT');
  });

  it('has no inline transport any more, and refuses one naming the argument (#468)', async () => {
    expect(TOOL_CATALOG.some((tool) => tool.name === 'send_file_part')).toBe(false);
    const begin = TOOL_CATALOG.find((tool) => tool.name === 'begin_file_upload');
    expect(Object.keys(begin?.inputSchema.properties ?? {})).not.toContain('transport');

    const refused = await gateways().call(
      'begin_file_upload',
      {
        notebook: '01JBQ2X00000000000000000V1',
        name: 'quadro.jpg',
        mimeType: 'image/jpeg',
        size: 20_000,
        sha256: 'a'.repeat(64),
        purpose: 'A foto do quadro',
        transport: 'inline',
      },
      caller,
    );
    expect(refused.isError).toBe(true);
    expect(refused.content[0]?.text ?? '').toContain('transport');
  });

  it('says a large file is still finishing, and the status answers its reference once kept (#480)', async () => {
    const finishing = await gateways({
      knowledge: {
        finishFileUpload: async () => ({
          status: 'finishing' as const,
          upload: '01JBQ2X00000000000000000P1',
        }),
      },
    }).call('finish_file_upload', { upload: '01JBQ2X00000000000000000P1' }, caller);
    const body = JSON.parse(finishing.content[0]?.text ?? '') as Record<string, unknown>;
    expect(body['status']).toBe('finishing');
    expect(String(body['next'])).toContain('file_upload_status');

    const kept = await gateways({
      knowledge: {
        fileUploadStatus: async () => ({
          transfer: transfer({}),
          missing: [],
          targets: [],
          expiresAt: null,
          kept: {
            fileId: '01JBQ2X0000000000000000F01',
            notebookId: '01JBQ2X00000000000000000V1',
            name: 'quadro.jpg',
            bytes: 20_000_000,
          },
        }),
      },
    }).call('file_upload_status', { upload: '01JBQ2X00000000000000000P1' }, caller);
    expect(JSON.parse(kept.content[0]?.text ?? '')).toMatchObject({
      status: 'kept',
      reference: '![[quadro.jpg]]',
    });
  });

  it('answers the reference to write once the file is kept', async () => {
    const answer = await gateways({
      knowledge: {
        finishFileUpload: async () => ({
          fileId: '01JBQ2X0000000000000000F01',
          notebookId: '01JBQ2X00000000000000000V1',
          name: 'quadro.jpg',
          bytes: 20_000_000,
        }),
      },
    }).call('finish_file_upload', { upload: '01JBQ2X00000000000000000P1' }, caller);
    expect(JSON.parse(answer.content[0]?.text ?? '')).toMatchObject({
      reference: '![[quadro.jpg]]',
    });
  });

  /**
   * An SVG as its text (#309): a round of the evaluation kept a 669-byte
   * drawing as 678 bytes, because the agent wrote its base64 by hand.
   */
  it('keeps an SVG from its text, byte for byte, and refuses the text of any other type', async () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg">\n  <text>Cozinha 3,2 × 2,1 m</text>\n</svg>\n';
    let sent: { contentBase64: string } | undefined;
    const tools = gateways({
      knowledge: {
        keepFile: async (_caller: unknown, _notebook: unknown, file: { contentBase64: string }) => {
          sent = file;
          return { name: 'planta.svg', bytes: 1, sha256: 'c'.repeat(64) };
        },
      },
    });
    const base = { notebook: '01JBQ2X00000000000000000V1', name: 'planta.svg' };

    const answer = await tools.call(
      'keep_file',
      { ...base, mimeType: 'image/svg+xml', content: svg },
      caller,
    );
    expect(Buffer.from(sent?.contentBase64 ?? '', 'base64').toString('utf8')).toBe(svg);
    expect(JSON.parse(answer.content[0]?.text ?? '')).toMatchObject({
      reference: '![[planta.svg]]',
    });

    for (const args of [
      { ...base, mimeType: 'image/png', content: 'not text' },
      { ...base, mimeType: 'image/svg+xml', content: svg, contentBase64: 'AAAA' },
      { ...base, mimeType: 'image/svg+xml' },
    ]) {
      const refused = await tools.call('keep_file', args, caller);
      expect(refused.isError).toBe(true);
    }
  });

  it('lists the open uploads with the hash an agent resumes one by', async () => {
    const answer = await gateways({
      knowledge: { listFileUploads: async () => [transfer({ received: [1, 2] })] },
    }).call('list_file_uploads', {}, caller);
    const body = JSON.parse(answer.content[0]?.text ?? '') as {
      uploads: Array<Record<string, unknown>>;
    };
    expect(body.uploads[0]).toMatchObject({
      upload: '01JBQ2X0000000000000000VP1',
      sha256: 'a'.repeat(64),
      received: [1, 2],
      purpose: 'A foto do quadro, para a ata',
    });
  });

  it('teaches the way in a skill the handshake lists, and keep_file points to it', () => {
    const skill = SKILLS.find((each) => each.name === 'keep-files');
    expect(skill?.body).toContain('begin_file_upload');
    expect(skill?.body).toContain('finish_file_upload');
    expect(skill?.body).not.toContain('send_file_part');
    const keep = TOOL_CATALOG.find((each) => each.name === 'keep_file');
    expect(keep?.description).toContain('begin_file_upload');
    expect(keep?.description).toContain('keep-files');
    // An agent that kept a smaller copy in silence (#243, RN-AGT-042): the size
    // or hash the person gives is compared before anything is kept.
    expect(keep?.description).toContain('compare before keeping anything');
    expect(skill?.body).not.toContain('request_file');
    expect(skill?.body).not.toContain('Aguardando você');
    expect(skill?.body).not.toContain('Anexar arquivo');
    // The method of #470: the probe first, and on any other answer no upload.
    expect(skill?.body).toContain(UPLOAD_PROBE.path);
    expect(skill?.body).toContain(UPLOAD_PROBE.body);
    expect(skill?.body).toContain('Open no upload');
    expect(skill?.body).toContain("attach the file\nthemselves from the note's editor");
  });

  it('holds a kept file to the one the person sent by its bytes, and keeps its name (#246)', () => {
    const skill = SKILLS.find((each) => each.name === 'keep-files')?.body ?? '';
    // ChatGPT pointed a note at a thumbnail of 7,500 bytes kept earlier under
    // a similar name, and called a copy reduced to 2048 px the original.
    expect(skill).toContain('is the one the person means only when its\nsize matches');
    expect(skill).toContain('the file you received');
    expect(skill).toContain('Keep a file under the name the person gave it');
    const list = TOOL_CATALOG.find((each) => each.name === 'list_files');
    expect(list?.description).toContain('only when its bytes match');
  });
});

describe('an agent sees how a note is drawn (#260, RN-AGT-050)', () => {
  const NOTEBOOK = '01JBQ2X00000000000000000V1';
  const NOTE = '01JBQ2X00000000000000000N1';
  const FOLDER = '01JBQ2X00000000000000000F1';
  const PREVIEW = '01JBQ2X00000000000000000PV';

  function previewing(answer: unknown) {
    const started: unknown[] = [];
    const adapter = gateways({
      knowledge: {
        startPreview: async (_caller: unknown, input: unknown) => {
          started.push(input);
          return { previewId: PREVIEW };
        },
        getPreview: async () => answer,
      },
    });
    return { adapter, started };
  }

  it('starts drawing a written note or a part of it, and answers the preview at once', async () => {
    const { adapter, started } = previewing(null);
    const answer = await adapter.call(
      'preview_note',
      { notebook: NOTEBOOK.toLowerCase(), note: NOTE.toLowerCase(), part: '#Limites' },
      caller,
    );
    expect(answer.isError).toBe(false);
    expect(started).toEqual([{ notebookId: NOTEBOOK, noteId: NOTE, part: '#Limites' }]);
    expect(JSON.parse(answer.content[0]?.text ?? '')).toMatchObject({
      preview: PREVIEW,
      notebook: NOTEBOOK,
    });
  });

  it('starts drawing a draft in the folder it would be written in', async () => {
    const { adapter, started } = previewing(null);
    await adapter.call(
      'preview_note',
      { notebook: NOTEBOOK, content: '# Draft', folder: FOLDER },
      caller,
    );
    expect(started).toEqual([{ notebookId: NOTEBOOK, content: '# Draft', folderId: FOLDER }]);
  });

  it('draws exactly one of a note and a draft, and a folder only for a draft', async () => {
    const { adapter, started } = previewing(null);
    const both = await adapter.call(
      'preview_note',
      { notebook: NOTEBOOK, note: NOTE, content: '# x' },
      caller,
    );
    const neither = await adapter.call('preview_note', { notebook: NOTEBOOK }, caller);
    const placed = await adapter.call(
      'preview_note',
      { notebook: NOTEBOOK, note: NOTE, folder: FOLDER },
      caller,
    );
    for (const refused of [both, neither, placed]) {
      expect(refused.isError).toBe(true);
      expect(refused.content[0]?.text).toMatch(/^VALIDATION: preview_note takes/);
    }
    const notAnId = await adapter.call('get_preview', { notebook: NOTEBOOK, preview: 'x' }, caller);
    expect(notAnId.content[0]?.text).toContain('"preview" is not an identifier');
    expect(started).toEqual([]);
  });

  it('answers the image and the size it was drawn at', async () => {
    const { adapter } = previewing({
      previewId: PREVIEW,
      status: 'ready',
      image: {
        mimeType: 'image/png',
        base64: 'iVBORw0KGgo=',
        width: 760,
        height: 1240,
        drawnHeight: 1240,
        cut: false,
      },
    });
    const answer = await adapter.call(
      'get_preview',
      { notebook: NOTEBOOK, preview: PREVIEW },
      caller,
    );
    expect(answer).toEqual({
      content: [
        { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' },
        { type: 'text', text: 'Drawn at 760×1240 px.' },
      ],
      isError: false,
    });
  });

  it('says when the image was cut, and how to see the rest', async () => {
    const { adapter } = previewing({
      previewId: PREVIEW,
      status: 'ready',
      image: {
        mimeType: 'image/png',
        base64: 'iVBORw0KGgo=',
        width: 760,
        height: 1600,
        drawnHeight: 4100,
        cut: true,
      },
    });
    const answer = await adapter.call(
      'get_preview',
      { notebook: NOTEBOOK, preview: PREVIEW },
      caller,
    );
    expect(answer.content[1]?.text).toContain('Drawn at 760×4100 px and cut at 1600');
    expect(answer.content[1]?.text).toContain('`#Section`');
  });

  it('says it is still drawing, or why it drew nothing', async () => {
    const running = await previewing({ previewId: PREVIEW, status: 'running' }).adapter.call(
      'get_preview',
      { notebook: NOTEBOOK, preview: PREVIEW },
      caller,
    );
    expect(running.isError).toBe(false);
    expect(running.content[0]?.text).toContain('still being drawn');
    const missing = await previewing({
      previewId: PREVIEW,
      status: 'failed',
      failure: 'PART_NOT_FOUND',
    }).adapter.call('get_preview', { notebook: NOTEBOOK, preview: PREVIEW }, caller);
    expect(missing.isError).toBe(true);
    expect(missing.content[0]?.text).toMatch(/^PART_NOT_FOUND: nothing was drawn: /);
  });

  it('carries the image through the transport as MCP declares it', async () => {
    const adapter = previewing({
      previewId: PREVIEW,
      status: 'ready',
      image: {
        mimeType: 'image/png',
        base64: 'iVBORw0KGgo=',
        width: 760,
        height: 300,
        drawnHeight: 300,
        cut: false,
      },
    }).adapter;
    const response = await handleMcpRequest(
      {
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: { name: 'get_preview', arguments: { notebook: NOTEBOOK, preview: PREVIEW } },
      },
      {
        sub: 'user-1',
        clientId: 'https://claude.ai/mcp',
        subscriptionId: '01JBQ2X0000000000000000000',
        payload: {},
      },
      adapter,
    );
    const result = (response as { result: { content: unknown[] } }).result;
    expect(result.content[0]).toEqual({
      type: 'image',
      data: 'iVBORw0KGgo=',
      mimeType: 'image/png',
    });
  });

  it('is read-only, and taught by the skill that teaches writing', () => {
    for (const name of ['preview_note', 'get_preview']) {
      expect(TOOL_CATALOG.find((tool) => tool.name === name)?.annotations.readOnlyHint).toBe(true);
    }
    const preview = TOOL_CATALOG.find((tool) => tool.name === 'preview_note');
    expect(preview && toolSignature(preview)).toBe(
      'preview_note(notebook, note?, content?, folder?, part?, locale?)',
    );
    const get = TOOL_CATALOG.find((tool) => tool.name === 'get_preview');
    expect(get && toolSignature(get)).toBe('get_preview(notebook, preview)');
    const skill = SKILLS.find((each) => each.name === 'write-notes')?.body ?? '';
    expect(skill).toContain('preview_note');
    expect(skill).toContain('get_preview');
    expect(skill).toContain('760 pixels wide and at most 1600 high');
    expect(skill).toContain('as Claude does');
  });
});

describe('a folder changes after it exists (#278, RN-AGT-051)', () => {
  const changed = {
    folderId: '01JBQ2X00000000000000000F1',
    parentFolderId: null,
    name: 'Achados publicados',
    slug: 'achados-publicados',
    description: 'O que foi publicado, um achado por nota.',
    position: 'a2',
    noteOrder: 'manual',
  };

  it('declares a write that destroys nothing, every change optional', () => {
    const tool = TOOL_CATALOG.find((each) => each.name === 'update_folder');
    expect(tool?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(tool && toolSignature(tool)).toBe(
      'update_folder(notebook, folder, name?, description?, parent?, session, profile?)',
    );
    expect(tool?.description).toContain('every link keeps working');
    expect(tool?.description).toContain('A name a sibling folder holds is refused');
    expect(tool?.description).toContain('FORBIDDEN, naming its owner');
  });

  it('passes only what changes, a move to the top as null, and answers the folder as it now is', async () => {
    const seen: Array<Record<string, unknown>> = [];
    const adapter = gateways({
      knowledge: {
        updateFolder: async (_caller: unknown, input: Record<string, unknown>) => {
          seen.push(input);
          return changed;
        },
      },
    });
    const notebook = '01jbq2x00000000000000000v1';
    const folder = '01jbq2x00000000000000000f1';

    const answer = await adapter.call(
      'update_folder',
      { notebook, folder, name: 'Achados publicados' },
      caller,
    );
    await adapter.call('update_folder', { notebook, folder, description: 'Outra.' }, caller);
    await adapter.call(
      'update_folder',
      { notebook, folder, parent: '01jbq2x00000000000000000f9' },
      caller,
    );
    await adapter.call('update_folder', { notebook, folder, parent: null }, caller);

    expect(answer.isError).toBe(false);
    expect(JSON.parse(answer.content[0]?.text ?? '')).toEqual(changed);
    const ids = {
      notebookId: '01JBQ2X00000000000000000V1',
      folderId: '01JBQ2X00000000000000000F1',
    };
    expect(seen).toEqual([
      { ...ids, name: 'Achados publicados' },
      { ...ids, description: 'Outra.' },
      { ...ids, parentFolderId: '01JBQ2X00000000000000000F9' },
      { ...ids, parentFolderId: null },
    ]);
  });

  it('refuses a call that changes nothing, and an empty name, before anything is written', async () => {
    let written = false;
    const adapter = gateways({
      knowledge: {
        updateFolder: async () => {
          written = true;
          return changed;
        },
      },
    });
    const base = { notebook: '01JBQ2X00000000000000000V1', folder: '01JBQ2X00000000000000000F1' };

    const nothing = await adapter.call('update_folder', base, caller);
    const empty = await adapter.call('update_folder', { ...base, name: '  ' }, caller);

    expect(nothing.isError).toBe(true);
    expect(nothing.content[0]?.text).toContain('pass name, description or parent');
    expect(empty.isError).toBe(true);
    expect(empty.content[0]?.text).toContain('"name" as text that is not empty');
    expect(written).toBe(false);
  });

  it('teaches, while designing a notebook, that a folder is changed and never recreated', () => {
    const body = skillNamed('design-notebook')?.body ?? '';
    expect(body).toContain('`update_folder`');
    expect(body).toContain('never recreate a\n  folder to change it');
  });
});

describe('a notebook is renamed from the connector (#578, RN-AGT-074)', () => {
  const notebook = '01jbq2x00000000000000000v1';
  const listing = {
    notebookId: '01JBQ2X00000000000000000V1',
    name: 'Achados de auditoria',
    description: 'Um achado por nota.',
    noteCount: 3,
    ownership: 'own',
  };

  it('declares a write that destroys nothing, taking the notebook and its new name', () => {
    const tool = TOOL_CATALOG.find((each) => each.name === 'update_notebook');
    expect(tool?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(tool && toolSignature(tool)).toBe('update_notebook(notebook, name, session, profile?)');
    expect(tool?.description).toContain('every link keeps working');
    expect(tool?.description).toContain('Only the owner of the subscription');
    expect(tool?.description).toContain('ALREADY_EXISTS');
  });

  it('renames through the core and answers the notebook as it now is', async () => {
    const seen: Array<Record<string, unknown>> = [];
    const adapter = gateways({
      knowledge: {
        renameNotebook: async (_caller: unknown, input: Record<string, unknown>) => {
          seen.push(input);
        },
        listNotebooks: async () => [listing],
      },
    });

    const answer = await adapter.call(
      'update_notebook',
      { notebook, name: 'Achados de auditoria' },
      caller,
    );

    expect(answer.isError).toBe(false);
    expect(JSON.parse(answer.content[0]?.text ?? '')).toEqual(listing);
    expect(seen).toEqual([
      { notebookId: '01JBQ2X00000000000000000V1', name: 'Achados de auditoria' },
    ]);
  });

  it('refuses a missing or empty name before anything is written', async () => {
    let written = false;
    const adapter = gateways({
      knowledge: {
        renameNotebook: async () => {
          written = true;
        },
      },
    });

    const missing = await adapter.call('update_notebook', { notebook }, caller);
    const empty = await adapter.call('update_notebook', { notebook, name: '  ' }, caller);

    expect(missing.isError).toBe(true);
    expect(missing.content[0]?.text).toContain('requires the argument "name"');
    expect(empty.isError).toBe(true);
    expect(empty.content[0]?.text).toContain('"name" as text that is not empty');
    expect(written).toBe(false);
  });

  it('names the notebook that holds a taken name, as ALREADY_EXISTS, and says nothing was renamed (#589)', async () => {
    const adapter = gateways({
      knowledge: {
        renameNotebook: async () => {
          throw new GatewayError(
            'CONFLICT',
            'A notebook with this slug already exists in this subscription',
            { code: 'ALREADY_EXISTS', notebookId: '01JBQ2X0000000000000000HLD', slug: 'outro' },
          );
        },
      },
    });

    const answer = await adapter.call('update_notebook', { notebook, name: 'Outro' }, caller);
    const said = answer.content[0]?.text ?? '';

    expect(answer.isError).toBe(true);
    expect(said.startsWith('ALREADY_EXISTS:')).toBe(true);
    expect(said).not.toContain('CONFLICT');
    expect(said).toContain('01JBQ2X0000000000000000HLD');
    expect(said).toContain('"outro"');
    expect(said).toContain('Nothing was renamed');
    expect(said).not.toContain('retried');
  });

  it('names the notebook that holds a taken name on create_notebook, which a retry recognises (#589)', async () => {
    const adapter = gateways({
      knowledge: {
        createNotebook: async () => {
          throw new GatewayError(
            'CONFLICT',
            'A notebook with this slug already exists in this subscription',
            { code: 'ALREADY_EXISTS', notebookId: '01JBQ2X0000000000000000HLD', slug: 'achados' },
          );
        },
      },
    });

    const answer = await adapter.call(
      'create_notebook',
      { name: 'Achados', description: 'Os achados da auditoria.' },
      caller,
    );
    const said = answer.content[0]?.text ?? '';

    expect(answer.isError).toBe(true);
    expect(said.startsWith('ALREADY_EXISTS:')).toBe(true);
    expect(said).toContain('01JBQ2X0000000000000000HLD');
    expect(said).toContain('No notebook was created');
    expect(said).toContain('retried');
  });

  it('says no notebook was created when a model would create one under a taken name (#589)', async () => {
    const adapter = gateways({
      knowledge: {
        createFromModel: async () => {
          throw new GatewayError(
            'CONFLICT',
            'A notebook with this slug already exists in this subscription',
            { code: 'ALREADY_EXISTS', notebookId: '01JBQ2X0000000000000000HLD', slug: 'aurora' },
          );
        },
      },
    });

    const answer = await adapter.call(
      'create_notebook_from_model',
      { notebook: '01JBQ2X00000000000000000V1', name: 'Aurora', values: {} },
      caller,
    );
    const said = answer.content[0]?.text ?? '';

    expect(answer.isError).toBe(true);
    expect(said.startsWith('ALREADY_EXISTS:')).toBe(true);
    expect(said).toContain('No notebook was created');
    expect(said).not.toContain('renamed');
  });

  it('passes on the refusal of the core, for someone who may not administer the notebook', async () => {
    const adapter = gateways({
      knowledge: {
        renameNotebook: async () => {
          throw new GatewayError('FORBIDDEN', 'Only the owner renames a notebook.');
        },
      },
    });

    const answer = await adapter.call('update_notebook', { notebook, name: 'Outro' }, caller);

    expect(answer.isError).toBe(true);
    expect(answer.content[0]?.text).toContain('FORBIDDEN');
  });
});

describe('a write says where the page will not show what was typed (#291, RN-AGT-052)', () => {
  const where = { notebook: '01JBQ2X00000000000000000V1', folder: '01JBQ2X00000000000000000F1' };

  it('answers the notices and the hints of what create_note wrote, by line', async () => {
    const content = '---\nname: Nova\n---\n\n### Skipped\n\n```js\nnever closed\n';
    const answer = await gateways({
      knowledge: {
        createNote: async () => ({
          noteId: '01JBQ2X00000000000000000N2',
          name: 'Nova',
          content,
          revision: 'v1',
          updatedAt: '2026-03-21T10:00:00.000Z',
        }),
      },
    }).call('create_note', { ...where, content }, caller);

    const body = JSON.parse(answer.content[0]?.text ?? '{}') as {
      notices: Array<{ code: string; severity: string; line: number }>;
    };
    expect(answer.isError).toBe(false);
    expect(body.notices.map((each) => each.code)).toEqual([
      'aliases-missing',
      'tags-missing',
      'heading-first-level',
      'fence-unclosed',
    ]);
    expect(body.notices.find((each) => each.code === 'fence-unclosed')).toMatchObject({
      severity: 'notice',
      line: 7,
    });
  });

  it('says nothing more of a note the page draws as typed', async () => {
    const content = '---\nname: Nova\naliases: [N]\ntags: [a]\n---\n\n# Nova\n\nText.\n';
    const answer = await gateways({
      knowledge: {
        updateNote: async () => ({
          noteId: '01JBQ2X00000000000000000N2',
          name: 'Nova',
          content,
          revision: 'v2',
          updatedAt: '2026-03-21T10:00:00.000Z',
        }),
      },
    }).call(
      'update_note',
      { notebook: where.notebook, note: '01JBQ2X00000000000000000N2', content, baseRevision: 'v1' },
      caller,
    );
    expect(JSON.parse(answer.content[0]?.text ?? '{}')).not.toHaveProperty('notices');
  });

  it('does not repeat, as a notice, the name the unnamed notice already asks for', async () => {
    const content = '# No name\n';
    const answer = await gateways({
      knowledge: {
        createNote: async () => ({
          noteId: '01JBQ2X00000000000000000N2',
          name: null,
          content,
          revision: 'v1',
          updatedAt: '2026-03-21T10:00:00.000Z',
        }),
      },
    }).call('create_note', { ...where, content }, caller);
    const body = JSON.parse(answer.content[0]?.text ?? '{}') as {
      notice: string;
      notices?: Array<{ code: string }>;
    };
    expect(body.notice).toBe(UNNAMED_NOTE_NOTICE);
    expect((body.notices ?? []).map((each) => each.code)).not.toContain('name-missing');
  });

  it('does not read an archived note in the sweep (#740)', async () => {
    const read: string[] = [];
    await gateways({
      knowledge: {
        recentNotes: async () => [
          {
            noteId: '01JBQ2X00000000000000000N2',
            name: 'Aside',
            updatedAt: '2026-03-22',
            archived: true,
          },
          { noteId: '01JBQ2X00000000000000000N1', name: 'Fine', updatedAt: '2026-03-21' },
        ],
        readNote: async (_caller: unknown, _notebook: string, noteId: string) => {
          read.push(noteId);
          return {
            noteId,
            name: 'Fine',
            content: '---\nname: Fine\n---\n',
            revision: 'v1',
            updatedAt: '2026-03-21T10:00:00.000Z',
          };
        },
      },
      discovery: {
        checkNotebook: async () => ({ pending: [], orphans: [], unshownFiles: [] }),
      },
    }).call('check_notebook', { notebook: '01JBQ2X00000000000000000V1' }, caller);
    expect(read).toEqual(['01JBQ2X00000000000000000N1']);
  });

  it('lists the notices of the notebook in the sweep, the most recent notes first, and no hints', async () => {
    const read: string[] = [];
    const answer = await gateways({
      knowledge: {
        recentNotes: async () => [
          { noteId: '01JBQ2X00000000000000000N2', name: 'Open', updatedAt: '2026-03-22' },
          { noteId: '01JBQ2X00000000000000000N1', name: 'Fine', updatedAt: '2026-03-21' },
        ],
        readNote: async (_caller: unknown, _notebook: string, noteId: string) => {
          read.push(noteId);
          return {
            noteId,
            name: 'x',
            content: noteId.endsWith('N2')
              ? '---\nname: Open\n---\n\n# Open\n\n```\nnever closed\n'
              : '---\nname: Fine\n---\n\n# Fine\n',
            revision: 'v1',
            updatedAt: '2026-03-21T10:00:00.000Z',
          };
        },
      },
      discovery: {
        checkNotebook: async () => ({ pending: [], orphans: [], unshownFiles: [] }),
      },
    }).call('check_notebook', { notebook: where.notebook }, caller);

    const body = JSON.parse(answer.content[0]?.text ?? '{}') as {
      notices: Array<{ code: string; severity: string; note: { noteId: string; name: string } }>;
      noticesRead: { notes: number; of: number; complete: boolean };
    };
    expect(read).toEqual(['01JBQ2X00000000000000000N2', '01JBQ2X00000000000000000N1']);
    expect(body.notices.every((each) => each.severity === 'notice')).toBe(true);
    expect(body.notices.map((each) => [each.note.name, each.code])).toEqual([
      ['Open', 'fence-unclosed'],
    ]);
    expect(body.noticesRead).toEqual({ notes: 2, of: 2, complete: true });
  });
});

describe('the agent is told what a notice is before it meets one (RN-AGT-052)', () => {
  it('says it in the two tools that write a body, in the sweep and in the skill', () => {
    const describe = (name: string) => TOOL_CATALOG.find((tool) => tool.name === name)?.description;
    expect(describe('create_note')).toContain('The answer carries `notices`');
    expect(describe('update_note')).toContain('The answer carries `notices`');
    expect(describe('check_notebook')).toContain('`noticesRead`');
    expect(skillNamed('write-notes')?.body).toContain('**Read the notices a write answers.**');
  });
});

describe('note_history groups an edit session (RN-AUD-013)', () => {
  const entry = (occurredAt: string, revision: string, session: string | null) => ({
    occurredAt,
    type: 'NoteUpdated',
    userId: 'user-1',
    agentName: null,
    agentClientId: null,
    revision,
    message: null,
    session,
  });

  it('answers a run of saves of one session as one entry, with each revision', () => {
    const answer = historyAnswer([
      { ...entry('2026-10-01T10:00:00.000Z', 'v1', null), agentName: 'Claude' },
      entry('2026-10-01T10:05:00.000Z', 'v2', 'S1'),
      entry('2026-10-01T10:06:00.000Z', 'v3', 'S1'),
      entry('2026-10-01T10:07:00.000Z', 'v4', 'S1'),
    ]) as Array<Record<string, unknown>>;

    expect(answer).toHaveLength(2);
    expect(answer[0]).not.toHaveProperty('session');
    expect(answer[1]).toMatchObject({
      type: 'EditSession',
      session: 'S1',
      saves: 3,
      startedAt: '2026-10-01T10:05:00.000Z',
      occurredAt: '2026-10-01T10:07:00.000Z',
      revision: 'v4',
    });
    expect((answer[1]!['revisions'] as Array<{ revision: string }>).map((r) => r.revision)).toEqual(
      ['v2', 'v3', 'v4'],
    );
  });
});

describe('a note written against a context that changed (#348, #349)', () => {
  const where = { notebook: '01JBQ2X00000000000000000V1', folder: '01JBQ2X00000000000000000F1' };
  const declared = { guidance: 'g1', template: 't1', structure: '7' };
  const changed = {
    changed: ['guidance'],
    current: { guidance: 'g2', template: 't1', structure: '7' },
  };

  it('ends the notebook context with the revisions to declare', async () => {
    const text =
      (await gateways().call('get_notebook_context', { notebook: where.notebook }, caller))
        .content[0]?.text ?? '';
    expect(text).toContain('## Context revisions');
    expect(text).toContain('{"guidance":"g1","template":null,"structure":"7"}');
  });

  it('passes the declared context on, and answers what changed with what to do', async () => {
    const sent: unknown[] = [];
    const answer = await gateways({
      knowledge: {
        createNote: async (_caller: unknown, input: { context?: unknown }) => {
          sent.push(input.context);
          return {
            noteId: '01JBQ2X00000000000000000N2',
            name: 'Nova',
            content: '# Nova',
            revision: 'v1',
            updatedAt: '2026-10-25T10:00:00.000Z',
            contextChanged: changed,
          };
        },
      },
    }).call(
      'create_note',
      { ...where, content: '---\nname: Nova\n---\n\n# Nova\n', context: declared },
      caller,
    );
    expect(sent).toEqual([declared]);
    const body = JSON.parse(answer.content[0]?.text ?? '{}') as {
      contextChanged?: unknown;
      contextNotice?: string;
    };
    expect(body.contextChanged).toEqual(changed);
    expect(body.contextNotice).toContain('review this note against it');
    expect(body.contextNotice).toContain('Never resend the same content with the new revisions');
  });

  it('refuses a context that is not one, writing nothing', async () => {
    let written = false;
    const answer = await gateways({
      knowledge: {
        updateNote: async () => {
          written = true;
          throw new Error('unreachable');
        },
      },
    }).call(
      'update_note',
      {
        notebook: where.notebook,
        note: '01JBQ2X00000000000000000N1',
        content: '# x',
        baseRevision: 'v3',
        context: { guidance: 1 },
      },
      caller,
    );
    expect(answer.isError).toBe(true);
    expect(written).toBe(false);
  });

  it('lists the notes written against a changed context in the sweep', async () => {
    const answer = await gateways({
      knowledge: {
        recentNotes: async () => [
          {
            noteId: '01JBQ2X00000000000000000N2',
            name: 'Stale',
            updatedAt: '2026-10-25',
            staleContext: ['template'],
          },
          { noteId: '01JBQ2X00000000000000000N1', name: 'Fine', updatedAt: '2026-10-24' },
        ],
      },
      discovery: {
        checkNotebook: async () => ({ pending: [], orphans: [], unshownFiles: [] }),
      },
    }).call('check_notebook', { notebook: where.notebook }, caller);
    const body = JSON.parse(answer.content[0]?.text ?? '{}') as { staleContext: unknown };
    expect(body.staleContext).toEqual([
      { note: { noteId: '01JBQ2X00000000000000000N2', name: 'Stale' }, changed: ['template'] },
    ]);
  });

  it('tells the agent in the skill to declare the context and weigh what changed', () => {
    expect(skillNamed('write-notes')?.body).toContain(
      '**Declare the context you read, and weigh what changed.**',
    );
  });
});

describe('a notebook shared for editing (#349)', () => {
  const sharedAs = (access: string, pendingAccess: string | null = null) =>
    gateways({
      knowledge: {
        listNotebooks: async () => [
          {
            notebookId: '01JBQ2X00000000000000000S1',
            name: 'Pesquisa',
            description: 'Da outra assinatura',
            noteCount: 7,
            ownership: 'shared',
            owner: 'dona@example.com',
            access,
            pendingAccess,
          },
        ],
        notebookContext: async () => '# Notebook: Pesquisa\n',
      },
    });

  it('opens the context saying what the access lets the agent write', async () => {
    const content = async (access: string) =>
      (
        await sharedAs(access).call(
          'get_notebook_context',
          { notebook: '01JBQ2X00000000000000000S1' },
          caller,
        )
      ).content[0]?.text ?? '';
    expect(await content('content-editor')).toContain(
      'its folders, guidance and templates are refused',
    );
    expect(await content('notebook-editor')).toContain('It is written as any notebook is');
  });

  it('says an increase waits for the person, and grants nothing yet', async () => {
    const answer =
      (await sharedAs('reader', 'content-editor').call('whoami', {}, caller)).content[0]?.text ??
      '';
    expect(answer).toContain('access `reader`, `content-editor` offered and waiting');
    const context =
      (
        await sharedAs('reader', 'content-editor').call(
          'get_notebook_context',
          { notebook: '01JBQ2X00000000000000000S1' },
          caller,
        )
      ).content[0]?.text ?? '';
    expect(context).toContain('which waits for this person to accept');
    expect(context).toContain('every write here is refused');
  });
});

describe('notebook models through the connector (#353, #354, #359, #431)', () => {
  it('declares a model with its parameters and answers it', async () => {
    const declared: unknown[] = [];
    const answer = await gateways({
      knowledge: {
        declareModel: async (_caller: unknown, notebookId: string, declaration: unknown) => {
          declared.push([notebookId, declaration]);
          return { notebookId, objective: 'x' };
        },
      },
    }).call(
      'declare_model',
      {
        notebook: '01JBQ2X00000000000000000V1',
        objective: 'Run one condominium',
        parameters: [{ name: 'condominio', type: 'text', required: true }],
      },
      caller,
    );
    expect(answer.isError).toBe(false);
    expect(declared).toEqual([
      [
        '01JBQ2X00000000000000000V1',
        expect.objectContaining({
          objective: 'Run one condominium',
          parameters: [{ name: 'condominio', type: 'text', required: true }],
          basedOn: null,
        }),
      ],
    ]);
  });

  const contents = {
    notebookId: '01JBQ2X00000000000000000V1',
    objective: 'Run one condominium',
    description: '',
    audience: 'Its manager',
    parameters: [{ name: 'condominio', type: 'text', required: true }],
    basedOn: null,
    notebook: { name: 'Condomínio {{condominio}}', description: '', guidance: '# Guia' },
    folders: [
      {
        folderId: 'F1',
        parentFolderId: null,
        name: 'Atas',
        description: 'As atas.',
        template: null,
      },
    ],
    notes: [{ noteId: 'N1', folderId: 'F1', body: '# Ata de {{condominio}}' }],
    files: [],
    tables: [],
    dashboards: [],
    references: { undeclared: [], unused: [] },
  };
  const change = {
    occurredAt: '2026-11-09T10:00:00.000Z',
    since: '2026-11-09T09:40:00.000Z',
    saves: 12,
    type: 'EditSession',
    subject: 'note',
    subjectId: 'N1',
    name: 'Ata de {{condominio}}',
  };

  it('reads a model with its notebook as it stands and the history of its changes', async () => {
    const read: string[] = [];
    const answer = await gateways({
      knowledge: {
        model: async (_caller: unknown, notebookId: string) => {
          read.push(`model ${notebookId}`);
          return { notebookId, name: 'Condomínio', objective: 'Run one condominium' };
        },
        modelContents: async (_caller: unknown, notebookId: string) => {
          read.push(`contents ${notebookId}`);
          return contents;
        },
        modelHistory: async (_caller: unknown, notebookId: string) => {
          read.push(`history ${notebookId}`);
          return { changes: [{ ...change, agent: 'Claude', message: null }], truncated: false };
        },
      },
    }).call('get_model', { notebook: '01JBQ2X00000000000000000V1' }, caller);
    expect(answer.isError).toBe(false);
    expect(read.sort()).toEqual([
      'contents 01JBQ2X00000000000000000V1',
      'history 01JBQ2X00000000000000000V1',
      'model 01JBQ2X00000000000000000V1',
    ]);
    const body = JSON.parse(answer.content[0]?.text ?? '{}');
    expect(body).toMatchObject({
      notebookId: '01JBQ2X00000000000000000V1',
      objective: 'Run one condominium',
      contents: {
        notebook: contents.notebook,
        notes: contents.notes,
        references: { undeclared: [], unused: [] },
      },
      history: { changes: [{ saves: 12, agent: 'Claude' }], truncated: false },
    });
    // What the model says of itself is answered once, beside its contents.
    expect(body.contents).not.toHaveProperty('parameters');
    expect(body).not.toHaveProperty('versions');
  });

  it('reads a community model whole, with when and what changed, never who', async () => {
    const answer = await gateways({
      knowledge: {
        communityContents: async (_caller: unknown, publicId: string) => {
          const { notebookId: _own, ...published } = contents;
          return {
            ...published,
            model: { publicId, name: 'Condomínio', author: 'Ana', licence: 'CC0-1.0' },
          };
        },
        communityHistory: async () => ({
          changes: [{ ...change, message: 'Atas por reunião' }],
          truncated: true,
        }),
      },
    }).call('read_community_model', { model: '01JBQ2X00000000000000000P1' }, caller);
    const body = JSON.parse(answer.content[0]?.text ?? '{}');
    expect(body).toMatchObject({
      publicId: '01JBQ2X00000000000000000P1',
      author: 'Ana',
      licence: 'CC0-1.0',
      contents: { folders: contents.folders, notes: contents.notes },
      history: { changes: [{ message: 'Atas por reunião' }], truncated: true },
    });
    expect(body.history.changes[0]).not.toHaveProperty('agent');
    expect(body.contents).not.toHaveProperty('model');
  });

  it('no longer serves the frozen versions of a model', async () => {
    const names = TOOL_CATALOG.map((tool) => tool.name);
    for (const gone of [
      'create_model_version',
      'read_model_version',
      'delete_model_version',
      'read_community_version',
    ]) {
      expect(names).not.toContain(gone);
    }
    for (const tool of TOOL_CATALOG.filter((each) => /model/.test(each.name))) {
      expect(argumentsOf(tool).names).not.toContain('version');
      expect(tool.description).not.toMatch(/\bversions?\b/);
    }
    for (const skill of ['derive-model', 'design-notebook']) {
      expect(skillNamed(skill)?.body).not.toMatch(/_version\b|a version\b|its versions/);
    }
  });

  it('waits for the notebook created from a model, and answers it', async () => {
    let reads = 0;
    const started: unknown[] = [];
    const answer = await gateways({
      knowledge: {
        createFromModel: async (_caller: unknown, input: unknown) => {
          started.push(input);
          return {
            transferId: '01JBQ2X00000000000000000T1',
            status: 'running',
            notebookId: null,
            notebookName: 'Condomínio Aurora',
          };
        },
        transfer: async () => {
          reads += 1;
          return {
            transferId: '01JBQ2X00000000000000000T1',
            status: 'ready',
            notebookId: '01JBQ2X00000000000000000V9',
            notebookName: 'Condomínio Aurora',
          };
        },
      },
    }).call(
      'create_notebook_from_model',
      { notebook: '01JBQ2X00000000000000000V1', values: { condominio: 'Aurora' } },
      caller,
    );
    expect(started).toEqual([
      { notebookId: '01JBQ2X00000000000000000V1', name: '', values: { condominio: 'Aurora' } },
    ]);
    expect(reads).toBe(1);
    expect(JSON.parse(answer.content[0]?.text ?? '{}')).toEqual({
      notebook: '01JBQ2X00000000000000000V9',
      name: 'Condomínio Aurora',
      status: 'ready',
    });
  });

  it('publishes a model only with the licence the person accepted, and searches the catalog (#360)', async () => {
    const published: unknown[] = [];
    const searched: unknown[] = [];
    const tools = gateways({
      knowledge: {
        publishModel: async (_caller: unknown, notebookId: string, input: unknown) => {
          published.push([notebookId, input]);
          return { publicId: '01JBQ2X00000000000000000P1', licence: 'CC0-1.0' };
        },
        searchCommunity: async (_caller: unknown, query: unknown) => {
          searched.push(query);
          return [{ publicId: '01JBQ2X00000000000000000P1' }];
        },
      },
    });
    await tools.call(
      'publish_model',
      { notebook: '01JBQ2X00000000000000000V1', language: 'pt-BR' },
      caller,
    );
    await tools.call('search_community_models', { query: 'condomínio', language: 'pt' }, caller);
    expect(published).toEqual([
      ['01JBQ2X00000000000000000V1', { language: 'pt-BR', acceptLicence: false }],
    ]);
    expect(searched).toEqual([{ text: 'condomínio', language: 'pt', tags: [] }]);
  });

  it('creates a notebook from a community model and waits for it, as from a model of its own', async () => {
    const answer = await gateways({
      knowledge: {
        createFromCommunity: async (_caller: unknown, input: unknown) => {
          expect(input).toEqual({
            publicId: '01JBQ2X00000000000000000P1',
            name: '',
            values: { condominio: 'Aurora' },
          });
          return {
            transferId: '01JBQ2X00000000000000000T1',
            status: 'ready',
            notebookId: '01JBQ2X00000000000000000V9',
            notebookName: 'Condomínio Aurora',
          };
        },
      },
    }).call(
      'create_notebook_from_community_model',
      { model: '01JBQ2X00000000000000000P1', values: { condominio: 'Aurora' } },
      caller,
    );
    expect(JSON.parse(answer.content[0]?.text ?? '{}')).toMatchObject({ status: 'ready' });
  });

  it('teaches deriving a model as a skill of its own, and designing one in design-notebook', () => {
    const derive = skillNamed('derive-model')?.body ?? '';
    expect(derive).toContain('**Ask the level of generality.**');
    expect(derive).toContain('Do not change the source notebook.');
    expect(skillNamed('design-notebook')?.body).toContain('## A notebook that is a model');
  });
});

describe('the tables of a notebook (#366)', () => {
  const expenses = {
    tableId: '01JBQ2X00000000000000000T1',
    notebookId: '01JBQ2X00000000000000000V1',
    name: 'expenses',
    description: 'Every expense of the house',
    schema: {
      type: 'object',
      properties: { date: { type: 'string' }, amount: { type: 'number' } },
    },
    key: ['date'],
    rows: 12,
    bytes: 400,
    updatedAt: '2026-10-29T10:00:00.000Z',
    authorship: {},
  };

  it('names the tables in the notebook context, so an agent knows they exist', async () => {
    const adapter = gateways({ knowledge: { listTables: async () => [expenses] } });
    const answer =
      (await adapter.call('get_notebook_context', { notebook: expenses.notebookId }, caller))
        .content[0]?.text ?? '';
    expect(answer).toContain('## Tables');
    expect(answer).toContain(
      '- **expenses** — Every expense of the house (12 rows; columns date, amount; key date)',
    );
  });

  it('writes rows as given and answers how many, by row', async () => {
    let sent: unknown = null;
    const adapter = gateways({
      knowledge: {
        insertRows: async (_caller: unknown, _notebook: string, table: string, input: unknown) => {
          sent = { table, input };
          return { operationId: 'op', inserted: ['r1'], updated: ['r2'], deleted: [] };
        },
      },
    });
    const result = await adapter.call(
      'insert_rows',
      {
        notebook: expenses.notebookId,
        table: 'expenses',
        rows: [{ date: '2026-10-01', amount: 1 }],
        mode: 'upsert',
      },
      caller,
    );
    expect(result.isError).not.toBe(true);
    expect(sent).toEqual({
      table: 'expenses',
      input: { rows: [{ date: '2026-10-01', amount: 1 }], mode: 'upsert' },
    });
    expect(JSON.parse(result.content[0]?.text ?? '{}')).toEqual({
      operationId: 'op',
      inserted: 1,
      updated: 1,
      deleted: 0,
      rowIds: ['r1', 'r2'],
    });
  });

  it('refuses a write of rows that names none', async () => {
    const result = await gateways().call(
      'delete_rows',
      { notebook: expenses.notebookId, table: 'expenses', targets: [] },
      caller,
    );
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text ?? '').toContain('delete_rows requires "targets"');
  });
});

describe('import_table (#366)', () => {
  it('names the kept file by fileName, which is a name and never an identifier', async () => {
    let sent: unknown = null;
    const adapter = gateways({
      knowledge: {
        importTable: async (_caller: unknown, _notebook: string, input: unknown) => {
          sent = input;
          return { proposal: { rows: 2 } };
        },
      },
    });
    const result = await adapter.call(
      'import_table',
      { notebook: '01JBQ2X00000000000000000V1', fileName: 'statement-c3ae3d33.csv' },
      caller,
    );
    expect(result.content[0]?.text ?? '').not.toContain('VALIDATION');
    expect(result.isError).not.toBe(true);
    expect(sent).toEqual({ file: 'statement-c3ae3d33.csv', mode: 'insert', dryRun: false });
  });
});

describe('read_file gives a kept file back (#394, RN-AGT-066)', () => {
  const NOTEBOOK = '01JBQ2X00000000000000000V1';
  const fileOf = (fileId: string, name: string, mimeType: string, bytes: number) => ({
    fileId,
    name,
    description: '',
    mimeType,
    tags: [],
    path: '',
    bytes,
    sha256: 'a'.repeat(64),
  });
  const files = [
    fileOf('01JBQ2X00000000000000000F1', 'planta.png', 'image/png', 4),
    fileOf('01JBQ2X00000000000000000F2', 'contrato.pdf', 'application/pdf', 5),
    fileOf('01JBQ2X00000000000000000F3', 'gastos.csv', 'text/csv', 9),
    fileOf('01JBQ2X00000000000000000F4', 'obra.mp4', 'video/mp4', 50 * 1024 * 1024),
  ];
  const link = (fileId: string) => ({
    url: `https://files.example/${fileId}?inline`,
    downloadUrl: `https://files.example/${fileId}?attachment`,
    opens: true,
    expiresAt: '2026-11-08T13:00:00.000Z',
  });
  const bytesOf: Record<string, Uint8Array> = {
    [link('01JBQ2X00000000000000000F1').downloadUrl]: new Uint8Array([137, 80, 78, 71]),
    [link('01JBQ2X00000000000000000F2').downloadUrl]: new TextEncoder().encode('%PDF-'),
    [link('01JBQ2X00000000000000000F3').downloadUrl]: new TextEncoder().encode('data;valor'),
  };
  const downloaded: string[] = [];
  const adapter = gateways({
    knowledge: {
      listFiles: async () => files,
      linkToFile: async (_caller: unknown, _notebook: string, fileId: string) => link(fileId),
      downloadLinked: async (url: string) => {
        downloaded.push(url);
        return bytesOf[url] ?? new Uint8Array();
      },
    },
  });
  const read = (file: string) => adapter.call('read_file', { notebook: NOTEBOOK, file }, caller);
  const described = (result: { content: Array<{ type: string; text?: string }> }) =>
    JSON.parse(
      result.content.find((part) => part.type === 'text' && part.text?.startsWith('{'))?.text ??
        '{}',
    ) as Record<string, unknown>;

  it('answers an image as an image, and the link that downloads it under its name', async () => {
    const result = await read('01JBQ2X00000000000000000F1');
    expect(result.content[0]).toEqual({
      type: 'image',
      data: Buffer.from([137, 80, 78, 71]).toString('base64'),
      mimeType: 'image/png',
    });
    expect(described(result)).toMatchObject({
      name: 'planta.png',
      downloadUrl: link('01JBQ2X00000000000000000F1').downloadUrl,
      expiresAt: '2026-11-08T13:00:00.000Z',
      inline: true,
    });
  });

  it('answers a PDF as an embedded resource, and a CSV as text', async () => {
    const pdf = await read('01JBQ2X00000000000000000F2');
    expect(pdf.content[0]).toEqual({
      type: 'resource',
      resource: {
        uri: link('01JBQ2X00000000000000000F2').downloadUrl,
        mimeType: 'application/pdf',
        blob: Buffer.from('%PDF-').toString('base64'),
      },
    });
    const csv = await read('01JBQ2X00000000000000000F3');
    expect(csv.content[0]).toEqual({ type: 'text', text: 'data;valor' });
  });

  it('answers a file above 4 MB with the link alone, saying so, and never downloads it', async () => {
    const result = await read('01JBQ2X00000000000000000F4');
    expect(result.content).toHaveLength(1);
    expect(described(result)).toMatchObject({ name: 'obra.mp4', inline: false });
    expect(String(described(result)['note'])).toContain('downloadUrl');
    expect(downloaded).not.toContain(link('01JBQ2X00000000000000000F4').downloadUrl);
  });

  it('answers not found for a file the notebook does not keep', async () => {
    const result = await read('01JBQ2X00000000000000000F9');
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toMatch(/^NOT_FOUND:/);
  });

  it('is a read: it changes nothing', () => {
    expect(TOOL_CATALOG.find((tool) => tool.name === 'read_file')?.annotations.readOnlyHint).toBe(
      true,
    );
  });
});

describe('a JSON answer is also structuredContent (#458)', () => {
  const notebook = '01JBQ2X00000000000000000V1';
  const folder = '01JBQ2X00000000000000000F1';
  const note = '01JBQ2X00000000000000000N1';

  /** The object of the text block, when the answer is one text block holding one. */
  function objectOfText(result: { content: Array<{ type: string; text?: string }> }) {
    if (result.content.length !== 1 || result.content[0]?.type !== 'text') return undefined;
    try {
      const parsed: unknown = JSON.parse(result.content[0].text ?? '');
      return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        ? parsed
        : undefined;
    } catch {
      return undefined;
    }
  }

  it.each([
    ['read_note', { notebook, note }],
    ['read_note', { notebook, note, asOf: '2026-03-15T00:00:00.000Z' }],
    ['get_guidance', { notebook }],
    ['get_template', { notebook, folder }],
    ['create_note', { notebook, folder, content: '---\nname: Nova\n---\n\n# Nova\n' }],
    ['update_note', { notebook, note, content: '# Lei 14.133\n', baseRevision: 'v3' }],
  ])('%s hands the note, the guidance or the template over as an object', async (name, args) => {
    // ChatGPT answers {} for a text block whose JSON carries a top-level content.
    const result = await gateways().call(name, args, caller);
    expect(result.isError).toBe(false);
    expect(result.structuredContent).toBeDefined();
    expect(result.structuredContent?.['content']).toEqual(expect.any(String));
    expect(result.structuredContent).toEqual(objectOfText(result));
  });

  it('keeps the text block for a client that reads only content', async () => {
    const result = await gateways().call('read_note', { notebook, note }, caller);
    expect(result.content).toHaveLength(1);
    expect(JSON.parse(result.content[0]?.text ?? '')).toMatchObject({ content: '# Lei 14.133' });
  });

  it('carries structuredContent through the transport', async () => {
    const token: VerifiedAgentToken = {
      sub: 'user-1',
      clientId: 'https://chatgpt.com/mcp',
      subscriptionId: caller.subscriptionId,
      payload: {},
    };
    const response = await handleMcpRequest(
      {
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: { name: 'read_note', arguments: { notebook, note } },
      },
      token,
      gateways(),
    );
    const answer = (response as { result: { structuredContent?: Record<string, unknown> } }).result;
    expect(answer.structuredContent).toMatchObject({ noteId: note, revision: 'v3' });
  });

  it('gives no structuredContent to a plain text answer', async () => {
    const result = await gateways().call('get_notebook_context', { notebook }, caller);
    expect(result.structuredContent).toBeUndefined();
  });

  /** A value of the type an argument declares, enough for the fakes to answer. */
  function sample(schema: Record<string, unknown>): unknown {
    if (Array.isArray(schema['enum'])) return schema['enum'][0];
    const type = Array.isArray(schema['type']) ? schema['type'][0] : schema['type'];
    switch (type) {
      case 'number':
      case 'integer':
        return 1;
      case 'boolean':
        return true;
      case 'array':
        return [];
      case 'object':
        return {};
      case 'null':
        return null;
      default:
        return note;
    }
  }

  it('holds for every tool the fakes answer, so a new tool cannot miss it', async () => {
    let answered = 0;
    for (const tool of TOOL_CATALOG) {
      const schema = tool.inputSchema as {
        properties: Record<string, Record<string, unknown>>;
        required: string[];
      };
      const args = Object.fromEntries(
        schema.required.map((name) => [name, sample(schema.properties[name] ?? {})]),
      );
      const result = await gateways()
        .call(tool.name, args, caller)
        .catch(() => undefined);
      if (!result || result.isError) continue;
      const object = objectOfText(result);
      if (object === undefined) continue;
      answered += 1;
      expect({ tool: tool.name, structured: result.structuredContent }).toEqual({
        tool: tool.name,
        structured: object,
      });
    }
    // The sweep only proves something while it reaches the tools that answer JSON.
    expect(answered).toBeGreaterThanOrEqual(10);
  });
});

describe('tags (#601)', () => {
  const listed = [
    {
      notebookId: '01JBQ2X00000000000000000V1',
      name: 'Normas',
      description: '',
      noteCount: 1,
      ownership: 'own',
      tags: ['Environment:Production'],
      personalTags: [],
    },
    {
      notebookId: '01JBQ2X00000000000000000V2',
      name: 'Rascunhos',
      description: '',
      noteCount: 1,
      ownership: 'own',
      tags: ['environment:staging'],
      personalTags: ['college'],
    },
    {
      notebookId: '01JBQ2X00000000000000000V3',
      name: 'Receitas',
      description: '',
      noteCount: 1,
      ownership: 'shared',
      owner: 'o@example.com',
      access: 'reader',
      tags: [],
      personalTags: ['College'],
    },
  ];
  const names = (result: { content: Array<{ text?: string }> }) =>
    (JSON.parse(result.content[0]?.text ?? '[]') as Array<{ name: string }>).map(
      (each) => each.name,
    );

  it('lists only the notebooks that carry the tags, their own or personal, whatever their case', async () => {
    const adapter = gateways({ knowledge: { listNotebooks: async () => listed } });
    expect(
      names(await adapter.call('list_notebooks', { tags: ['environment:production'] }, caller)),
    ).toEqual(['Normas']);
    expect(names(await adapter.call('list_notebooks', { tags: ['environment:'] }, caller))).toEqual(
      ['Normas', 'Rascunhos'],
    );
    expect(names(await adapter.call('list_notebooks', { tags: ['college'] }, caller))).toEqual([
      'Rascunhos',
      'Receitas',
    ]);
    expect(
      names(await adapter.call('list_notebooks', { tags: ['environment:', 'college'] }, caller)),
    ).toEqual(['Rascunhos']);
    const none = await adapter.call('list_notebooks', { tags: ['school'] }, caller);
    expect(none.content[0]?.text).toContain('No notebook');
    expect((await adapter.call('list_notebooks', { tags: ['a:b:c'] }, caller)).isError).toBe(true);
  });

  it("sets the notebook's tags as they are kept, and refuses what is no tag", async () => {
    const asked: unknown[] = [];
    const adapter = gateways({
      knowledge: {
        setTags: async (_caller: unknown, _notebook: string, tags: string[]) => {
          asked.push(tags);
          return tags;
        },
      },
    });
    const set = await adapter.call(
      'set_tags',
      { notebook: '01JBQ2X00000000000000000V1', tags: [' semester : 1 ', 'Semester:1'] },
      caller,
    );
    expect(set.isError).toBe(false);
    expect(asked).toEqual([['semester:1']]);
    expect(JSON.parse(set.content[0]?.text ?? '{}')).toEqual({ tags: ['semester:1'] });
    const refused = await adapter.call(
      'set_tags',
      { notebook: '01JBQ2X00000000000000000V1', tags: ['a,b'] },
      caller,
    );
    expect(refused.isError).toBe(true);
    expect(asked).toHaveLength(1);
  });

  it('searches the community by tags, every one answering, and shows the tags of each model (#651)', async () => {
    const searched: unknown[] = [];
    const adapter = gateways({
      knowledge: {
        searchCommunity: async (_caller: unknown, query: unknown) => {
          searched.push(query);
          return [{ publicId: '01JBQ2X00000000000000000P1', tags: ['area:procurement'] }];
        },
      },
    });
    const found = await adapter.call(
      'search_community_models',
      { tags: [' Area : ', 'school'] },
      caller,
    );
    expect(found.isError).toBe(false);
    expect(searched).toEqual([{ text: '', language: null, tags: ['Area:', 'school'] }]);
    expect(JSON.parse(found.content[0]?.text ?? '{}')).toEqual({
      models: [{ publicId: '01JBQ2X00000000000000000P1', tags: ['area:procurement'] }],
    });
    const refused = await adapter.call('search_community_models', { tags: ['a:b:c'] }, caller);
    expect(refused.isError).toBe(true);
    expect(refused.content[0]?.text).toContain('is no tag');
    const notAList = await adapter.call('search_community_models', { tags: [1] }, caller);
    expect(notAList.content[0]?.text).toContain('search_community_models takes tags');
    expect(searched).toHaveLength(1);
  });
});

describe("the notebook's style through the connector (#493, RN-AGT-071)", () => {
  it('says the style in get_notebook_context, and how to change it', async () => {
    const answer =
      (
        await gateways().call(
          'get_notebook_context',
          { notebook: '01JBQ2X00000000000000000V1' },
          caller,
        )
      ).content[0]?.text ?? '';
    expect(answer).toContain('## Style');
    expect(answer).toContain('- Font: sans');
    // Justified text breaks no word unless the style says so (#498).
    expect(answer).toContain('justified text breaks no word');
    expect(answer).toContain('set_style');
    // Before the revisions, which close the context.
    expect(answer.indexOf('## Style')).toBeLessThan(answer.indexOf('## Context revisions'));
  });

  it('changes only the settings named, and answers the style as it now is', async () => {
    const asked: unknown[] = [];
    const adapter = gateways({
      knowledge: {
        setStyle: async (_caller: unknown, _notebook: string, style: Record<string, unknown>) => {
          asked.push(style);
          return { ...DEFAULT_NOTEBOOK_STYLE, ...style };
        },
      },
    });
    const result = await adapter.call(
      'set_style',
      { notebook: '01JBQ2X00000000000000000V1', text: 'justify', appendixOrientation: null },
      caller,
    );
    expect(result.isError).toBe(false);
    expect(asked).toEqual([{ text: 'justify', appendixOrientation: null }]);
    expect(JSON.parse(result.content[0]?.text ?? '{}')).toEqual({
      style: { ...DEFAULT_NOTEBOOK_STYLE, text: 'justify' },
    });
  });

  it('sets the properties, the contents and the numbering of every note, and says them in the context (#530, #521, #535)', async () => {
    const asked: unknown[] = [];
    const adapter = gateways({
      knowledge: {
        setStyle: async (_caller: unknown, _notebook: string, style: Record<string, unknown>) => {
          asked.push(style);
          return { ...DEFAULT_NOTEBOOK_STYLE, ...style };
        },
      },
    });
    const properties = { print: { place: 'end', keys: ['status', 'data'], title: 'Registro' } };
    const contents = { headings: { depth: 2 }, print: { place: 'start' }, screen: 'none' };
    const result = await adapter.call(
      'set_style',
      { notebook: '01JBQ2X00000000000000000V1', properties, contents, numbering: 'decimal' },
      caller,
    );
    expect(result.isError).toBe(false);
    expect(asked).toEqual([{ properties, contents, numbering: 'decimal' }]);
    // An agent whose list of tools is older still says cover, end or none.
    await adapter.call(
      'set_style',
      { notebook: '01JBQ2X00000000000000000V1', properties: 'none' },
      caller,
    );
    expect(asked[1]).toEqual({ properties: { print: 'none' } });

    const styled = styleSection({
      ...DEFAULT_NOTEBOOK_STYLE,
      properties: properties as never,
      contents: contents as never,
      numbering: 'decimal',
    });
    expect(styled).toContain(JSON.stringify(properties));
    expect(styled).toContain(JSON.stringify(contents));
    expect(styled).toContain('headings numbered 1, 1.1, 1.2');
    const plain = styleSection(DEFAULT_NOTEBOOK_STYLE);
    expect(plain).toContain('every key at the top, on the screen and in print');
    expect(plain).toContain("none, only a note's own `contents` block draws one");
    expect(plain).toContain('headings not numbered');
    expect(plain).not.toContain('opens a page');
    expect(
      styleSection({ ...DEFAULT_NOTEBOOK_STYLE, contents: contents as never, contentsPages: true }),
    ).toContain('printed, each list of a contents opens a page, and so does the text after it');
  });

  it('sets a contents that lists the listings and the equations of every note (#564)', async () => {
    const asked: unknown[] = [];
    const adapter = gateways({
      knowledge: {
        setStyle: async (_caller: unknown, _notebook: string, style: Record<string, unknown>) => {
          asked.push(style);
          return { ...DEFAULT_NOTEBOOK_STYLE, ...style };
        },
      },
    });
    const contents = { print: { listings: { title: 'Code' }, equations: {} } };
    const result = await adapter.call(
      'set_style',
      { notebook: '01JBQ2X00000000000000000V1', contents },
      caller,
    );
    expect(result.isError).toBe(false);
    expect(asked).toEqual([{ contents }]);
    const refused = await adapter.call(
      'set_style',
      { notebook: '01JBQ2X00000000000000000V1', contents: { listings: { depth: 2 } } },
      caller,
    );
    expect(refused.isError).toBe(true);
    const described = JSON.stringify(TOOL_CATALOG.find((tool) => tool.name === 'set_style'));
    expect(described).toContain('listings');
    expect(described).toContain('equations');
    expect(styleSection(DEFAULT_NOTEBOOK_STYLE)).toContain(
      'headings, figures, tables, listings, equations or attachments',
    );
  });

  it('refuses a value it cannot take, a setting it does not have, and a call that names none', async () => {
    let called = false;
    const adapter = gateways({
      knowledge: {
        setStyle: async () => {
          called = true;
          return DEFAULT_NOTEBOOK_STYLE;
        },
      },
    });
    for (const args of [{ text: 'justified' }, { colour: 'blue' }, {}]) {
      const result = await adapter.call(
        'set_style',
        { notebook: '01JBQ2X00000000000000000V1', ...args },
        caller,
      );
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text ?? '').toContain('printTables');
    }
    expect(called).toBe(false);
  });
});

describe('what an agent does is recorded for the notebook graph (#495, RN-AGT-072)', () => {
  const NOTEBOOK = '01JBQ2X00000000000000000V1';
  const recording = (fail = false) => {
    const recorded: Array<{ notebook: string; activity: Record<string, unknown> }> = [];
    return {
      recorded,
      discovery: {
        recordActivity: async (
          _caller: unknown,
          notebook: string,
          activity: Record<string, unknown>,
        ) => {
          if (fail) throw new Error('the activity route is down');
          recorded.push({ notebook, activity });
        },
      },
    };
  };

  it('records a read with its tool, its note and the person the connector acts for', async () => {
    const { recorded, discovery } = recording();
    const adapter = gateways({ discovery });
    await adapter.call(
      'read_note',
      { notebook: NOTEBOOK, note: '01JBQ2X00000000000000000N1' },
      { ...caller, email: 'heitor.rapcinski@example.com' },
    );
    expect(recorded).toEqual([
      {
        notebook: NOTEBOOK,
        activity: expect.objectContaining({
          kind: 'read',
          tool: 'read_note',
          noteId: '01JBQ2X00000000000000000N1',
          person: 'Heitor',
        }),
      },
    ]);
  });

  it('records a search once it answered, with the notes it found, and none for one refused (#506)', async () => {
    const { recorded, discovery } = recording();
    const hit = (noteId: string) => ({
      noteId,
      name: noteId,
      folderId: '01JBQ2X00000000000000000F1',
      section: null,
      excerpt: '',
      score: 1,
    });
    await gateways({
      discovery,
      knowledge: {
        searchNotes: async () => [
          hit('01JBQ2X00000000000000000N2'),
          hit('01JBQ2X00000000000000000N1'),
        ],
      },
    }).call('search_notes', { notebook: NOTEBOOK, query: 'reunião' }, caller);
    expect(recorded.map((each) => each.activity)).toEqual([
      expect.objectContaining({
        kind: 'read',
        tool: 'search_notes',
        query: 'reunião',
        noteIds: ['01JBQ2X00000000000000000N2', '01JBQ2X00000000000000000N1'],
      }),
    ]);

    recorded.length = 0;
    await gateways({
      discovery,
      knowledge: {
        searchNotes: async () => {
          throw new GatewayError('VALIDATION', 'a malformed query');
        },
      },
    }).call('search_notes', { notebook: NOTEBOOK, query: 'status:(' }, caller);
    expect(recorded.map((each) => each.activity)).toEqual([
      expect.objectContaining({ kind: 'read', tool: 'search_notes', noteIds: [] }),
    ]);
  });

  it('records the table, the dashboard and the file a tool names, for the graph to light (#502)', async () => {
    const { recorded, discovery } = recording();
    const missing = async () => {
      throw new GatewayError('NOT_FOUND', 'not found');
    };
    const adapter = gateways({
      discovery,
      knowledge: {
        queryTable: missing,
        readDashboard: missing,
        readFile: missing,
        listFiles: missing,
        fileLink: missing,
      },
    });
    await adapter.call('query_table', { notebook: NOTEBOOK, table: 'Gastos' }, caller);
    await adapter.call('read_dashboard', { notebook: NOTEBOOK, dashboard: 'Painel' }, caller);
    await adapter.call(
      'read_file',
      { notebook: NOTEBOOK, file: '01jbq2x00000000000000000f9' },
      caller,
    );
    expect(recorded.map((each) => each.activity)).toEqual([
      expect.objectContaining({ kind: 'read', tool: 'query_table', table: 'Gastos' }),
      expect.objectContaining({ kind: 'read', tool: 'read_dashboard', dashboard: 'Painel' }),
      expect.objectContaining({
        kind: 'read',
        tool: 'read_file',
        fileId: '01JBQ2X00000000000000000F9',
      }),
    ]);
  });

  it('records a write once it succeeded, naming the note it created, and nothing for one refused', async () => {
    const { recorded, discovery } = recording();
    await gateways({ discovery }).call(
      'create_note',
      { notebook: NOTEBOOK, folder: '01JBQ2X00000000000000000F1', content: '---\nname: X\n---\n' },
      caller,
    );
    expect(recorded).toHaveLength(1);
    expect(recorded[0]?.activity).toMatchObject({ kind: 'write', tool: 'create_note' });
    expect(typeof recorded[0]?.activity['noteId']).toBe('string');

    recorded.length = 0;
    await gateways({
      discovery,
      knowledge: {
        createNote: async () => {
          throw new GatewayError('VALIDATION', 'refused');
        },
      },
    }).call(
      'create_note',
      { notebook: NOTEBOOK, folder: '01JBQ2X00000000000000000F1', content: '---\nname: X\n---\n' },
      caller,
    );
    expect(recorded).toEqual([]);
  });

  it('never leaves a refused record of a read unhandled, which would end the function', async () => {
    const unhandled: unknown[] = [];
    const listen = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', listen);
    try {
      const adapter = gateways({
        discovery: {
          // The core refuses at once, while the tool is still running.
          recordActivity: () => Promise.reject(new GatewayError('FORBIDDEN', 'Notebook not found')),
        },
        knowledge: {
          readNote: async () => {
            await new Promise((resolve) => setTimeout(resolve, 20));
            throw new GatewayError('NOT_FOUND', 'Note not found');
          },
        },
      });
      const result = await adapter.call(
        'read_note',
        { notebook: NOTEBOOK, note: '01JBQ2X00000000000000000N1' },
        caller,
      );
      expect(result.isError).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', listen);
    }
  });

  it('records nothing for a tool that names no notebook, and a record that fails never fails the tool', async () => {
    const quiet = recording();
    await gateways({ discovery: quiet.discovery }).call('list_notebooks', {}, caller);
    expect(quiet.recorded).toEqual([]);

    const failing = recording(true);
    const result = await gateways({ discovery: failing.discovery }).call(
      'get_notebook_context',
      { notebook: NOTEBOOK },
      caller,
    );
    expect(result.isError).toBe(false);
  });
});

describe('every write runs in a Work session (#577, RN-AGT-075)', () => {
  const NOTEBOOK = '01JBQ2X00000000000000000V1';
  const FOLDER = '01JBQ2X00000000000000000F1';
  const OWN = '01JBQ2X0000000000000000WS9';

  /** A gate that records what it was asked, and refuses what `refuse` says. */
  function gate(refuse?: (call: Record<string, unknown>) => GatewayError | null) {
    const calls: Array<{ session: string; call: Record<string, unknown> }> = [];
    return {
      calls,
      work: {
        begin: async () => planned({ sessionId: OWN }),
        addIntent: async () => planned({ sessionId: OWN }),
        record: async (_who: AgentCaller, session: string, call: Record<string, unknown>) => {
          calls.push({ session, call });
          const refusal = refuse?.(call);
          if (refusal) throw refusal;
          return { sessionId: session, intent: 0 };
        },
        finish: async () => planned({ sessionId: OWN }),
      },
    };
  }

  it('takes a session on every write but the session’s own, and on the reads it waits on', () => {
    const released = new Set(Object.values(WORK_KIND_SPECS).flatMap((kind) => kind.releases));
    const writes = TOOL_CATALOG.filter((tool) => tool.annotations.readOnlyHint !== true);
    for (const tool of writes) {
      const { required } = argumentsOf(tool);
      if (['begin_work', 'add_intent', 'finish_work'].includes(tool.name)) continue;
      // Every write is released by a kind, or no plan could ever let it through.
      expect(released.has(tool.name), tool.name).toBe(true);
      expect(required.has('session'), tool.name).toBe(true);
      expect(SESSION_WRITES.has(tool.name)).toBe(true);
    }
    for (const name of ['get_skill', 'get_notebook_context', 'get_template']) {
      const tool = TOOL_CATALOG.find((each) => each.name === name);
      expect(tool && argumentsOf(tool).names).toContain('session');
      expect(tool && argumentsOf(tool).required.has('session')).toBe(false);
    }
  });

  it('refuses a write with no session, saying how to open one, and writes nothing', async () => {
    let written = false;
    const { work, calls } = gate();
    const adapter = gateways({
      inSession: false,
      work,
      knowledge: {
        createNote: async () => {
          written = true;
          return {};
        },
      },
    });
    const answer = await adapter.call(
      'create_note',
      { notebook: NOTEBOOK, folder: FOLDER, content: '---\nname: Nova\n---\n' },
      caller,
    );
    expect(answer.isError).toBe(true);
    expect(answer.content[0]?.text).toContain('WORK_SESSION_REQUIRED');
    expect(answer.content[0]?.text).toContain('begin_work');
    expect(answer.content[0]?.text).toContain('`write-notes`');
    expect(written).toBe(false);
    expect(calls).toEqual([]);
  });

  it('checks a write before it runs, forwards the session, and records the step after', async () => {
    const forwarded: Array<string | undefined> = [];
    const { work, calls } = gate();
    const adapter = gateways({
      inSession: false,
      work,
      knowledge: {
        createNote: async (who: AgentCaller) => {
          forwarded.push(who.workSession);
          return {
            noteId: '01JBQ2X00000000000000000N2',
            name: 'Nova',
            content: '# Nova',
            revision: 'v1',
            updatedAt: '2026-12-03T10:00:00.000Z',
          };
        },
      },
    });
    const answer = await adapter.call(
      'create_note',
      { notebook: NOTEBOOK, folder: FOLDER, content: '---\nname: Nova\n---\n', session: OWN },
      caller,
    );
    expect(answer.isError).toBe(false);
    expect(forwarded).toEqual([OWN]);
    expect(calls).toEqual([
      {
        session: OWN,
        call: { phase: 'check', tool: 'create_note', notebook: NOTEBOOK, folder: FOLDER },
      },
      {
        session: OWN,
        call: { phase: 'done', tool: 'create_note', notebook: NOTEBOOK, folder: FOLDER, intent: 0 },
      },
    ]);
  });

  it('records the notebook a write created, which joins its intent', async () => {
    const { work, calls } = gate();
    const adapter = gateways({ inSession: false, work });
    await adapter.call(
      'create_notebook',
      { name: 'Achados', description: 'Achados de auditoria', session: OWN },
      caller,
    );
    expect(calls.at(-1)?.call).toEqual({
      phase: 'done',
      tool: 'create_notebook',
      intent: 0,
      createdNotebook: '01JBQ2X00000000000000000V2',
    });
  });

  it('answers a write outside the plan with the intent to add, and writes nothing', async () => {
    let written = false;
    const { work } = gate(
      () =>
        new GatewayError('PRECONDITION_FAILED', 'create_table is not in the plan.', {
          reason: 'outside-plan',
          tool: 'create_table',
        }),
    );
    const adapter = gateways({
      inSession: false,
      work,
      knowledge: {
        createTable: async () => {
          written = true;
          return {};
        },
      },
    });
    const answer = await adapter.call(
      'create_table',
      {
        notebook: NOTEBOOK,
        name: 'gastos',
        schema: { type: 'object', properties: {} },
        session: OWN,
      },
      caller,
    );
    expect(answer.isError).toBe(true);
    const said = answer.content[0]?.text ?? '';
    expect(said).toContain('PRECONDITION_FAILED: create_table is not in the plan.');
    expect(said).toContain('`keep-tables`');
    expect(said).toContain(`add_intent(session: "${OWN}"`);
    expect(written).toBe(false);
  });

  it('answers a write before its reads with each read as the call that makes it', async () => {
    const { work } = gate(
      () =>
        new GatewayError('PRECONDITION_FAILED', 'create_note waits on reads.', {
          reason: 'reads-missing',
          missing: [`context:${NOTEBOOK}`, `template:${NOTEBOOK}/${FOLDER}`, 'skill:keep-files'],
        }),
    );
    const adapter = gateways({ inSession: false, work });
    const said =
      (
        await adapter.call(
          'create_note',
          { notebook: NOTEBOOK, folder: FOLDER, content: '---\nname: Nova\n---\n', session: OWN },
          caller,
        )
      ).content[0]?.text ?? '';
    expect(said).toContain(`get_notebook_context(notebook: "${NOTEBOOK}", session: "${OWN}")`);
    expect(said).toContain(
      `get_template(notebook: "${NOTEBOOK}", folder: "${FOLDER}", session: "${OWN}")`,
    );
    expect(said).toContain(`get_skill(name: "keep-files", session: "${OWN}")`);
  });

  it('records a read made with the session, and says so when it could not', async () => {
    const { work, calls } = gate();
    const adapter = gateways({ inSession: false, work });
    const read = await adapter.call(
      'get_notebook_context',
      { notebook: NOTEBOOK, session: OWN },
      caller,
    );
    expect(read.isError).toBe(false);
    await adapter.call('get_skill', { name: 'keep-files', session: OWN }, caller);
    expect(calls.map((each) => each.call)).toEqual([
      { phase: 'read', tool: 'get_notebook_context', notebook: NOTEBOOK },
      { phase: 'read', tool: 'get_skill', skill: 'keep-files' },
    ]);
    // A read with no session is a read, and records nothing.
    await adapter.call('get_notebook_context', { notebook: NOTEBOOK }, caller);
    expect(calls).toHaveLength(2);

    const closed = gate(
      () => new GatewayError('PRECONDITION_FAILED', 'The session is closed.', { reason: 'closed' }),
    );
    const late = await gateways({ inSession: false, work: closed.work }).call(
      'get_notebook_context',
      { notebook: NOTEBOOK, session: OWN },
      caller,
    );
    expect(late.isError).toBe(false);
    expect(late.content.at(-1)?.text).toContain(`The Work session ${OWN} did not record this read`);
  });

  it('opens a session with the reads each intent waits on, and the probe for a file', async () => {
    const adapter = new McpToolAdapter(
      {
        discovery: {},
        work: {
          begin: async (_who: AgentCaller, intent: Record<string, unknown>) => {
            expect(intent).toEqual({
              kind: 'keep-files',
              description: 'A photo',
              notebooks: [NOTEBOOK],
            });
            return planned({
              intents: [
                {
                  kind: 'keep-files',
                  description: 'A photo',
                  notebooks: [NOTEBOOK],
                  profile: null,
                  releases: ['begin_file_upload'],
                  steps: [
                    {
                      id: 'read-skill',
                      does: 'Read the skill keep-files',
                      done: false,
                      missing: ['skill:keep-files'],
                    },
                  ],
                  ran: [],
                  addedAt: '2026-12-03T10:00:00.000Z',
                },
              ],
            });
          },
        },
      } as never,
      PRODUCTION_DEFAULT,
      'https://uploads.memorysmith.app',
    );
    const said =
      (
        await adapter.call(
          'begin_work',
          { kind: 'keep-files', description: 'A photo', notebooks: [NOTEBOOK] },
          caller,
        )
      ).content[0]?.text ?? '';
    expect(said).toContain(`# Work session \`${SESSION}\``);
    expect(said).toContain(`get_skill(name: "keep-files", session: "${SESSION}")`);
    expect(said).toContain(`https://uploads.memorysmith.app${UPLOAD_PROBE.path}`);
  });

  it('closes a session partial, telling what was left and what the trail recorded of it', async () => {
    const adapter = gateways({
      inSession: false,
      work: {
        finish: async () =>
          planned({
            status: 'closed',
            result: 'partial',
            summary: 'Kept the photo',
            pending: [
              {
                intent: 0,
                kind: 'write-notes',
                steps: [
                  { id: 'write', does: 'Write the notes', done: false, tools: ['create_note'] },
                ],
              },
            ],
          }),
      },
      audit: {
        activity: async () => [
          {
            occurredAt: '2026-12-03T10:01:00.000Z',
            type: 'FileKept',
            subject: 'FILE',
            subjectId: 'F1',
            workSession: SESSION,
          },
          {
            occurredAt: '2026-12-03T10:02:00.000Z',
            type: 'NoteCreated',
            subject: 'NOTE',
            subjectId: 'N9',
            workSession: null,
          },
        ],
      },
    });
    const said =
      (await adapter.call('finish_work', { session: SESSION, summary: 'Kept the photo' }, caller))
        .content[0]?.text ?? '';
    expect(said).toContain(': partial');
    expect(said).toContain('[ ] Write the notes');
    expect(said).toContain('FileKept `F1`');
    expect(said).not.toContain('N9');
  });

  it('names the agent profile an event of a profile wrote, and says when it was created (#592)', async () => {
    const adapter = gateways({
      inSession: false,
      work: {
        finish: async () => planned({ status: 'closed', result: 'done', summary: 'Roles' }),
      },
      audit: {
        activity: async () => [
          {
            occurredAt: '2026-12-03T10:01:00.000Z',
            type: 'AgentProfileUpdated',
            subject: 'NOTEBOOK',
            subjectId: 'NB1',
            workSession: SESSION,
            profile: 'Alfred',
            created: true,
          },
          {
            occurredAt: '2026-12-03T10:02:00.000Z',
            type: 'AgentProfileDeleted',
            subject: 'NOTEBOOK',
            subjectId: 'NB1',
            workSession: SESSION,
            profile: 'Alfred',
          },
        ],
      },
    });
    const said =
      (await adapter.call('finish_work', { session: SESSION, summary: 'Roles' }, caller)).content[0]
        ?.text ?? '';
    expect(said).toContain('AgentProfileUpdated agent profile `Alfred`, created');
    expect(said).toContain('AgentProfileDeleted agent profile `Alfred`');
    expect(said).not.toContain('AgentProfileDeleted agent profile `Alfred`, created');
    expect(said).not.toContain('AgentProfileUpdated `NB1`');
  });

  it('says in whoami and in the handshake that every write runs in one', async () => {
    const said = (await gateways().call('whoami', {}, caller)).content[0]?.text ?? '';
    expect(said).toContain('## Every write runs in a Work session');
    for (const kind of WORK_KINDS) expect(said).toContain(`\`${kind}\``);
    expect(serverInstructions(PRODUCTION_DEFAULT)).toContain('`begin_work`');
  });
});

describe('the agent profiles of a notebook (#586, RN-AGT-082, RN-AGT-083)', () => {
  const NOTEBOOK = '01JBQ2X00000000000000000V1';
  const OWN = '01JBQ2X0000000000000000WS9';
  const SMITH = '## Role\n\nA financial auditor.\n\n## Limits\n\nStops and asks.';

  it('are written in four parts as design-notebook teaches, and derive-model keeps them', () => {
    const design = skillNamed('design-notebook')?.body ?? '';
    for (const part of [
      '**Role**',
      '**Knowledge\n  context**',
      '**Behavioral constraints**',
      '**Limits**',
    ]) {
      expect(design).toContain(part);
    }
    expect(design).toContain('**The agent profiles it needs.** Ask the person');
    expect(design).toContain('**Leave the rules of the notebook in the guidance.**');
    expect(skillNamed('derive-model')?.body).toContain("keep each profile's four");
  });

  it('are listed, read, declared and deleted through the connector', async () => {
    const written: unknown[] = [];
    const deletedNames: string[] = [];
    const adapter = gateways({
      knowledge: {
        agentProfiles: async () => [
          { name: 'Smith', description: 'An auditor', revision: 'r1', updatedAt: 'now' },
        ],
        agentProfile: async (_who: AgentCaller, _notebook: string, name: string) => ({
          name: 'Smith',
          description: `An auditor, asked as ${name}`,
          revision: 'r1',
          updatedAt: 'now',
          content: SMITH,
        }),
        setAgentProfile: async (
          _who: AgentCaller,
          notebook: string,
          name: string,
          input: unknown,
        ) => {
          written.push({ notebook, name, input });
          return { name, description: 'An auditor', revision: 'r2', updatedAt: 'now' };
        },
        deleteAgentProfile: async (_who: AgentCaller, _notebook: string, name: string) => {
          deletedNames.push(name);
        },
      },
    });
    const listed = await adapter.call('list_agent_profiles', { notebook: NOTEBOOK }, caller);
    expect(listed.content[0]?.text).toContain('"name": "Smith"');
    const read = await adapter.call(
      'get_agent_profile',
      { notebook: NOTEBOOK, name: 'smith' },
      caller,
    );
    expect(read.content[0]?.text).toContain('A financial auditor');
    const set = await adapter.call(
      'set_agent_profile',
      {
        notebook: NOTEBOOK,
        name: 'Smith',
        description: 'An auditor',
        content: SMITH,
        baseRevision: null,
      },
      caller,
    );
    expect(set.isError).toBe(false);
    expect(written).toEqual([
      {
        notebook: NOTEBOOK,
        name: 'Smith',
        input: { description: 'An auditor', content: SMITH, baseRevision: null },
      },
    ]);
    const deleted = await adapter.call(
      'delete_agent_profile',
      { notebook: NOTEBOOK, name: 'Smith' },
      caller,
    );
    expect(deleted.content[0]?.text).toContain('no longer declares the agent profile Smith');
    // Typed in another case, the answer still names it as the notebook declares it (#592).
    const shouted = await adapter.call(
      'delete_agent_profile',
      { notebook: NOTEBOOK, name: 'SMITH' },
      caller,
    );
    expect(shouted.content[0]?.text).toContain('no longer declares the agent profile Smith.');
    expect(shouted.content[0]?.text).not.toContain('SMITH');
    expect(deletedNames).toEqual(['Smith', 'Smith']);
    for (const name of ['set_agent_profile', 'delete_agent_profile']) {
      expect(WORK_KIND_SPECS['design-notebook'].releases).toContain(name);
      expect(SESSION_WRITES.has(name)).toBe(true);
    }
    const getter = TOOL_CATALOG.find((each) => each.name === 'get_agent_profile');
    expect(getter && argumentsOf(getter).required.has('session')).toBe(false);
  });

  it('begins work as a profile: the answer carries its definition, read for the session', async () => {
    const recorded: unknown[] = [];
    const intent = {
      kind: 'write-notes' as const,
      description: 'Audit the entries',
      notebooks: [NOTEBOOK],
      profile: 'Smith',
      releases: ['create_note'],
      steps: [
        {
          id: 'read-profile',
          does: 'Read the agent profile the intent works as',
          done: false,
          missing: [`profile:${NOTEBOOK}/smith`],
        },
      ],
      ran: [],
      addedAt: '2026-12-03T10:00:00.000Z',
    };
    const adapter = gateways({
      inSession: false,
      knowledge: {
        agentProfile: async () => ({
          name: 'Smith',
          description: 'An auditor',
          revision: 'r1',
          updatedAt: 'now',
          content: SMITH,
        }),
      },
      work: {
        begin: async (_who: AgentCaller, asked: Record<string, unknown>) => {
          expect(asked['profile']).toBe('smith');
          return planned({ sessionId: OWN, intents: [intent] });
        },
        record: async (_who: AgentCaller, session: string, call: unknown) => {
          recorded.push({ session, call });
          return { sessionId: session, intent: null };
        },
      },
    });
    const said =
      (
        await adapter.call(
          'begin_work',
          { kind: 'write-notes', description: 'Audit', notebooks: [NOTEBOOK], profile: 'smith' },
          caller,
        )
      ).content[0]?.text ?? '';
    expect(said).toContain('Works as the agent profile **Smith**: pass `profile: "Smith"`');
    expect(said).toContain('## You work as Smith');
    expect(said).toContain('A financial auditor.');
    expect(said).toContain('[x] Read the agent profile the intent works as');
    expect(said).not.toContain('get_agent_profile(notebook');
    expect(recorded).toEqual([
      {
        session: OWN,
        call: { phase: 'read', tool: 'get_agent_profile', notebook: NOTEBOOK, profile: 'Smith' },
      },
    ]);
  });

  it('writes as the profile the gate matched, beside the session', async () => {
    let seen: AgentCaller | null = null;
    const adapter = gateways({
      inSession: false,
      work: {
        record: async (_who: AgentCaller, session: string, call: Record<string, unknown>) => ({
          sessionId: session,
          intent: call['phase'] === 'check' ? 0 : null,
          profile: call['phase'] === 'check' ? 'Smith' : null,
        }),
      },
      knowledge: {
        createNote: async (who: AgentCaller) => {
          seen = who;
          return {
            noteId: '01JBQ2X00000000000000000N2',
            name: 'Nova',
            content: '# Nova',
            revision: 'v1',
            updatedAt: 'now',
          };
        },
      },
    });
    await adapter.call(
      'create_note',
      {
        notebook: NOTEBOOK,
        folder: '01JBQ2X00000000000000000F1',
        content: '---\nname: Nova\n---\n',
        session: OWN,
      },
      caller,
    );
    expect(seen).toMatchObject({ workSession: OWN, agentProfile: 'Smith' });
  });

  it('asks the gate for the intent of the profile a write names, and credits its step to it (#710)', async () => {
    const recorded: Array<Record<string, unknown>> = [];
    let seen: AgentCaller | null = null;
    const adapter = gateways({
      inSession: false,
      work: {
        record: async (_who: AgentCaller, session: string, call: Record<string, unknown>) => {
          recorded.push(call);
          return {
            sessionId: session,
            intent: 1,
            profile: call['phase'] === 'check' ? 'Sommelier' : null,
          };
        },
      },
      knowledge: {
        createNote: async (who: AgentCaller) => {
          seen = who;
          return {
            noteId: '01JBQ2X00000000000000000N2',
            name: 'Nova',
            content: '# Nova',
            revision: 'v1',
            updatedAt: 'now',
          };
        },
      },
    });
    await adapter.call(
      'create_note',
      {
        notebook: NOTEBOOK,
        folder: '01JBQ2X00000000000000000F1',
        content: '---\nname: Nova\n---\n',
        session: OWN,
        profile: 'sommelier',
      },
      caller,
    );
    expect(recorded).toEqual([
      expect.objectContaining({ phase: 'check', tool: 'create_note', profile: 'sommelier' }),
      expect.objectContaining({
        phase: 'done',
        tool: 'create_note',
        profile: 'Sommelier',
        intent: 1,
      }),
    ]);
    expect(seen).toMatchObject({ workSession: OWN, agentProfile: 'Sommelier' });
  });

  it('answers a write that names no profile, among intents of several, with the profiles to name (#710)', async () => {
    const adapter = gateways({
      inSession: false,
      work: {
        record: async () => {
          throw new GatewayError('PRECONDITION_FAILED', 'create_note is released by several.', {
            reason: 'profile-required',
            tool: 'create_note',
            profiles: ['Enologo', 'Sommelier'],
          });
        },
      },
    });
    const said =
      (
        await adapter.call(
          'create_note',
          { notebook: NOTEBOOK, folder: '01JBQ2X00000000000000000F1', content: 'x', session: OWN },
          caller,
        )
      ).content[0]?.text ?? '';
    expect(said).toContain('`profile: "Enologo"` or `profile: "Sommelier"`');
    expect(said).toContain('Nothing was done.');
  });

  it('takes the profile on every write (#710)', () => {
    for (const tool of TOOL_CATALOG.filter((each) => SESSION_WRITES.has(each.name))) {
      const { names, required } = argumentsOf(tool);
      expect(names, tool.name).toContain('profile');
      expect(required.has('profile'), tool.name).toBe(false);
    }
  });

  it('says a session is the work of the assistant that opened it (#711)', () => {
    const addIntent = TOOL_CATALOG.find((each) => each.name === 'add_intent');
    expect(addIntent?.description).toContain('Never add one to a session you did not open');
    expect(serverInstructions(PRODUCTION_DEFAULT)).toContain(
      'never add an intent to one you did\nnot open',
    );
  });
});

describe('a note links to a dashboard of its notebook (§5.10, #721)', () => {
  const notebook = '01JBQ2X00000000000000000V1';
  const from = { noteId: '01JBQ2X00000000000000000N2', name: 'Índice', folderId: 'F1' };
  const cellar = { name: 'Painel da Adega' };
  let listed = 0;
  const knowledge = (extra: Record<string, unknown> = {}) => ({
    listDashboards: async () => {
      listed++;
      return [cellar];
    },
    ...extra,
  });

  it('answers a link to a dashboard the notebook keeps as the dashboard’s, and one it does not keep as pending', async () => {
    const answer = await gateways({
      knowledge: knowledge({
        readNote: async () => ({
          noteId: from.noteId,
          name: from.name,
          content: '[[dashboard:painel da adega]] [[dashboard:Painel da Vinícola]] [[Safra]]',
          revision: 'v1',
          updatedAt: '2026-12-20T10:00:00.000Z',
          links: [
            {
              target: 'dashboard:painel da adega',
              resolvedBy: 'pending',
              notes: [],
              dashboard: 'painel da adega',
            },
            {
              target: 'dashboard:Painel da Vinícola',
              resolvedBy: 'pending',
              notes: [],
              dashboard: 'Painel da Vinícola',
            },
            { target: 'Safra', resolvedBy: 'pending', notes: [] },
          ],
        }),
      }),
    }).call('read_note', { notebook, note: from.noteId }, caller);

    const body = JSON.parse(answer.content[0]?.text ?? '{}') as {
      links: Array<{ target: string; resolvedBy: string; dashboard?: string }>;
    };
    expect(body.links).toEqual([
      // Under the name the dashboard carries, case folded to compare it.
      {
        target: 'dashboard:painel da adega',
        resolvedBy: 'dashboard',
        notes: [],
        dashboard: 'Painel da Adega',
      },
      {
        target: 'dashboard:Painel da Vinícola',
        resolvedBy: 'pending',
        notes: [],
        dashboard: 'Painel da Vinícola',
      },
      { target: 'Safra', resolvedBy: 'pending', notes: [] },
    ]);
  });

  it('reads no dashboard for a note that links to none', async () => {
    listed = 0;
    await gateways({ knowledge: knowledge() }).call(
      'read_note',
      { notebook, note: from.noteId },
      caller,
    );
    await gateways({
      knowledge: knowledge(),
      discovery: {
        checkNotebook: async () => ({ pending: [], orphans: [], unshownFiles: [] }),
      },
    }).call('check_notebook', { notebook }, caller);
    expect(listed).toBe(0);
  });

  it('leaves out of check_notebook a link to a dashboard the notebook keeps, and says what a near miss meant', async () => {
    const answer = await gateways({
      knowledge: knowledge(),
      discovery: {
        checkNotebook: async () => ({
          pending: [
            {
              target: 'dashboard:PAINEL DA ADEGA',
              dashboard: 'PAINEL DA ADEGA',
              from: [from],
              likelyMeant: null,
            },
            {
              target: 'dashboard:Painel-da-Adega',
              dashboard: 'Painel-da-Adega',
              from: [from],
              likelyMeant: null,
            },
            { target: 'Safra 2026', from: [from], likelyMeant: null },
          ],
          orphans: [],
          unshownFiles: [],
        }),
      },
    }).call('check_notebook', { notebook }, caller);

    const body = JSON.parse(answer.content[0]?.text ?? '{}') as {
      pending: Array<{ target: string; dashboard?: string; likelyMeant: unknown }>;
    };
    expect(body.pending).toEqual([
      {
        target: 'dashboard:Painel-da-Adega',
        dashboard: 'Painel-da-Adega',
        from: [from],
        likelyMeant: { name: 'Painel da Adega', kind: 'dashboard', noteId: null },
      },
      { target: 'Safra 2026', from: [from], likelyMeant: null },
    ]);
  });

  it('hints, on a write, a link to a dashboard the notebook does not keep', async () => {
    const content =
      '---\nname: Índice\naliases: [I]\ntags: [a]\n---\n\n# Índice\n\n' +
      'See [[dashboard:Painel da Adega]] and [[dashboard:Painel da Vinícola]].\n';
    const answer = await gateways({
      knowledge: knowledge({
        createNote: async () => ({
          noteId: from.noteId,
          name: from.name,
          content,
          revision: 'v1',
          updatedAt: '2026-12-20T10:00:00.000Z',
        }),
      }),
    }).call('create_note', { notebook, folder: '01JBQ2X00000000000000000F1', content }, caller);

    const body = JSON.parse(answer.content[0]?.text ?? '{}') as {
      notices: Array<{ code: string; line: number }>;
    };
    expect(body.notices.map((each) => [each.code, each.line])).toEqual([['dashboard-pending', 9]]);
  });
});
