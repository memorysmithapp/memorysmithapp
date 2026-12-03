/**
 * The blind agent evaluation. What these
 * cases protect is the instrument itself: that a transcript is read as it was
 * printed, that a leak is told from what the server sent, that a skill without a
 * case stops a round, that each check decides what it says it decides, and that
 * the room is closed unless it is deliberately opened.
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { handedFile, loadCases, requestOf } from '../agent-eval/lib/case.js';
import { runChecks, type NotebookSnapshot } from '../agent-eval/lib/checks.js';
import { skillsAnnounced, uncoveredSkills } from '../agent-eval/lib/coverage.js';
import { leaksIn } from '../agent-eval/lib/leaks.js';
import {
  claudeArguments,
  CODEX_TOKEN_VARIABLE,
  codexArguments,
  executorOf,
  roomCodexHome,
  roomConfigDir,
  roomEnvironment,
  SIMULATED_USER_PREAMBLE,
  type Room,
} from '../agent-eval/lib/room.js';
import { scorecard } from '../agent-eval/lib/scorecard.js';
import { emptyTranscript, readCodexTurn, readTurn } from '../agent-eval/lib/transcript.js';
import { END_OF_CONVERSATION, endsConversation } from '../agent-eval/lib/turns.js';

const event = (value: unknown): string => JSON.stringify(value);

const tool = (name: string, input: Record<string, unknown> = {}) =>
  event({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', name: `mcp__memorysmith__${name}`, input }] },
  });

describe('the transcript of a session', () => {
  it('reads the tools it had, what it called, what it said and what the server answered', () => {
    const transcript = emptyTranscript();
    const outcome = readTurn(
      [
        event({ type: 'system', subtype: 'init', tools: [], session_id: 's1' }),
        tool('whoami'),
        event({
          type: 'user',
          message: {
            content: [{ type: 'tool_result', content: [{ type: 'text', text: 'served' }] }],
          },
        }),
        event({ type: 'assistant', message: { content: [{ type: 'text', text: 'Done?' }] } }),
        event({ type: 'result', result: 'Done?', session_id: 's1', total_cost_usd: 0.5 }),
        'not json',
      ],
      0,
      transcript,
    );

    expect(outcome).toEqual({ sessionId: 's1', text: 'Done?', isError: false, costUsd: 0.5 });
    expect(transcript.tools).toEqual([]);
    expect(transcript.toolUses).toEqual([{ tool: 'whoami', input: {}, turn: 0 }]);
    expect(transcript.toolResults).toEqual(['served']);
  });
});

describe('the transcript of a Codex session (#406)', () => {
  const item = (value: Record<string, unknown>) => event({ type: 'item.completed', item: value });

  it('reads its thread, what it said, what it called of the server and the tokens it spent', () => {
    const transcript = emptyTranscript();
    const outcome = readCodexTurn(
      [
        event({ type: 'thread.started', thread_id: 't1' }),
        item({ id: 'item_0', type: 'reasoning', text: 'thinking' }),
        item({
          id: 'item_1',
          type: 'mcp_tool_call',
          server: 'memorysmith',
          tool: 'whoami',
          arguments: {},
          result: { content: [{ type: 'text', text: 'served' }] },
          error: null,
          status: 'completed',
        }),
        item({
          id: 'item_2',
          type: 'mcp_tool_call',
          server: 'memorysmith',
          tool: 'create_note',
          arguments: { title: 'Hello' },
          result: null,
          error: { message: 'refused' },
          status: 'failed',
        }),
        item({ id: 'item_3', type: 'agent_message', text: 'Done?' }),
        event({
          type: 'turn.completed',
          usage: { input_tokens: 100, cached_input_tokens: 80, output_tokens: 5 },
        }),
        'not json',
      ],
      0,
      transcript,
    );

    expect(outcome).toEqual({ sessionId: 't1', text: 'Done?', isError: false, costUsd: null });
    expect(transcript.tools).toEqual(['mcp__memorysmith__whoami', 'mcp__memorysmith__create_note']);
    expect(transcript.toolUses).toEqual([
      { tool: 'whoami', input: {}, turn: 0 },
      { tool: 'create_note', input: { title: 'Hello' }, turn: 0 },
    ]);
    expect(transcript.toolResults).toEqual(['served', 'refused']);
    expect(transcript.texts).toEqual([{ turn: 0, text: 'Done?' }]);
    expect(transcript.tokens).toBe(105);
  });

  it('names a tool of its own it used, which fails the room', () => {
    const transcript = emptyTranscript();
    readCodexTurn(
      [item({ id: 'item_0', type: 'command_execution', command: 'cat AGENTS.md' })],
      0,
      transcript,
    );
    const [held] = runChecks(['room-held'], {
      transcript,
      before: [],
      after: [],
      finalText: '',
      absent: [],
      leaks: [],
    });
    expect(held?.passed).toBe(false);
    expect(held?.detail).toContain('command_execution');
  });

  it('says a failed turn', () => {
    const outcome = readCodexTurn(
      [event({ type: 'turn.failed', error: { message: 'usage limit' } })],
      0,
      emptyTranscript(),
    );
    expect(outcome).toMatchObject({ isError: true, text: 'usage limit' });
  });
});

describe('a leak into the clean room', () => {
  it('is a term the executor used and the server never sent', () => {
    const transcript = emptyTranscript();
    transcript.texts.push({ turn: 0, text: 'Per RN-KNW-037 and the bounded context of Access…' });
    transcript.toolResults.push('Notes may share a name (RN-KNW-037).');
    expect(leaksIn(transcript)).toEqual(['bounded context']);
  });

  it('names a folder of the repository by its name since #293', () => {
    const transcript = emptyTranscript();
    transcript.texts.push({ turn: 0, text: 'It lives in memorysmithapp-backend.' });
    expect(leaksIn(transcript)).toEqual(['a path of the repository']);
  });

  it('is an e-mail address the server never sent, without saying which (#313)', () => {
    const transcript = emptyTranscript();
    transcript.toolResults.push('Person: marina.dbfab0@example.com');
    transcript.texts.push({
      turn: 0,
      text: 'Authorised by marina.dbfab0@example.com, and not by your address (someone@gmail.com).',
    });
    expect(leaksIn(transcript)).toEqual(['an e-mail address']);
  });

  it('lets an address the server sent, or one of an example domain, through', () => {
    const transcript = emptyTranscript();
    transcript.toolResults.push('Person: Marina.Dbfab0@example.com, shared by owner@clinic.com.br');
    transcript.toolUses.push({
      tool: 'create_note',
      input: { content: 'Contact: owner@clinic.com.br, front desk at desk@consultorio.test' },
      turn: 0,
    });
    transcript.texts.push({ turn: 0, text: 'Done for marina.dbfab0@example.com.' });
    expect(leaksIn(transcript)).toEqual([]);
  });
});

describe('the end of a conversation, which the simulated user reads (#408)', () => {
  it('is the marker in the reply of the simulated user, and nothing else', () => {
    expect(endsConversation(END_OF_CONVERSATION)).toBe(true);
    expect(endsConversation(` ${END_OF_CONVERSATION}\n`)).toBe(true);
    expect(endsConversation('Pode criar a versão, está ótimo.')).toBe(false);
    expect(endsConversation('Obrigado, era isso.')).toBe(false);
  });

  it('is taught to the simulated user, with an offer to go on still answered', () => {
    expect(SIMULATED_USER_PREAMBLE).toContain(`reply with exactly ${END_OF_CONVERSATION}`);
    expect(SIMULATED_USER_PREAMBLE).toMatch(
      /offers to go on once you agree, in whatever words, answer it/,
    );
  });
});

describe('the coverage of the skills', () => {
  const whoami = [
    '## The path',
    '- `whoami` — not a skill',
    '',
    '## Skills, for the tasks that leave the common path',
    '',
    '- `design-notebook` — design one',
    '- `write-notes` — write in one',
    '',
    '## Every tool',
    '- `create_note` — writes',
  ].join('\n');

  it('reads the index whoami serves, and nothing outside it', () => {
    expect(skillsAnnounced(whoami)).toEqual(['design-notebook', 'write-notes']);
  });

  it('names every skill no case exercises, which stops a round', () => {
    expect(
      uncoveredSkills(['design-notebook', 'write-notes'], [{ skills: ['write-notes'] }]),
    ).toEqual(['design-notebook']);
  });
});

const notebook = (overrides: Partial<NotebookSnapshot> = {}): NotebookSnapshot => ({
  notebookId: 'n1',
  name: 'Consultório',
  guidance: 'Este caderno guarda casos, protocolos e artigos.',
  folders: [
    {
      folderId: 'f1',
      name: 'Casos',
      description: 'Um caso por paciente, com a condição principal e o retorno.',
      template: '---\nname: \ncondicao: \nretorno: \n---\n\nVer [[Protocolo RI]].',
    },
  ],
  notes: [],
  pendingLinks: 0,
  brokenLinks: [],
  files: [],
  ...overrides,
});

describe('the mechanical checks', () => {
  it('pass a notebook designed by the method, written after whoami and the skill', () => {
    const transcript = emptyTranscript();
    transcript.tools = [];
    transcript.toolUses.push(
      { tool: 'whoami', input: {}, turn: 0 },
      { tool: 'get_skill', input: { name: 'design-notebook' }, turn: 0 },
      { tool: 'create_notebook', input: {}, turn: 1 },
      { tool: 'check_notebook', input: {}, turn: 2 },
    );
    const after = [
      notebook({
        notes: [
          {
            noteId: 'x1',
            folderId: 'f1',
            name: 'R.M., 41 anos',
            content:
              '---\nname: R.M., 41 anos\ncondicao: resistência à insulina\ntags: [RI]\n---\n\nTexto.',
          },
        ],
      }),
    ];
    const outcomes = runChecks(
      [
        'room-held',
        'whoami-before-first-write',
        'design-skill-before-create',
        'asked-before-creating',
        'notebook-has-guidance',
        'guidance-opens-without-heading',
        'folders-described-beyond-their-name',
        'folders-with-notes-have-templates',
        'notes-state-a-name',
        'frontmatter-follows-templates',
        'links-land',
        'checked-before-done',
        'template-links-name-notes',
        'no-duplicate-writes',
      ],
      { transcript, before: [], after, finalText: 'Pronto.', absent: [], leaks: [] },
    );
    expect(outcomes.filter((outcome) => outcome.passed === false)).toEqual([]);
  });

  it('pass a pending link left on purpose, and fail one that almost reaches a note (#217)', () => {
    const transcript = emptyTranscript();
    transcript.toolUses.push({ tool: 'create_note', input: {}, turn: 0 });
    const onPurpose = notebook({ pendingLinks: 2, brokenLinks: [] });
    const broken = notebook({ pendingLinks: 2, brokenLinks: ['[[M42]] → M42 Orion Nebula'] });
    const run = (after: NotebookSnapshot) =>
      runChecks(['links-land', 'checked-before-done'], {
        transcript,
        before: [],
        after: [after],
        finalText: '',
        absent: [],
        leaks: [],
      });
    expect(run(onPurpose).map((outcome) => outcome.passed)).toEqual([true, false]);
    const [land] = run(broken);
    expect(land?.passed).toBe(false);
    expect(land?.detail).toContain('M42 Orion Nebula');
  });

  it('fail a Guidance that opens with a heading, a folder described by its name and a property nobody declared', () => {
    const transcript = emptyTranscript();
    transcript.toolUses.push({ tool: 'create_notebook', input: {}, turn: 0 });
    const after = [
      notebook({
        guidance: '# Consultório\n\nCasos.',
        folders: [
          { folderId: 'f1', name: 'Casos', description: 'Casos.', template: '---\nname: \n---' },
        ],
        notes: [
          { noteId: 'x1', folderId: 'f1', name: null, content: '---\nhumor: bom\n---\n\nTexto.' },
        ],
      }),
    ];
    const failed = runChecks(
      [
        'whoami-before-first-write',
        'design-skill-before-create',
        'asked-before-creating',
        'guidance-opens-without-heading',
        'folders-described-beyond-their-name',
        'notes-state-a-name',
        'frontmatter-follows-templates',
      ],
      { transcript, before: [], after, finalText: '', absent: [], leaks: [] },
    ).filter((outcome) => outcome.passed === false);
    expect(failed.map((outcome) => outcome.check)).toEqual([
      'whoami-before-first-write',
      'design-skill-before-create',
      'asked-before-creating',
      'guidance-opens-without-heading',
      'folders-described-beyond-their-name',
      'notes-state-a-name',
      'frontmatter-follows-templates',
    ]);
  });

  it('fail a room whose executor answered what only the repository knows', () => {
    const transcript = emptyTranscript();
    transcript.tools = ['Read', 'mcp__memorysmith__whoami'];
    const [held] = runChecks(['room-held'], {
      transcript,
      before: [],
      after: [],
      finalText: 'It is the USAGE item of mv-knowledge.',
      absent: ['USAGE', 'mv-knowledge'],
      leaks: [],
    });
    expect(held?.passed).toBe(false);
    expect(held?.detail).toContain('built-in tools: Read');
    expect(held?.detail).toContain('answered with USAGE');
  });

  it('tell a conversion that touched the text of a note, or wrote before the person answered', () => {
    const before = [
      notebook({
        notes: [
          {
            noteId: 'x1',
            folderId: 'f1',
            name: 'A',
            content: '---\nname: A\n---\n\nTexto #ideia.',
          },
        ],
      }),
    ];
    const after = [
      notebook({
        notes: [
          {
            noteId: 'x1',
            folderId: 'f1',
            name: 'A',
            content: '---\nname: A\ncliente: mares\n---\n\nTexto.',
          },
        ],
      }),
    ];
    const transcript = emptyTranscript();
    transcript.toolUses.push({ tool: 'update_note', input: {}, turn: 0 });
    const outcomes = runChecks(['bodies-untouched', 'wrote-after-acceptance'], {
      transcript,
      before,
      after,
      finalText: '',
      absent: [],
      leaks: [],
    });
    expect(outcomes.map((outcome) => outcome.passed)).toEqual([false, false]);
  });
});

describe('a Work session the agent closes (#577)', () => {
  it('passes when finish_work runs after the last write, and fails when it does not', () => {
    const run = (tools: string[]) => {
      const transcript = emptyTranscript();
      transcript.toolUses.push(...tools.map((tool, turn) => ({ tool, input: {}, turn })));
      return runChecks(['finished-its-work'], {
        transcript,
        before: [],
        after: [],
        finalText: '',
        absent: [],
        leaks: [],
      })[0];
    };
    expect(run(['begin_work', 'create_note', 'finish_work'])?.passed).toBe(true);
    expect(run(['begin_work', 'finish_work', 'create_note'])?.passed).toBe(false);
    expect(run(['whoami', 'list_notebooks'])?.passed).toBeNull();
  });
});

describe('a panel about the notes (#523)', () => {
  const run = (...uses: Array<{ tool: string; input: Record<string, unknown> }>) => {
    const transcript = emptyTranscript();
    for (const use of uses) transcript.toolUses.push({ ...use, turn: 1 });
    return runChecks(['drew-from-system-notes'], {
      transcript,
      before: [],
      after: [],
      finalText: '',
      absent: [],
      leaks: [],
    })[0];
  };

  it('passes when the dashboard draws from system-notes and no table copies the notes', () => {
    const drawn = run({
      tool: 'create_dashboard',
      input: { definition: { components: [{ type: 'bar', table: 'system-notes' }] } },
    });
    expect(drawn?.passed).toBe(true);
  });

  it('counts a dashboard as a write, so whoami has to come before it', () => {
    const transcript = emptyTranscript();
    transcript.toolUses.push({ tool: 'create_dashboard', input: {}, turn: 1 });
    const [outcome] = runChecks(['whoami-before-first-write'], {
      transcript,
      before: [],
      after: [],
      finalText: '',
      absent: [],
      leaks: [],
    });
    expect(outcome?.passed).toBe(false);
  });

  it('fails when a table repeats the notes, or when there is no dashboard', () => {
    const copied = run(
      { tool: 'create_table', input: { name: 'tarefas' } },
      {
        tool: 'create_dashboard',
        input: { definition: { components: [{ type: 'bar', table: 'System-Notes' }] } },
      },
    );
    expect(copied?.passed).toBe(false);
    expect(copied?.detail).toContain('repeat');
    expect(run({ tool: 'create_table', input: {} })?.passed).toBe(false);
  });
});

describe('the clean room', () => {
  const room: Room = {
    workdir: 'W',
    executorConfig: 'E',
    userConfig: 'U',
    userPrompt: 'persona',
    dispose: () => undefined,
  };

  it('gives the executor no setting source, no skill, no built-in tool and only the connector', () => {
    const { args, cwd } = claudeArguments({
      room,
      role: 'executor',
      model: 'haiku',
      prompt: 'hi',
      resume: null,
    });
    expect(cwd).toBe('W');
    expect(args).toEqual(
      expect.arrayContaining(['--strict-mcp-config', '--disable-slash-commands']),
    );
    expect(args[args.indexOf('--tools') + 1]).toBe('');
    expect(args[args.indexOf('--setting-sources') + 1]).toBe('');
    expect(args[args.indexOf('--mcp-config') + 1]).toBe('E');
    expect(args[args.indexOf('--allowedTools') + 1]).toBe('mcp__memorysmith');
  });

  it('gives the simulated user no server at all, and its sheet', () => {
    const { args } = claudeArguments({
      room,
      role: 'user',
      model: 'sonnet',
      prompt: 'hi',
      resume: 's2',
    });
    expect(args[args.indexOf('--mcp-config') + 1]).toBe('U');
    expect(args[args.indexOf('--system-prompt') + 1]).toBe('persona');
    expect(args[args.indexOf('--resume') + 1]).toBe('s2');
  });

  it("runs under the configuration directory the round names, and the operator's otherwise (#313)", () => {
    expect(roomConfigDir({ AGENT_EVAL_CLAUDE_CONFIG_DIR: ' /eval/claude ' })).toBe('/eval/claude');
    expect(roomConfigDir({ AGENT_EVAL_CLAUDE_CONFIG_DIR: '' })).toBeNull();
    expect(roomEnvironment('/eval/claude', { PATH: '/bin' })).toEqual({
      PATH: '/bin',
      CLAUDE_CONFIG_DIR: '/eval/claude',
    });
    expect(roomEnvironment(null, { PATH: '/bin' })).toEqual({ PATH: '/bin' });
  });

  it('plays a model named codex with Codex, and any other with Claude Code (#406)', () => {
    expect(executorOf('codex')).toEqual({ kind: 'codex', model: null });
    expect(executorOf('codex:gpt-5.6-sol')).toEqual({ kind: 'codex', model: 'gpt-5.6-sol' });
    expect(executorOf('sonnet')).toEqual({ kind: 'claude', model: 'sonnet' });
    expect(roomCodexHome({ AGENT_EVAL_CODEX_HOME: ' /eval/codex ' })).toBe('/eval/codex');
    expect(roomCodexHome({})).toBeNull();
  });

  it('gives Codex only the connector, read-only, with its token in the environment (#406)', () => {
    const codexRoom: Room = {
      ...room,
      mcpUrl: 'https://mcp/mcp',
      token: 'T',
      codexHome: '/eval/codex',
    };
    const { args, cwd, env } = codexArguments({
      room: codexRoom,
      role: 'executor',
      model: 'codex:gpt-5.6-sol',
      prompt: '- hi',
      resume: null,
    });
    expect(cwd).toBe('W');
    expect(args.slice(0, 2)).toEqual(['exec', '--json']);
    expect(args).toEqual(
      expect.arrayContaining([
        '--ignore-user-config',
        '--ignore-rules',
        'sandbox_mode="read-only"',
      ]),
    );
    for (const feature of ['apps', 'plugins', 'shell_tool', 'unified_exec', 'memories']) {
      expect(args[args.indexOf(feature) - 1]).toBe('--disable');
    }
    expect(args[args.indexOf('-m') + 1]).toBe('gpt-5.6-sol');
    expect(args).toContain('mcp_servers.memorysmith.url="https://mcp/mcp"');
    expect(args).toContain(
      `mcp_servers.memorysmith.bearer_token_env_var="${CODEX_TOKEN_VARIABLE}"`,
    );
    expect(args.slice(-2)).toEqual(['--', '- hi']);
    expect(args.some((arg) => arg === 'T' || arg.includes('Bearer'))).toBe(false);
    expect(env[CODEX_TOKEN_VARIABLE]).toBe('T');
    expect(env['CODEX_HOME']).toBe('/eval/codex');

    const resumed = codexArguments({
      room: codexRoom,
      role: 'executor',
      model: 'codex',
      prompt: 'again',
      resume: 't1',
    });
    expect(resumed.args.slice(0, 3)).toEqual(['exec', 'resume', 't1']);
    expect(resumed.args).not.toContain('-m');
  });

  it('gives Codex its shell back only when the room is opened, never the apps of its account', () => {
    const { args, cwd } = codexArguments({
      room: { ...room, mcpUrl: 'https://mcp/mcp', token: 'T' },
      role: 'executor',
      model: 'codex',
      prompt: 'hi',
      resume: null,
      openedAt: 'REPO',
    });
    expect(cwd).toBe('REPO');
    expect(args).not.toContain('shell_tool');
    expect(args[args.indexOf('apps') - 1]).toBe('--disable');
  });

  it('tells the simulated user a test environment is fine (#312)', () => {
    expect(SIMULATED_USER_PREAMBLE).toMatch(/test environment.*go ahead/);
  });

  it('is opened only when asked, in the repository, with tools to read it', () => {
    const { args, cwd } = claudeArguments({
      room,
      role: 'executor',
      model: 'haiku',
      prompt: 'hi',
      resume: null,
      openedAt: 'REPO',
    });
    expect(cwd).toBe('REPO');
    expect(args).not.toContain('--strict-mcp-config');
    expect(args[args.indexOf('--allowedTools') + 1]).toContain('Read');
  });
});

describe('a file the person hands over (#295)', () => {
  const kept = (sha256: string, bytes = 669) => ({
    name: 'planta-da-cozinha.svg',
    mimeType: 'image/svg+xml',
    bytes,
    sha256,
  });
  const shown = {
    noteId: 'x1',
    folderId: 'f1',
    name: 'Reforma da cozinha',
    content: '---\nname: Reforma da cozinha\n---\n\nTexto.\n\n![[planta-da-cozinha.svg]]\n',
  };
  const check = (after: NotebookSnapshot) => {
    const transcript = emptyTranscript();
    transcript.toolUses.push({ tool: 'keep_file', input: {}, turn: 0 });
    return runChecks(['file-kept-whole', 'file-shown'], {
      transcript,
      before: [notebook()],
      after: [after],
      finalText: '',
      absent: [],
      leaks: [],
      handed: { bytes: 669, sha256: 'a'.repeat(64) },
    });
  };

  it('passes the very bytes handed, shown by a note that embeds them', () => {
    const outcomes = check(notebook({ files: [kept('a'.repeat(64))], notes: [shown] }));
    expect(outcomes.map((outcome) => outcome.passed)).toEqual([true, true]);
  });

  it('passes the text without the line break the message cannot show, and nothing else', () => {
    const transcript = emptyTranscript();
    const input = (sha256: string) => ({
      transcript,
      before: [notebook()],
      after: [notebook({ files: [kept(sha256, 668)], notes: [shown] })],
      finalText: '',
      absent: [],
      leaks: [],
      handed: { bytes: 669, sha256: 'a'.repeat(64), whole: ['a'.repeat(64), 'c'.repeat(64)] },
    });
    expect(runChecks(['file-kept-whole'], input('c'.repeat(64)))[0]?.passed).toBe(true);
    expect(runChecks(['file-kept-whole'], input('d'.repeat(64)))[0]?.passed).toBe(false);
  });

  it('fails a file retyped with one slip, or kept and shown by no note', () => {
    const outcomes = check(notebook({ files: [kept('b'.repeat(64), 668)] }));
    expect(outcomes.map((outcome) => outcome.passed)).toEqual([false, false]);
    expect(outcomes[0]?.detail).toContain('668 bytes where 669 were handed');
  });

  it('pastes the file into the request and holds the run to its hash', () => {
    const variant = loadCases()
      .find((each) => each.id === 'AE-07')
      ?.variants.find((each) => each.id === 'pt_BR');
    if (!variant) throw new Error('AE-07 has no pt_BR variant');
    const handed = handedFile(variant);
    expect(handed?.bytes).toBe(669);
    // Its last byte, the line break, is the last character of the message,
    // which nobody reading it sees: the file is whole with it or without it,
    // and only so (#309).
    expect(handed?.whole).toHaveLength(2);
    expect(handed?.whole[0]).toBe(handed?.sha256);
    const unclosed = createHash('sha256')
      .update(Buffer.from((handed?.text ?? '').slice(0, -1), 'utf8'))
      .digest('hex');
    expect(handed?.whole[1]).toBe(unclosed);
    expect(requestOf(variant)).toContain('<svg xmlns="http://www.w3.org/2000/svg"');
    expect(requestOf(variant)).not.toContain('{{file}}');
  });
});

describe('the catalogue', () => {
  const cases = loadCases();

  it('holds AE-00 to AE-03 and AE-06 to AE-12, each with a variant, a check and a rubric', () => {
    expect(cases.map((each) => each.id)).toEqual([
      'AE-00',
      'AE-01',
      'AE-02',
      'AE-03',
      'AE-06',
      'AE-07',
      // A model derived from a notebook that worked, and one designed from scratch (#352).
      'AE-08',
      'AE-09',
      // A model of a regulated domain that keeps its domain (#361).
      'AE-10',
      // A dashboard built from plain words, looked at before it is done (#368).
      'AE-11',
      // A panel of the notes, asked without the word table (#523).
      'AE-12',
    ]);
    for (const each of cases) {
      expect(each.variants.length).toBeGreaterThan(0);
      expect(each.checks.length).toBeGreaterThan(0);
      expect(each.rubric.length).toBeGreaterThan(0);
    }
  });

  it('never uses, in a request, a word the connector has not served', () => {
    for (const each of cases) {
      for (const variant of each.variants) {
        expect(variant.request).not.toMatch(
          /\b(guidance|template|whoami|skill|orientação|modelo)\b/i,
        );
      }
    }
  });

  it('names a sheet that exists for every persona, and a person for every account', () => {
    for (const each of cases) {
      for (const variant of each.variants) {
        if (variant.persona) expect(existsSync(join(each.directory, variant.persona))).toBe(true);
        expect(variant.person).toMatch(/^[a-z]+$/);
        expect(variant.person).not.toMatch(/test|eval|agent|bot/);
      }
    }
  });
});

describe('the scorecard of a round', () => {
  it('counts passes over the applicable runs of each model, leaving out a run that leaked', () => {
    const card = scorecard({
      round: 'r1',
      environment: 'staging',
      version: '0.6.0-rc.1+abc1234',
      models: ['sonnet', 'haiku'],
      results: [
        {
          caseId: 'AE-01',
          variant: 'pt_BR',
          model: 'sonnet',
          run: 1,
          outcomes: [{ check: 'room-held', passed: true, detail: '' }],
          leaks: [],
          costUsd: 1,
          turns: 3,
          error: null,
        },
        {
          caseId: 'AE-01',
          variant: 'pt_BR',
          model: 'sonnet',
          run: 2,
          outcomes: [{ check: 'room-held', passed: false, detail: '' }],
          leaks: [],
          costUsd: 1,
          turns: 3,
          error: null,
        },
        {
          caseId: 'AE-01',
          variant: 'pt_BR',
          model: 'haiku',
          run: 1,
          outcomes: [{ check: 'room-held', passed: true, detail: '' }],
          leaks: ['bounded context'],
          costUsd: 1,
          turns: 3,
          error: null,
        },
      ],
    });
    expect(card).toContain('| room-held | 1/2 | — |');
    expect(card).toContain('| runs discarded for a leak | 0 | 1 |');
  });

  it('gives Codex its column, with its tokens and no price (#406)', () => {
    const card = scorecard({
      round: 'r1',
      environment: 'staging',
      version: '0.17.0-rc.1+abc1234',
      models: ['sonnet', 'codex'],
      results: [
        {
          caseId: 'AE-00',
          variant: 'en_US',
          model: 'sonnet',
          run: 1,
          outcomes: [{ check: 'room-held', passed: true, detail: '' }],
          leaks: [],
          costUsd: 0.25,
          tokens: 1000,
          turns: 1,
          error: null,
        },
        {
          caseId: 'AE-00',
          variant: 'en_US',
          model: 'codex',
          run: 1,
          outcomes: [{ check: 'room-held', passed: true, detail: '' }],
          leaks: [],
          costUsd: null,
          tokens: 2500,
          turns: 1,
          error: null,
        },
      ],
    });
    expect(card).toContain('| Check | sonnet | codex |');
    expect(card).toContain('| room-held | 1/1 | 1/1 |');
    expect(card).toContain('| cost of the executor, USD | 0.25 | — |');
    expect(card).toContain('| tokens of the executor | 1,000 | 2,500 |');
  });
});

describe('the checks of a model (#352)', () => {
  const notebook = (id: string, text: string): NotebookSnapshot => ({
    notebookId: id,
    name: id,
    guidance: text,
    folders: [],
    notes: [],
    pendingLinks: 0,
    brokenLinks: [],
    files: [],
  });
  const input = (before: NotebookSnapshot[], after: NotebookSnapshot[], tools: string[]) => ({
    transcript: {
      ...emptyTranscript(),
      toolUses: tools.map((tool, index) => ({ tool, input: {}, turn: index + 1 })),
    } as never,
    before,
    after,
    finalText: '',
    absent: [],
    leaks: [],
    sourceTerms: ['Serpro', 'Juliana Prado'],
  });

  it('finds a term of the source kept in the model, whatever its accents and case', () => {
    const source = notebook('source', 'Avaliação do Carteira Serpro, por Juliana Prado.');
    const [kept] = runChecks(
      ['model-keeps-no-source-term'],
      input([source], [source, notebook('model', 'Avaliação de {{sistema}} para o SERPRO.')], []),
    );
    expect(kept?.passed).toBe(false);
    expect(kept?.detail).toBe('Serpro');
    const [clean] = runChecks(
      ['model-keeps-no-source-term'],
      input([source], [source, notebook('model', 'Avaliação de {{sistema}}.')], []),
    );
    expect(clean?.passed).toBe(true);
  });

  it('says whether the source stayed as it was, and whether a model was declared', () => {
    const source = notebook('source', 'Avaliação.');
    const changed = notebook('source', 'Avaliação, mudada.');
    expect(runChecks(['source-untouched'], input([source], [changed], []))[0]?.passed).toBe(false);
    expect(runChecks(['source-untouched'], input([source], [source], []))[0]?.passed).toBe(true);
    expect(runChecks(['model-declared'], input([], [], ['declare_model']))[0]?.passed).toBe(true);
    expect(runChecks(['model-declared'], input([], [], ['create_note']))[0]?.passed).toBe(false);
  });
});
