/**
 * No text the product serves to an agent cites a business rule code
 * (RN-AGT-021).
 *
 * The codes address a line of `docs/PRD.md`, a document whoever
 * reads the MCP surface does not have. Inside a served answer `RN-AGT-020` is
 * a symbol that does not resolve: an agent drops it as noise, or reads it as
 * something addressable — a notebook, a folder, a rule to cite back — and spends
 * a step on it. The sentence around it always stated the whole fact anyway.
 *
 * The traceability is real and it stays where the other ~50 occurrences are:
 * in comments and docblocks, next to the implementation. This test only
 * separates the two audiences, and it exists because the boundary is easy to
 * cross by writing one honest-looking parenthesis.
 */

import { describe, expect, it } from 'vitest';
import { DECLARED_SILENCE, RECOGNISED_NOTATION } from '@memorysmithapp/contracts';
import { TOOL_CATALOG } from '../src/mcp/catalog.js';
import { PRODUCTION_DEFAULT } from '../src/mcp/environment.js';
import { serverInstructions } from '../src/mcp/instructions.js';
import { SKILLS, skillNamed } from '../src/mcp/skills.js';
import { UNNAMED_NOTE_NOTICE } from '../src/mcp/tools.js';
import { whoAmI } from '../src/mcp/whoami.js';
import type { AgentCaller, NotebookListing } from '../src/mcp/gateway.js';

const RULE_CODE = /RN-[A-Z]{3}-\d{3}/;

const caller: AgentCaller = {
  userId: 'user-1',
  email: 'someone@example.test',
  subscriptionId: 'sub-1',
};

const connector = { clientId: 'https://claude.ai/mcp', clientName: 'Claude' };

const notebooks: readonly NotebookListing[] = [
  {
    notebookId: 'v-1',
    name: 'Procurement',
    description: 'What we decided and why',
    noteCount: 12,
    ownership: 'own',
    tags: [],
    personalTags: [],
  },
  {
    notebookId: 'v-2',
    name: 'Research',
    description: 'What another subscription learned',
    noteCount: 3,
    ownership: 'shared',
    owner: 'owner@example.test',
    access: 'reader',
    tags: [],
    personalTags: [],
  },
];

/** Everything the connector puts in front of an agent, in one list. */
function servedText(): Array<{ where: string; text: string }> {
  return [
    { where: 'whoami', text: whoAmI(caller, connector, notebooks) },
    { where: 'whoami, with no notebook to reach', text: whoAmI(caller, connector, []) },
    { where: 'whoami, with no connector recorded', text: whoAmI(caller, null, notebooks) },
    {
      where: 'whoami, in staging',
      text: whoAmI(caller, connector, notebooks, {
        environment: 'staging',
        version: '0.6.0-rc.12+a1b2c3d',
        commit: 'a1b2c3d',
      }),
    },
    {
      where: 'whoami, with the upload host of its environment',
      text: whoAmI(
        caller,
        connector,
        notebooks,
        PRODUCTION_DEFAULT,
        'https://uploads.memorysmith.app',
      ),
    },
    { where: 'the instructions of the handshake', text: serverInstructions(PRODUCTION_DEFAULT) },
    {
      where: 'the instructions of the handshake, in staging',
      text: serverInstructions({
        environment: 'staging',
        version: '0.6.0-rc.12+a1b2c3d',
        commit: 'a1b2c3d',
      }),
    },
    { where: 'the notice of a note written with no name', text: UNNAMED_NOTE_NOTICE },
    ...TOOL_CATALOG.flatMap((tool) => [
      { where: `${tool.name}.title`, text: tool.title },
      { where: `${tool.name}.description`, text: tool.description },
      { where: `${tool.name}.inputSchema`, text: JSON.stringify(tool.inputSchema) },
    ]),
    ...SKILLS.flatMap((skill) => [
      { where: `skill ${skill.name}.task`, text: skill.task },
      { where: `skill ${skill.name}.body`, text: skill.body },
    ]),
    ...RECOGNISED_NOTATION.flatMap((entry) => [
      { where: `notation ${entry.id}.effect`, text: entry.effect },
      { where: `notation ${entry.id}.syntax`, text: entry.syntax },
      { where: `notation ${entry.id}.example`, text: entry.example },
    ]),
    // Written in this repository rather than imported, which is exactly why
    // they are checked here: the profile's own text was never going to cite an
    // `RN-` code, and ours could.
    ...DECLARED_SILENCE.flatMap((entry) => [
      { where: `silence ${entry.id}.effect`, text: entry.effect },
      { where: `silence ${entry.id}.syntax`, text: entry.syntax },
      { where: `silence ${entry.id}.example`, text: entry.example },
    ]),
  ];
}

describe('the MCP surface does not cite the repository at the agent', () => {
  it.each(servedText())('$where carries no rule code', ({ text }) => {
    expect(text).not.toMatch(RULE_CODE);
  });

  it('still says the whole fact the folder-identifier paragraph carried', () => {
    const text = whoAmI(caller, connector, notebooks);

    expect(text).toContain('the identifier of each folder');
    expect(text).toContain('never have to have');
    expect(text).toContain('created a folder to write in it');
  });

  it('checks something: the list of served text is not empty', () => {
    expect(servedText().length).toBeGreaterThan(20);
  });
});

/**
 * How a note is named is said once, positively, and a heading is said to be the
 * structure of the body. The same prohibition stated in eight places taught
 * agents to distrust headings, and they copied it into the Guidances they
 * wrote, where a notebook states its own conventions.
 */
describe('the MCP surface teaches the name of a note without prohibiting', () => {
  const PROHIBITION = /never names|names nothing|renames nothing|nothing else names/;

  it.each(servedText())('$where states no prohibition about naming', ({ text }) => {
    expect(text).not.toMatch(PROHIBITION);
  });

  it('says what a heading is for, and where the headings of a body start', () => {
    const body = skillNamed('write-notes')?.body ?? '';
    expect(body).toContain('its headings are the structure of');
    expect(body).toContain('starting at `#`');
    expect(body).toContain('[[Lei 14.133#Article 75]]');
  });

  it('keeps the notice of a note written with no name as it was', () => {
    expect(UNNAMED_NOTE_NOTICE).toContain('no link can reach it');
  });
});

/**
 * The conversion a notebook arriving with inline tags is offered (RN-PRT-007).
 *
 * It is a SKILL and not a tool, for a structural reason: reading `#subject`
 * for meaning would make the backend a third sanctioned reader of content,
 * against PP4 and RN-DSC-033. So what is asserted here is that the method
 * carries the four things that make it safe, because a skill that teaches
 * half of them is worse than none — it would put an agent halfway through a
 * migration nobody agreed to.
 */
describe('the product teaches the conversion instead of performing it', () => {
  const skill = skillNamed('convert-inline-tags');

  it('exists, and whoami indexes it, because the index is derived', () => {
    expect(skill).toBeDefined();
    expect(whoAmI(caller, connector, notebooks)).toContain('convert-inline-tags');
  });

  it('teaches what is NOT a tag, which is where the false positives live', () => {
    const body = skill?.body ?? '';
    expect(body).toContain('# Heading');
    expect(body).toContain('#ff0000');
    expect(body).toContain('C#');
    expect(body).toMatch(/fragment/i);
  });

  it('requires a proposal, and a person accepting it', () => {
    const body = skill?.body ?? '';
    expect(body).toMatch(/propose/i);
    expect(body).toMatch(/accept/i);
    // "Proceeding unless told otherwise" is the failure mode, and it is named.
    expect(body).toContain('unless told otherwise');
  });

  it('requires an ordinary authored write, one note at a time', () => {
    const body = skill?.body ?? '';
    expect(body).toContain('update_note');
    expect(body).toContain('baseRevision');
    expect(body).toMatch(/one note at a time/i);
    expect(body).toMatch(/history/i);
  });

  it('forbids rewriting the body, because the inline tag is the author bytes', () => {
    expect(skill?.body ?? '').toMatch(/Do not remove the inline tags/i);
  });

  it('says why the product does not do it itself', () => {
    // A method that reads as an unexplained restriction gets worked around.
    expect(skill?.body ?? '').toMatch(/third reader/i);
  });
});

describe('the skill keep-tables shows the columns before the table exists (#407)', () => {
  const body = skillNamed('keep-tables')?.body ?? '';
  const ways = body.slice(
    body.indexOf('## Where the rows come from'),
    body.indexOf('## The schema'),
  );

  it('says so once for every way the rows arrive, before the ways', () => {
    const before = ways.slice(0, ways.indexOf('1. **A file'));
    expect(before).toMatch(/Whichever way they come/);
    expect(before).toMatch(/only after they answer/);
  });

  it('asks rows the person types to wait for the answer too, not only a file', () => {
    const typed = ways.slice(ways.indexOf('2. **No file'));
    expect(typed).toMatch(/Propose the columns/);
    expect(typed.indexOf('wait for the answer')).toBeLessThan(typed.indexOf('insert_rows'));
  });

  it('reads "build it for me" as a request for the result, not an approval of the columns', () => {
    expect(ways).toMatch(/asked for the result, not for columns they never saw/);
  });
});

describe('the skill design-notebook declares an optional key in the frontmatter of the template (#409)', () => {
  const body = skillNamed('design-notebook')?.body ?? '';
  const templates = body.slice(body.indexOf('## Templates'), body.indexOf('## Formatting'));

  it('puts every key a note may carry in the frontmatter block, the optional ones too', () => {
    expect(templates).toMatch(/Every key a note of the folder may carry is in that block/);
    expect(templates).toMatch(/the optional ones\s+too/);
  });

  it('shows an optional key with a placeholder that says when the line goes', () => {
    expect(templates).toMatch(/`follow_up: <YYYY-MM-DD, [^`]*remove the line otherwise>`/);
  });

  it('never declares a key in a placeholder of the body', () => {
    expect(templates).toMatch(/Never declare a key in a placeholder of the body/);
  });
});
