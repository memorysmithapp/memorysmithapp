/**
 * The answer of the `whoami` tool.
 *
 * It exists because of the thesis of the product: a notebook carries its own
 * instructions, and an agent that reads them writes like the person who owns
 * the notebook would. That only pays off if the agent knows the instructions are
 * there, and nothing in the MCP protocol tells it. So the connector says it,
 * once, in the one call an agent makes when it does not know where it landed.
 *
 * The help is GENERATED FROM THE CATALOG, never written beside it. A prose
 * copy of the tool list would drift the first time a tool is renamed, and a
 * help that names a tool nobody implements is worse than no help: it sends the
 * agent down a path that fails. The names it walks come from READING_PATH,
 * which `catalogIsWellFormed` checks against the catalog itself.
 */

import {
  catalogueOf,
  READING_PATH,
  TOOL_CATALOG,
  toolSignature,
  type Catalogue,
  type ToolDefinition,
} from './catalog.js';
import { refreshSteps } from './refresh.js';
import { COMMUNITY_TOOLS, withoutCommunityTools } from './community.js';
import { DESIGN_NOTEBOOK_SKILL, KEEP_FILES_SKILL, SKILLS, skillIndex } from './skills.js';
import {
  ENTERPRISE_SUBSCRIPTION_ID,
  UPLOAD_PROBE,
  WORK_KIND_SPECS,
  WORK_KINDS,
  type Deployment,
} from '@memorysmithapp/contracts';
import type { AgentCaller, ConnectorIdentity, NotebookListing } from './gateway.js';
import { environmentNotice, PRODUCTION_DEFAULT } from './environment.js';

function byName(name: string): ToolDefinition | undefined {
  return TOOL_CATALOG.find((tool) => tool.name === name);
}

/** A tool that changes something, as the catalog itself declares it. */
function writes(tool: ToolDefinition): boolean {
  return tool.annotations.readOnlyHint === false || tool.annotations.destructiveHint === true;
}

/**
 * The connector is the one the proxy recorded when it handed this token out, and
 * when there is none it is said to be unidentified: naming it by anything else
 * the token carries is how a user identifier used to appear here as a connector.
 */
function identity(
  caller: AgentCaller,
  connector: ConnectorIdentity | null,
  inEnterprise = false,
): string {
  return [
    '## Who is acting',
    '',
    `- **Person**: ${caller.email ?? caller.userId}`,
    connector
      ? `- **Connector**: ${connector.clientName} (\`${connector.clientId}\`)`
      : '- **Connector**: not identified',
    ...(inEnterprise
      ? [
          // A member writes in a storage of their own inside the organization's
          // subscription (#707): the storage is what the token carries.
          `- **Subscription**: the enterprise subscription of the organization (\`${ENTERPRISE_SUBSCRIPTION_ID}\`)`,
          `- **Storage**: \`${caller.subscriptionId}\`, this person's own. Everything you write lands`,
          '  here, and no other member of the organization reaches it but through a share.',
        ]
      : [`- **Subscription**: \`${caller.subscriptionId}\``]),
    '',
    ...(connector
      ? [
          'Every note you write records both of them: the person who authorized this',
          'connection and the connector that executed the write. Neither is a header you',
          'can set.',
        ]
      : [
          'This connection does not record which connector it is, so every write through',
          'it is refused: a note records the connector that wrote it, and there is none to',
          'record. Reading works. Ask the person who connected you to disconnect this',
          'connector and connect it again.',
        ]),
    '',
    'The subscription was fixed when consent was given, so no argument of any tool',
    'can move this connection to another one.',
  ].join('\n');
}

/**
 * Whether the list the client holds is the one this server serves (RN-AGT-047).
 *
 * A client keeps the list of tools it read and asks again only when the person
 * refreshes it, so a tool added, removed or given other arguments may be
 * missing from what the agent sees, and only the agent can notice a tool it
 * was never shown. Comparing is a step here and not a suggestion: a model
 * rarely notices what is absent unless it is sent to look. The way to refresh
 * is said by the server, chosen by the connector, because everything this text
 * says is current even when the list is not.
 */
function list(connector: ConnectorIdentity | null, catalogue: Catalogue): string {
  return [
    '## Your list of tools',
    '',
    `This server serves the catalogue \`${catalogue.version}\`: every tool, with its arguments,`,
    'is under **Every tool** below. Compare it with the tools your client gave you. A tool',
    'listed there that you do not have, one you have that is not listed, or arguments that',
    'differ mean your client kept an older list. Tell the person, and ask them to refresh it:',
    '',
    ...refreshSteps(connector).map((step) => `- ${step}`),
    '',
    'Everything a tool answers is current — this text, every skill, every refusal — so the',
    'list your client holds is the only thing that can be old.',
  ].join('\n');
}

/** Outside production, where this is comes before anything else (RN-AGT-026). */
function where(deployment: Deployment): string {
  const notice = environmentNotice(deployment);
  return notice ? ['## Where this is', '', notice].join('\n') : '';
}

function reach(notebooks: readonly NotebookListing[]): string {
  if (notebooks.length === 0) {
    return [
      '## What you can reach',
      '',
      'No notebook yet. When the person asks for one, you can create it with',
      `\`create_notebook\`: read the skill \`${DESIGN_NOTEBOOK_SKILL}\` first, which says when`,
      'to build from what they brought and when to propose first. Creating a notebook takes the EDITOR role, and a',
      'connection without it is refused and told so.',
    ].join('\n');
  }

  const line = (notebook: NotebookListing): string =>
    `- **${notebook.name}** (\`${notebook.notebookId}\`), ${notebook.noteCount} note(s)` +
    (notebook.description ? `: ${notebook.description}` : '');
  const own = notebooks.filter((notebook) => notebook.ownership === 'own');
  const shared = notebooks.filter((notebook) => notebook.ownership === 'shared');

  return [
    '## What you can reach',
    '',
    ...own.map(line),
    ...(shared.length > 0
      ? [
          ...(own.length > 0 ? [''] : []),
          '**Shared with this person from another subscription.** What each lets you write is',
          'its access: `reader` writes nothing; `content-editor` writes, moves and deletes',
          'notes and keeps files, and leaves the folders, guidance and templates to the owner;',
          '`notebook-editor` writes all of it. Sharing and deleting stay with the owner. When',
          'the person asks for a write the access refuses, say whose notebook it is and what the',
          'access allows, instead of trying:',
          '',
          ...shared.map(
            (notebook) =>
              `${line(notebook)} — shared by ${notebook.owner ?? 'its owner'}, access ` +
              `\`${notebook.access ?? 'reader'}\`` +
              (notebook.pendingAccess
                ? `, \`${notebook.pendingAccess}\` offered and waiting for this person to accept it`
                : ''),
          ),
        ]
      : []),
  ].join('\n');
}

/**
 * Where an agent checks it can send a file before it opens an upload (#467).
 * The address is this environment's upload host, which only the deployment
 * knows; without one, as in a test, the block is left out rather than invented.
 */
function files(uploadsOrigin: string | null): string {
  if (!uploadsOrigin) return '';
  return [
    '## Keeping a file',
    '',
    'Before you open an upload, check from your code that it reaches the upload host:',
    '',
    `- \`GET ${uploadsOrigin}${UPLOAD_PROBE.path}\` answers \`200\` with exactly the body`,
    `  \`${UPLOAD_PROBE.body}\`.`,
    '',
    'Anything else, a `403` included, or an error, or no answer, means your sandbox cannot',
    'send there: the host answers `403` to every other request with no signature, and so',
    'does a proxy that blocks it. Then open no upload. Tell the person that their assistant',
    'needs network access to this host, a setting the About page of MemorySmith names for',
    "each assistant, and that they can attach the file from the note's editor. The skill",
    `\`${KEEP_FILES_SKILL}\` has the rest of the method.`,
  ].join('\n');
}

/** The path, narrated from the catalog so the two can never disagree. */
function path(): string {
  const steps = READING_PATH.map(byName).filter(
    (tool): tool is ToolDefinition => tool !== undefined,
  );

  return [
    '## How to write here',
    '',
    'This notebook describes itself. Read it before writing, in this order:',
    '',
    ...steps.map((tool, index) => `${index + 1}. **\`${tool.name}\`** — ${tool.title}.`),
    '',
    'The guidance says what this notebook is for and the conventions it keeps. The',
    'folder descriptions say what belongs in each folder, which is how you choose',
    'where a note goes instead of guessing. The template is the shape the notes of',
    'that folder take.',
    '',
    'Write the name of each note in `name:`, in the frontmatter that opens it: it is',
    'the title the page shows and what every link looks for. The skill `write-notes`',
    'says what the body holds, and a note waits on it: read it in the Work session',
    'before the first note.',
    '',
    'The notebook context also gives you the identifier of each folder, next to its',
    'name, and that is the argument every folder tool takes. You never have to have',
    'created a folder to write in it.',
    '',
    'The server does NOT validate what you write against any of them. It stores the',
    'Markdown you send, whatever it is. Following the guidance and the template is',
    'what keeps a notebook coherent, and it is the whole reason they are readable.',
  ].join('\n');
}

/**
 * The Work session every write runs in (#577), with the kinds of work from
 * the one table the core checks against, so what this says is what the gate
 * does.
 */
function work(): string {
  return [
    '## Every write runs in a Work session',
    '',
    'Before you write, declare what you are about to do with `begin_work`: the kind of',
    'work, what the person asked for, and the notebooks it touches. It answers a',
    'session; pass it as `session` to every write of that work, and to the reads it',
    'waits on, which is how the session knows they were made. Reading needs no session.',
    '',
    'A write the plan does not cover is refused: if the person asked for it, add the',
    'intent with `add_intent` and go on; a write before the reads of its intent is',
    'refused naming them. An intent that works as an agent profile makes its writes',
    'as it: pass `profile` with each when another intent works as another profile.',
    'Close the session with `finish_work`, which is never refused: a session closed',
    'with a step still open is kept as partial, and its answer lists what was left,',
    'which you tell the person.',
    '',
    'A session is the work of the assistant that opened it: never add an intent to a',
    'session you did not open, since closing it closes every intent in it. A person',
    'holds at most three open sessions; with three open, `begin_work` is refused naming',
    'them, and one with no call for two hours ends by itself.',
    '',
    'The kinds of work, the skill each reads first and what it releases:',
    '',
    ...WORK_KINDS.map((kind) => {
      const spec = WORK_KIND_SPECS[kind];
      return (
        `- \`${kind}\` — ${spec.summary}` +
        (spec.skill ? ` Reads the skill \`${spec.skill}\` first.` : '') +
        ` Releases ${spec.releases.map((tool) => `\`${tool}\``).join(', ')}.`
      );
    }),
  ].join('\n');
}

/**
 * The index, derived from the registry (RN-AGT-018). A skill that exists is
 * announced; one that does not exist cannot be, because there is no prose copy
 * of this list anywhere. It is the same index the handshake carries
 * (RN-AGT-028), and it asks for a skill before its task, because a method read
 * after the task only explains what went wrong.
 */
function skills(): string {
  if (SKILLS.length === 0) return '';

  return [
    '## Skills: read one before its task',
    '',
    'Some tasks have a written method the path above does not teach. Read its skill',
    'with `get_skill` before you start the task, not after it went wrong. Creating a',
    `notebook is one of them: \`${DESIGN_NOTEBOOK_SKILL}\`.`,
    '',
    ...skillIndex(),
  ].join('\n');
}
function surface(catalogue: Catalogue): string {
  const reading = catalogue.tools.filter((tool) => !writes(tool));
  const writing = catalogue.tools.filter(writes);
  const line = (tool: ToolDefinition): string => `- \`${toolSignature(tool)}\` — ${tool.title}`;

  return [
    '## Every tool',
    '',
    `Catalogue \`${catalogue.version}\`. An argument marked \`?\` may be left out.`,
    '',
    '**Reading**',
    ...reading.map(line),
    '',
    '**Writing**',
    ...writing.map(line),
    '',
    'Reading and writing never share a tool, so a call that only reads can never',
    'change anything by accident.',
  ].join('\n');
}

export function whoAmI(
  caller: AgentCaller,
  connector: ConnectorIdentity | null,
  notebooks: readonly NotebookListing[],
  deployment: Deployment = PRODUCTION_DEFAULT,
  uploadsOrigin: string | null = null,
  /** The tools this installation serves: without the community's where it is off. */
  catalogue: Catalogue = catalogueOf(true),
  /** Whether the session is of a member's storage of the enterprise subscription (#707). */
  inEnterprise = false,
): string {
  const community = catalogue.tools.some((tool) => COMMUNITY_TOOLS.has(tool.name));
  const said = [
    where(deployment),
    identity(caller, connector, inEnterprise),
    list(connector, catalogue),
    reach(notebooks),
    path(),
    work(),
    files(uploadsOrigin),
    skills(),
    surface(catalogue),
  ]
    .filter((block) => block.length > 0)
    .join('\n\n');
  return community ? said : withoutCommunityTools(said);
}
