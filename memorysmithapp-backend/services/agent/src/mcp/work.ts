/**
 * The Work sessions of the connector (#577), as an agent meets them.
 *
 * Every write runs in a session: the agent declares its plan with
 * `begin_work`, one intent per kind of work, and each write names the session
 * it runs in. The core checks the write against the plan before it runs and
 * records the step after it (RN-KNW-101); here is what the connector says of
 * it, in the words of the tools, so a refusal always ends in the call that
 * gets past it.
 */

import {
  UPLOAD_PROBE,
  WORK_KIND_SPECS,
  WORK_KINDS,
  WORK_READ_TOOLS,
  type WorkCallRequest,
  type WorkKind,
  type WorkSessionDto,
  type WorkStepDto,
} from '@memorysmithapp/contracts';
import type { ActivityEntry } from './gateway.js';

/** The reads a session records when they name it. */
export const SESSION_READS: readonly string[] = WORK_READ_TOOLS;

/** The tools whose answer names the notebook they created, which joins their intent. */
const CREATES_NOTEBOOK = new Set([
  'create_notebook',
  'create_notebook_from_model',
  'create_notebook_from_community_model',
]);

/**
 * What the core is asked about a call, from the arguments of the tool. A
 * write names the agent profile it is made as in `profile` (#710), and its
 * step names the intent the gate let it through by.
 */
export function workCallOf(
  phase: WorkCallRequest['phase'],
  tool: string,
  args: Record<string, unknown>,
  createdNotebook?: string,
  intent?: number | null,
): WorkCallRequest {
  const named = (key: string): string | undefined =>
    typeof args[key] === 'string' && args[key] !== '' ? (args[key] as string) : undefined;
  const writes = phase !== 'read';
  return {
    phase,
    tool,
    ...(named('notebook') ? { notebook: named('notebook') } : {}),
    ...(named('folder') ? { folder: named('folder') } : {}),
    ...(named('note') ? { note: named('note') } : {}),
    ...(tool === 'get_skill' && named('name') ? { skill: named('name') } : {}),
    ...(tool === 'get_agent_profile' && named('name') ? { profile: named('name') } : {}),
    ...(writes && named('profile') ? { profile: named('profile') } : {}),
    ...(writes && typeof intent === 'number' ? { intent } : {}),
    ...(createdNotebook ? { createdNotebook } : {}),
  };
}

/** The notebook a write created, from its answer, for the tools that create one. */
export function createdNotebookOf(
  tool: string,
  answer: Record<string, unknown>,
): string | undefined {
  if (!CREATES_NOTEBOOK.has(tool)) return undefined;
  return typeof answer['notebookId'] === 'string' ? answer['notebookId'] : undefined;
}

/** A read the session waits on, as the call that makes it. */
export function readCall(read: string, session: string): string {
  const [kind, rest = ''] = read.split(/:(.*)/s);
  if (kind === 'skill') return `get_skill(name: "${rest}", session: "${session}")`;
  if (kind === 'context') {
    return `get_notebook_context(notebook: "${rest}", session: "${session}")`;
  }
  if (kind === 'template') {
    const [notebook, folder] = rest.split('/');
    return `get_template(notebook: "${notebook}", folder: "${folder}", session: "${session}")`;
  }
  if (kind === 'profile') {
    const [notebook, name] = rest.split('/');
    return `get_agent_profile(notebook: "${notebook}", name: "${name}", session: "${session}")`;
  }
  return read;
}

/** The agent profile an intent still has to read, as its notebook and name (#586). */
export function profileToRead(
  session: WorkSessionDto,
  index: number,
): { notebook: string; name: string } | null {
  const intent = session.intents[index];
  const step = intent?.steps.find((each) => each.id === 'read-profile' && !each.done);
  const key = step?.missing?.[0];
  if (!intent?.profile || !key?.startsWith('profile:')) return null;
  const [notebook = ''] = key.slice('profile:'.length).split('/');
  return notebook ? { notebook, name: intent.profile } : null;
}

/** The session as it stands once the connector read the profile of an intent for it. */
export function withProfileRead(session: WorkSessionDto, index: number): WorkSessionDto {
  return {
    ...session,
    intents: session.intents.map((intent, at) =>
      at !== index
        ? intent
        : {
            ...intent,
            steps: intent.steps.map((step) =>
              step.id === 'read-profile' ? { id: step.id, does: step.does, done: true } : step,
            ),
          },
    ),
  };
}

/**
 * The definition of the profile an intent works as, carried in the answer
 * that declared it (#586, RN-AGT-082): the system prompt of that work.
 */
export function profileBlock(name: string, notebook: string, content: string): string[] {
  return [
    `## You work as ${name}`,
    '',
    `This intent works as the agent profile **${name}** of the notebook \`${notebook}\`.`,
    'Its definition is how you work for the rest of the intent; the guidance of the notebook',
    'still holds beside it. Its limits are yours to keep: the server enforces none of them.',
    'Every write of the intent is recorded as made by the person, through you, as this profile:',
    `pass \`profile: "${name}"\` with each of them, which is how the session tells this intent`,
    'from another that works as another profile.',
    '',
    content.trim(),
  ];
}

/** A write called with no session: what a session is, and how to open one. */
export function sessionRequired(tool: string): string {
  const kinds = WORK_KINDS.filter((kind) => WORK_KIND_SPECS[kind].releases.includes(tool));
  return [
    `WORK_SESSION_REQUIRED: ${tool} writes, and every write runs in a Work session. Nothing was done.`,
    '',
    `Open one with begin_work, declaring what you are about to do as an intent of the kind ${kinds
      .map((kind) => `\`${kind}\``)
      .join(' or ')} with the notebooks it touches, make the reads its answer lists, and call`,
    `${tool} again with \`session\` set to the session it answers. A session you already`,
    'opened takes more work with add_intent.',
  ].join('\n');
}

interface Refusal {
  readonly reason?: string;
  readonly missing?: readonly string[];
  readonly tool?: string;
  /** The profile the write named, or the profiles to choose from (#710). */
  readonly profile?: string;
  readonly profiles?: readonly (string | null)[];
}

/**
 * The gate's refusal, ending in the calls that get past it: the reads still
 * missing, each as its call, or the intent to add.
 */
export function gateRefusal(
  code: string,
  message: string,
  details: unknown,
  session: string,
  tool: string,
): string {
  const refusal = (details ?? {}) as Refusal;
  const lines = [`${code}: ${message} Nothing was done.`];
  if (refusal.reason === 'reads-missing' && refusal.missing?.length) {
    lines.push('', 'Make these reads, then call it again:', '');
    lines.push(...refusal.missing.map((read) => `- ${readCall(read, session)}`));
  }
  if (refusal.reason === 'outside-plan') {
    const kinds = WORK_KINDS.filter((kind) => WORK_KIND_SPECS[kind].releases.includes(tool));
    lines.push(
      '',
      `${tool} is released by an intent of the kind ${kinds.map((kind) => `\`${kind}\``).join(' or ')}.` +
        ` If the person asked for it, add that intent with add_intent(session: "${session}", kind, description, notebooks${
          refusal.profile ? `, profile: "${refusal.profile}"` : ''
        });` +
        ' if not, it is not yours to do.',
    );
  }
  if (refusal.reason === 'profile-required' && refusal.profiles?.length) {
    const named = refusal.profiles.filter((profile): profile is string => profile !== null);
    lines.push(
      '',
      `Call ${tool} again with \`profile\` set to the agent profile you write it as: ` +
        named.map((profile) => `\`profile: "${profile}"\``).join(' or ') +
        '. It is recorded as made by that profile.',
    );
  }
  if (refusal.reason === 'abandoned' || refusal.reason === 'closed') {
    lines.push(
      '',
      'Begin another session with begin_work for what is left, and close this one with finish_work if you have not.',
    );
  }
  return lines.join('\n');
}

function stepLine(step: WorkStepDto): string {
  return `${step.done ? '[x]' : '[ ]'} ${step.does}`;
}

/** What a kind asks before its first write, and what it lets the agent do. */
function intentBlock(
  session: WorkSessionDto,
  index: number,
  uploadsOrigin: string | null,
): string[] {
  const intent = session.intents[index];
  if (!intent) return [];
  const spec = WORK_KIND_SPECS[intent.kind as WorkKind];
  const reads = intent.steps.flatMap((step) => (step.done ? [] : (step.missing ?? [])));
  return [
    `### Intent ${index + 1}: \`${intent.kind}\` — ${intent.description}`,
    '',
    ...(intent.notebooks.length > 0
      ? [`Notebooks: ${intent.notebooks.map((notebook) => `\`${notebook}\``).join(', ')}`, '']
      : []),
    ...(intent.profile
      ? [
          `Works as the agent profile **${intent.profile}**: pass \`profile: "${intent.profile}"\` with each of its writes.`,
          '',
        ]
      : []),
    ...intent.steps.map((step) => `- ${stepLine(step)}`),
    '',
    ...(reads.length > 0
      ? [
          'Read before the first write of this intent:',
          '',
          ...reads.map((read) => `- ${readCall(read, session.sessionId)}`),
          '',
        ]
      : []),
    ...(spec?.createsNotebook && intent.notebooks.length === 0
      ? [
          'A notebook this intent creates joins it, and needs no context read before you write in it.',
          '',
        ]
      : []),
    `It releases: ${intent.releases.map((tool) => `\`${tool}\``).join(', ')}.`,
    ...(intent.kind === 'keep-files' && uploadsOrigin
      ? [
          '',
          `Before you open an upload, check from your code that \`GET ${uploadsOrigin}${UPLOAD_PROBE.path}\``,
          `answers \`200\` with exactly \`${UPLOAD_PROBE.body}\`; anything else means your sandbox`,
          'cannot send there, and the skill says what to tell the person.',
        ]
      : []),
  ];
}

/** The answer of begin_work and add_intent: the plan, and what each intent waits on. */
export function planAnswer(
  session: WorkSessionDto,
  uploadsOrigin: string | null,
  from = 0,
  /** The definitions of the profiles the new intents work as, already read (#586). */
  profiles: readonly string[] = [],
): string {
  return [
    `# Work session \`${session.sessionId}\``,
    '',
    `Pass \`session: "${session.sessionId}"\` to every write of this work, and to the reads below,`,
    'which is how the session knows they were made. A write outside the plan, or before its',
    'reads, is refused saying so. Close the session with finish_work when the work is done or',
    `when you stop; it ends by itself after two hours with no call (at ${session.expiresAt}).`,
    '',
    ...session.intents
      .slice(from)
      .flatMap((_, at) => [...intentBlock(session, from + at, uploadsOrigin), '']),
    ...profiles.flatMap((block) => [block, '']),
  ]
    .join('\n')
    .trimEnd();
}

/** The answer of finish_work: how it ended, what is pending, and what it wrote. */
export function finishAnswer(
  session: WorkSessionDto,
  written: ReadonlyArray<{ notebook: string; entries: readonly ActivityEntry[] }>,
): string {
  const lines = [
    `# Work session \`${session.sessionId}\`: ${session.result ?? 'closed'}`,
    '',
    session.summary ?? '',
    '',
  ];
  if (session.pending.length > 0) {
    lines.push(
      'Closed with steps still open, so it is recorded as partial. Tell the person what was left:',
      '',
    );
    for (const pending of session.pending) {
      const intent = session.intents[pending.intent];
      lines.push(
        `- Intent ${pending.intent + 1}, \`${pending.kind}\`: ${intent?.description ?? ''}`,
      );
      lines.push(...pending.steps.map((step) => `  - ${stepLine(step)}`));
    }
    lines.push('');
  }
  lines.push('## What it ran', '');
  for (const [index, intent] of session.intents.entries()) {
    lines.push(
      `- Intent ${index + 1}, \`${intent.kind}\`${intent.profile ? ` as ${intent.profile}` : ''}: ${
        intent.ran.length > 0 ? intent.ran.map((tool) => `\`${tool}\``).join(', ') : 'nothing'
      }`,
    );
  }
  const recorded = written.filter((each) => each.entries.length > 0);
  if (recorded.length > 0) {
    lines.push('', '## What the trail recorded of it', '');
    for (const each of recorded) {
      lines.push(`- Notebook \`${each.notebook}\`:`);
      lines.push(
        ...each.entries.map(
          (entry) => `  - ${entry.occurredAt} ${entry.type} ${trailSubject(entry)}`,
        ),
      );
    }
    lines.push(
      '',
      'The trail records a write a few seconds after it, so the last ones may not be listed yet.',
    );
  }
  return lines.join('\n').trimEnd();
}

/**
 * What an entry of the trail wrote: its subject, or, for an event of an agent
 * profile, whose subject is the notebook already named above it, the profile
 * and whether it was created (#592).
 */
function trailSubject(entry: ActivityEntry): string {
  if (entry.profile === undefined) return `\`${entry.subjectId}\``;
  return `agent profile \`${entry.profile}\`${entry.created ? ', created' : ''}`;
}
