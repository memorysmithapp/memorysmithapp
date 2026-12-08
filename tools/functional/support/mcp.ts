/**
 * The connector as an agent reaches it: the official MCP SDK over Streamable
 * HTTP, with the token the OAuth flow handed the suite. Every tool call records
 * how long it took.
 *
 * Every write runs in a Work session (#577). A case writes the way a careful
 * agent does: `callTool` opens the session a write needs, adds the intent it
 * lacks, and when the gate answers with the reads a write waits on, makes them
 * and writes again, so every case also follows what the gate tells an agent.
 * A case about the gate itself names its own session, or calls `callRaw`.
 */

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  WORK_KIND_SPECS,
  WORK_KINDS,
  WORK_NOTEBOOKLESS,
  type WorkKind,
} from '@memorysmithapp/contracts';
import { recordLatency } from './api.js';

export interface ToolAnswer {
  readonly text: string;
  readonly isError: boolean;
  /** The images the answer carries, as MCP declares them: base64 and a type (#260). */
  readonly images: ReadonlyArray<{ readonly data: string; readonly mimeType: string }>;
}

export async function connectAgent(mcp: string, token: string): Promise<Client> {
  const client = new Client({ name: 'memorysmith-functional', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL('/mcp', mcp), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );
  // A client that closes finishes its session first: a person holds three open.
  const close = client.close.bind(client);
  client.close = async () => {
    await finishWork(client).catch(() => undefined);
    await close();
  };
  return client;
}

/** A tool call as it is, with no session added. */
export async function callRaw(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<ToolAnswer> {
  const started = performance.now();
  const result = await client.callTool({ name, arguments: args });
  recordLatency(`tool ${name}`, performance.now() - started);

  const content = (result.content ?? []) as Array<{
    type: string;
    text?: string;
    data?: string;
    mimeType?: string;
  }>;
  return {
    text: content
      .filter((part) => part.type === 'text')
      .map((part) => part.text ?? '')
      .join('\n'),
    isError: result.isError === true,
    images: content
      .filter((part) => part.type === 'image')
      .map((part) => ({ data: part.data ?? '', mimeType: part.mimeType ?? '' })),
  };
}

/** A tool call, and for a write that names no session, the session it runs in. */
export async function callTool(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<ToolAnswer> {
  if (!SESSION_WRITES.has(name) || 'session' in args) return callRaw(client, name, args);
  return diligently(client, name, args);
}

/**
 * begin_work, and once more after closing the sessions this person left open
 * when the most a person holds are: a case that stopped before its client
 * closed leaves its own.
 */
export async function beginWork(
  client: Client,
  intent: {
    kind: WorkKind;
    description: string;
    notebooks: readonly string[];
    /** The agent profile it works as (#586). */
    profile?: string;
  },
): Promise<ToolAnswer> {
  const answer = await callRaw(client, 'begin_work', intent);
  if (!answer.isError || !answer.text.includes('open Work sessions')) return answer;
  for (const open of answer.text.match(/[0-9A-HJKMNP-TV-Z]{26}/g) ?? []) {
    await callRaw(client, 'finish_work', { session: open, summary: 'Left open by a case.' });
  }
  return callRaw(client, 'begin_work', intent);
}

/** The session a begin_work answered. */
export function sessionOf(answer: ToolAnswer): string | null {
  return /# Work session `([0-9A-HJKMNP-TV-Z]{26})`/.exec(answer.text)?.[1] ?? null;
}

/** The JSON a tool answered, or the error it answered instead, thrown. */
export function parsed<T>(answer: ToolAnswer): T {
  if (answer.isError) throw new Error(`The tool answered an error: ${answer.text}`);
  return JSON.parse(answer.text) as T;
}

/** The Work session a write without one is given, and closed with the client. */
export async function finishWork(client: Client): Promise<void> {
  const plan = plans.get(client);
  plans.delete(client);
  if (plan?.session) {
    await callRaw(client, 'finish_work', {
      session: plan.session,
      summary: 'The functional case is over.',
    });
  }
}

// ---- The careful agent --------------------------------------------------------

const SESSION_WRITES = new Set(Object.values(WORK_KIND_SPECS).flatMap((kind) => kind.releases));

interface Plan {
  session: string | null;
  intents: Array<{ kind: WorkKind; notebooks: Set<string> }>;
}

const plans = new WeakMap<Client, Plan>();

/** The kind a write is declared as: writing notes first, as an agent would. */
function kindFor(tool: string): WorkKind {
  const order: WorkKind[] = ['write-notes', ...WORK_KINDS.filter((kind) => kind !== 'write-notes')];
  return order.find((kind) => WORK_KIND_SPECS[kind].releases.includes(tool)) ?? 'write-notes';
}

const READ = /^- (get_skill|get_notebook_context|get_template|get_agent_profile)\((.*)\)$/gm;

/** The reads a refusal lists, each as the call that makes it. */
function readsOf(text: string): Array<[string, Record<string, string>]> {
  return [...text.matchAll(READ)].map((match) => [
    match[1] ?? '',
    Object.fromEntries(
      [...(match[2] ?? '').matchAll(/(\w+): "([^"]*)"/g)].map((each) => [
        each[1] ?? '',
        each[2] ?? '',
      ]),
    ),
  ]);
}

async function diligently(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolAnswer> {
  const kind = kindFor(name);
  const notebook =
    WORK_NOTEBOOKLESS.includes(name) || typeof args['notebook'] !== 'string'
      ? null
      : args['notebook'].toUpperCase();
  let answer: ToolAnswer | null = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    const session = await intended(client, kind, notebook);
    if (typeof session !== 'string') return session;
    answer = await callRaw(client, name, { ...args, session });
    if (!answer.isError) {
      joined(client, kind, answer);
      return answer;
    }
    if (answer.text.includes('Make these reads, then call it again:')) {
      for (const [tool, read] of readsOf(answer.text)) {
        const made = await callRaw(client, tool, read);
        // A read refused is the answer: the write it waits on cannot be made.
        if (made.isError) return made;
      }
      continue;
    }
    if (answer.text.includes('is not in the plan of this Work session')) {
      plans.get(client)?.intents.splice(0);
      continue;
    }
    if (answer.text.includes('Begin another session with begin_work')) {
      plans.delete(client);
      continue;
    }
    return answer;
  }
  return answer ?? callRaw(client, name, args);
}

/** A notebook a write created joins the intent that created it, as on the server. */
function joined(client: Client, kind: WorkKind, answer: ToolAnswer): void {
  if (!WORK_KIND_SPECS[kind].createsNotebook) return;
  try {
    const created = (JSON.parse(answer.text) as { notebookId?: unknown }).notebookId;
    const intent = plans.get(client)?.intents.find((each) => each.kind === kind);
    if (typeof created === 'string' && intent) intent.notebooks.add(created.toUpperCase());
  } catch {
    // An answer that is not JSON created nothing a later write names.
  }
}

/** The session, with an intent of this kind over this notebook, or the error that stopped it. */
async function intended(
  client: Client,
  kind: WorkKind,
  notebook: string | null,
): Promise<string | ToolAnswer> {
  const plan = plans.get(client) ?? { session: null, intents: [] };
  plans.set(client, plan);
  const covered = plan.intents.some(
    (intent) => intent.kind === kind && (notebook === null || intent.notebooks.has(notebook)),
  );
  if (plan.session && covered) return plan.session;

  const intent = {
    kind,
    description: `A case of the functional suite, ${kind}`,
    notebooks: notebook ? [notebook] : [],
  };
  let answer = plan.session
    ? await callRaw(client, 'add_intent', { ...intent, session: plan.session })
    : null;
  if (!answer || answer.isError) {
    // No session yet, or one closed, abandoned or full: the work goes on in another.
    plan.session = null;
    plan.intents = [];
    answer = await beginWork(client, intent);
  }
  if (answer.isError) return answer;
  const session = sessionOf(answer);
  if (!session) return answer;
  plan.session = session;
  plan.intents.push({ kind, notebooks: new Set(intent.notebooks) });
  return session;
}
