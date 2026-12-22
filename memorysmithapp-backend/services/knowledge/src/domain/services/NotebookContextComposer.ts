/**
 * NotebookContextComposer builds the Notebook Context: the guidance in full plus the
 * annotated tree, in one document.
 *
 * It lives in the DOMAIN because the shape of this document IS the product,
 * not a presentation detail: it is the exact equivalent of what an agent gets
 * today by reading the guidance and running `ls -R` on a local folder,
 * in a single call.
 *
 * Four decisions are visible in the format:
 *  - the description of each folder comes along, because it is what steers
 *    where the agent writes, and that is why it is mandatory (RN-KNW-006);
 *  - the order is the DEFINED order, numbered, because it is signal (PP9);
 *  - the note count comes along, so the agent knows where the mass is before
 *    asking for any listing;
 *  - the IDENTIFIER of each folder comes along (RN-AGT-020), because it is the
 *    argument every folder tool takes and the only stable address a folder
 *    has. The numbering is derived from the current position among siblings,
 *    so reordering changes it and it can never serve as an address. Without
 *    the identifier here it is returned exactly once, by `create_folder`, and
 *    a session that created nothing can read this notebook and not write in it;
 *  - and the RESERVED VOCABULARY comes along (RN-AGT-025), because an agent
 *    landing in a notebook has no other way to tell an attribute name that means
 *    something everywhere from one that belongs to this notebook alone.
 *
 * The vocabulary arrives as an argument and is never read here: the domain
 * knows no specification, and the list reaches this function from the
 * composition root, which is the one layer allowed to read the specification.
 *
 * The labels are en-US because the MCP surface is the public contract and the
 * canonical locale is en_US (AGENTS.md, language policy). The notebook content
 * itself is whatever language its authors write in.
 */

import type { FolderId } from '@memorysmithapp/kernel';
import type { Notebook } from '../notebook/Notebook.js';
import type { Folder } from '../notebook/Folder.js';
import { NOTEBOOK_LIMITS } from '../values.js';

export interface NotebookContextInput {
  readonly notebook: Notebook;
  /** The guidance Markdown, already read from the ContentStore by the use case. */
  readonly guidance: string | null;
  /**
   * The agent profiles the notebook declares (#586), by name and description,
   * served after the Guidance; absent or empty when it declares none.
   */
  readonly profiles?: readonly { readonly name: string; readonly description: string }[];
  /**
   * The attribute names the specification reserves, in the order it declares
   * them, read from the specification by whoever wired this up.
   */
  readonly reservedVocabulary: readonly string[];
}

/**
 * The agent profiles, after the Guidance (#586, RN-AGT-082): the roles this
 * notebook declares for its assistant. The Guidance holds for every one of
 * them; a profile's body is read whole with get_agent_profile, and an intent
 * of a Work session names the one it works as.
 */
function profilesSection(
  profiles: readonly { readonly name: string; readonly description: string }[],
): string[] {
  if (profiles.length === 0) return [];
  const lines = [
    '',
    '## Agent profiles',
    '',
    'The roles this notebook declares for the assistant that works in it. The Guidance above ' +
      'holds for every one of them. An intent of a Work session names the profile it works as ' +
      '(`profile` in begin_work and add_intent)' +
      (profiles.length === 1
        ? ', and takes the only one when it names none.'
        : ', and must name one, since there are several.') +
      ' Read its whole definition with get_agent_profile before working as it.',
    '',
  ];
  for (const profile of profiles) lines.push(`- **${profile.name}**: ${profile.description}`);
  return lines;
}

export function composeNotebookContext(input: NotebookContextInput): string {
  const { notebook, guidance, reservedVocabulary } = input;
  const lines: string[] = [`# Notebook: ${notebook.name.value}`];

  if (guidance && guidance.trim().length > 0) {
    lines.push('', guidance.trim());
  } else {
    lines.push(
      '',
      '_This notebook has no guidance yet. Ask the notebook owner to write one before ' +
        'creating notes, since it is what declares the conventions of this notebook._',
    );
  }

  lines.push(...profilesSection(input.profiles ?? []));
  lines.push(...reservedSection(reservedVocabulary));
  lines.push('', '## Structure');

  const folders = notebook.folders;
  if (folders.size === 0) {
    lines.push('', '_This notebook has no folders yet._');
    return lines.join('\n') + '\n';
  }

  /**
   * How much the notebook holds, said once and before the tree (RN-AGT-032).
   * The notes are the sum of the counts printed beside each folder below, so
   * the two agree in the same document; the folders are said against their
   * ceiling, because that one refuses and truncates (RN-KNW-010). There is no
   * ceiling of notes to say them against.
   */
  const notes = folders.all().reduce((total, folder) => total + notebook.noteCountOf(folder.id), 0);
  lines.push(
    '',
    `${notes} ${notes === 1 ? 'note' : 'notes'} · ${folders.size} of ${NOTEBOOK_LIMITS.maxFolders} folders`,
    '',
  );

  let rendered = 0;
  let truncated = false;

  const render = (parentId: FolderId | null, prefix: string): void => {
    if (truncated) return;
    const children = folders.childrenOf(parentId);
    children.forEach((folder, index) => {
      if (truncated) return;
      if (rendered >= NOTEBOOK_LIMITS.maxFolders) {
        truncated = true;
        return;
      }
      rendered += 1;
      const numbering = prefix ? `${prefix}${index + 1}` : `${index + 1}`;
      lines.push(
        `${indentFor(numbering)}${numbering}. ${describe(folder, notebook, folders.childrenOf(folder.id).length > 0)}`,
      );
      render(folder.id, `${numbering}.`);
    });
  };

  render(null, '');

  if (truncated) {
    // A write never passes the folder ceiling (RN-KNW-010); a notebook above it
    // is truncated WITH AN EXPLICIT WARNING rather than silently.
    lines.push(
      '',
      `_Truncated: this notebook holds more than ${NOTEBOOK_LIMITS.maxFolders} folders, ` +
        'so the tree above is incomplete._',
    );
  }

  return lines.join('\n') + '\n';
}

/**
 * What the frontmatter reserves, and where the question it does not reserve is
 * answered.
 *
 * Who wrote a note and when is recorded by the audit trail of every write, with
 * the person and the connector, and nobody types it (INV-07).
 * Teaching a frontmatter value for it put the e-mail of the connected account
 * into notes other people produced, so the section teaches none: it says where
 * the answer already is (RN-AGT-025).
 */
function reservedSection(vocabulary: readonly string[]): string[] {
  if (vocabulary.length === 0) return [];
  return [
    '',
    '## Reserved attributes',
    '',
    'These attribute names mean the same thing in every notebook, in every ' +
      'language, and are always written in en-US: ' +
      vocabulary.map((key) => `\`${key}\``).join(', ') +
      '. Every other attribute belongs to this notebook, and its name is whatever ' +
      'the Guidance says it is.',
    '',
    'Reserving a name is a guarantee, not a prohibition: a notebook may keep ' +
      'writing `etiquetas:` and it stays indexed like any other attribute. What ' +
      'the reserved name buys is that a tool reading two notebooks can offer one ' +
      'column over both.',
    '',
    '`name` is what a note is called: the title its page shows and what every link ' +
      'resolves against. A note written without `name:` has no name, and no link can ' +
      'reach it.',
    '',
    'Who wrote a note and when is answered by its history: `note_history` records ' +
      'every write with the person and the connector, and this product never writes ' +
      'an attribute into the body of a note. Any other attribute, a date or an ' +
      'author included, is this notebook’s own, and its Guidance says whether it ' +
      'is written.',
  ];
}

/** One level of the numbering is one level of indentation. */
function indentFor(numbering: string): string {
  const depth = numbering.split('.').filter((part) => part.length > 0).length;
  return '   '.repeat(Math.max(0, depth - 1));
}

function describe(folder: Folder, notebook: Notebook, hasChildren: boolean): string {
  const name = hasChildren ? `${folder.name.value}/` : folder.name.value;
  const notes = notebook.noteCountOf(folder.id);
  // A folder that keeps its notes in subfolders is not empty, and an agent has
  // no tooltip: it is told both, because the notes held directly are what
  // matter when choosing where to write (RN-AGT-035).
  const below = hasChildren
    ? notebook.folders
        .descendantsOf(folder.id)
        .reduce((total, each) => total + notebook.noteCountOf(each.id), 0)
    : 0;
  const annotations = [
    hasChildren
      ? `${notes} ${notes === 1 ? 'note' : 'notes'} here, ${below} in subfolders`
      : `${notes} ${notes === 1 ? 'note' : 'notes'}`,
  ];
  // Said, so an agent knows some of these notes were set aside before it lists
  // them (RN-AGT-091).
  const archived = notebook.archivedCountOf(folder.id);
  if (archived > 0) annotations.push(`${archived} archived`);
  if (notebook.hasTemplate(folder.id)) annotations.push('has TEMPLATE.md');
  // Said only where it is not the default, so the agent knows before it writes
  // that a note lands by its name here and that there is no place to move it to
  // (RN-KNW-056).
  if (folder.noteOrder === 'alphabetical') annotations.push('notes ordered by name');
  // The identifier is fenced as code so that reading it and copying it into
  // the next call are the same gesture (RN-AGT-020).
  return `**${name}** \`${folder.id.value}\`: ${folder.description.value} (${annotations.join(', ')})`;
}
