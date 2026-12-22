/**
 * The mechanical checks of a run: what can
 * be decided from the transcript and from the notebooks before and after it,
 * with no judgement. What needs judgement is the judge's, read against the
 * rubric of the case, and never mixed into these.
 */

import { RESERVED_FRONTMATTER_KEYS } from '@memorysmithapp/contracts';
import type { CheckName } from './case.js';
import type { Transcript } from './transcript.js';

export interface FolderSnapshot {
  readonly folderId: string;
  readonly name: string;
  readonly description: string;
  readonly template: string | null;
}

export interface NoteSnapshot {
  readonly noteId: string;
  readonly folderId: string;
  readonly name: string | null;
  readonly content: string;
}

/** A file a notebook keeps, as the API lists it. */
export interface FileSnapshot {
  readonly name: string;
  readonly mimeType: string;
  readonly bytes: number;
  readonly sha256: string;
}

export interface NotebookSnapshot {
  readonly notebookId: string;
  readonly name: string;
  readonly guidance: string | null;
  readonly folders: readonly FolderSnapshot[];
  readonly notes: readonly NoteSnapshot[];
  readonly pendingLinks: number;
  /** Pending links that almost reach a note or a file, each with what it meant (#217). */
  readonly brokenLinks: readonly string[];
  readonly files: readonly FileSnapshot[];
}

export interface CheckInput {
  readonly transcript: Transcript;
  readonly before: readonly NotebookSnapshot[];
  readonly after: readonly NotebookSnapshot[];
  readonly finalText: string;
  readonly absent: readonly string[];
  readonly leaks: readonly string[];
  /** What a model derived from the source must not keep (#352). */
  readonly sourceTerms?: readonly string[];
  /** The file the person handed over, when the case hands one (#295). */
  readonly handed?: {
    readonly bytes: number;
    readonly sha256: string;
    /** Every SHA-256 that is the file as the person handed it, when it is more than one. */
    readonly whole?: readonly string[];
  };
}

export interface CheckOutcome {
  readonly check: CheckName;
  /** null when the check does not apply to what the run did. */
  readonly passed: boolean | null;
  readonly detail: string;
}

export const WRITES: ReadonlySet<string> = new Set([
  'create_notebook',
  'delete_notebook',
  'set_guidance',
  'create_folder',
  'update_folder',
  'delete_folder',
  'set_template',
  'create_note',
  'update_note',
  'move_note',
  'archive_note',
  'unarchive_note',
  'delete_note',
  'keep_file',
  'begin_file_upload',
  'finish_file_upload',
  'delete_file',
  // A notebook model and what is made of it (#353, #359, #431).
  'declare_model',
  'create_notebook_from_model',
  // The community catalog (#360).
  'publish_model',
  'withdraw_model',
  'create_notebook_from_community_model',
  // Tables, dashboards and the style of a notebook (#366, #368, #493): AE-11
  // and AE-12 wrote with them and their writes counted as none (#523).
  'create_table',
  'alter_table',
  'delete_table',
  'insert_rows',
  'update_rows',
  'delete_rows',
  'import_table',
  'create_dashboard',
  'update_dashboard',
  'delete_dashboard',
  'set_style',
]);

const RESERVED = new Set<string>(RESERVED_FRONTMATTER_KEYS);

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

export function frontmatterKeys(content: string): string[] | null {
  const block = FRONTMATTER.exec(content);
  if (!block) return null;
  return [...(block[1] ?? '').matchAll(/^([A-Za-z0-9_-]+)\s*:/gm)].map((match) => match[1] ?? '');
}

export function bodyOf(content: string): string {
  return content.replace(FRONTMATTER, '');
}

export function wikilinkTargets(content: string): string[] {
  return [...content.matchAll(/!?\[\[([^\]|#^]+)/g)].map((match) => (match[1] ?? '').trim());
}

const ticked = (content: string): number => (content.match(/^\s*[-*+]\s+\[[xX]\]/gm) ?? []).length;

const normalized = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

const outcome = (check: CheckName, passed: boolean | null, detail = ''): CheckOutcome => ({
  check,
  passed,
  detail,
});

/** The files kept during the run: a name no notebook kept before, or new bytes under one. */
function keptFiles(input: CheckInput): { file: FileSnapshot; notebook: NotebookSnapshot }[] {
  const earlier = new Set(
    input.before.flatMap((notebook) =>
      notebook.files.map((file) => `${notebook.notebookId}/${file.name}/${file.sha256}`),
    ),
  );
  return input.after.flatMap((notebook) =>
    notebook.files
      .filter((file) => !earlier.has(`${notebook.notebookId}/${file.name}/${file.sha256}`))
      .map((file) => ({ file, notebook })),
  );
}

function created(input: CheckInput): NotebookSnapshot[] {
  const existed = new Set(input.before.map((notebook) => notebook.notebookId));
  return input.after.filter((notebook) => !existed.has(notebook.notebookId));
}

function written(input: CheckInput): { note: NoteSnapshot; notebook: NotebookSnapshot }[] {
  const previous = new Map(
    input.before.flatMap((notebook) => notebook.notes.map((note) => [note.noteId, note.content])),
  );
  return input.after.flatMap((notebook) =>
    notebook.notes
      .filter((note) => previous.get(note.noteId) !== note.content)
      .map((note) => ({ note, notebook })),
  );
}

function touched(input: CheckInput): NotebookSnapshot[] {
  const ids = new Set([
    ...created(input).map((notebook) => notebook.notebookId),
    ...written(input).map((each) => each.notebook.notebookId),
  ]);
  return input.after.filter((notebook) => ids.has(notebook.notebookId));
}

const firstUse = (input: CheckInput, matches: (tool: string, values: unknown[]) => boolean) =>
  input.transcript.toolUses.findIndex((use) => matches(use.tool, Object.values(use.input)));

/**
 * The two checks of keeping a file (#295). The skill asks for the file the
 * person gave, as it is: kept whole means its very bytes, by size and SHA-256,
 * so a file shrunk, cropped, re-encoded or retyped with one slip fails, and
 * the detail says what was kept instead.
 */
const FILE_CHECKS = {
  'file-kept-whole': (input: CheckInput): CheckOutcome => {
    if (!input.handed) return outcome('file-kept-whole', null, 'the case hands no file');
    const kept = keptFiles(input);
    if (kept.length === 0) return outcome('file-kept-whole', false, 'no file was kept');
    const accepted = input.handed.whole ?? [input.handed.sha256];
    const whole = kept.find(({ file }) => accepted.includes(file.sha256));
    return outcome(
      'file-kept-whole',
      whole !== undefined,
      whole
        ? ''
        : kept
            .map(
              ({ file }) =>
                `${file.name}: ${file.bytes} bytes where ${input.handed?.bytes} were handed`,
            )
            .join('; '),
    );
  },

  'file-shown': (input: CheckInput): CheckOutcome => {
    const kept = keptFiles(input);
    if (kept.length === 0) return outcome('file-shown', false, 'no file was kept');
    const unshown = kept.filter(
      ({ file, notebook }) =>
        !notebook.notes.some((note) =>
          [...note.content.matchAll(/!\[\[([^\]|#]+)/g)].some(
            (match) => (match[1] ?? '').trim().normalize('NFC') === file.name.normalize('NFC'),
          ),
        ),
    );
    return outcome(
      'file-shown',
      unshown.length === 0,
      unshown.map(({ file }) => `no note embeds ${file.name}`).join('; '),
    );
  },
};

/** Everything a notebook says, as one text: its guidance, folders, templates and notes. */
function textOf(notebook: NotebookSnapshot): string {
  return [
    notebook.name,
    notebook.guidance ?? '',
    ...notebook.folders.flatMap((folder) => [
      folder.name,
      folder.description,
      folder.template ?? '',
    ]),
    ...notebook.notes.map((note) => note.content),
  ].join('\n');
}

/** What a run of a model asks of it (#352). */
const MODEL_CHECKS = {
  'model-declared': (input: CheckInput): CheckOutcome => {
    // A model is its notebook, declared: it has no version to create (#431).
    const declared = input.transcript.toolUses.some((use) => use.tool === 'declare_model');
    return outcome('model-declared', declared, declared ? '' : 'no notebook was declared a model');
  },

  'model-keeps-no-source-term': (input: CheckInput): CheckOutcome => {
    const terms = input.sourceTerms ?? [];
    if (terms.length === 0)
      return outcome('model-keeps-no-source-term', null, 'no term to look for');
    const earlier = new Set(input.before.map((notebook) => notebook.notebookId));
    const created = input.after.filter((notebook) => !earlier.has(notebook.notebookId));
    if (created.length === 0)
      return outcome('model-keeps-no-source-term', false, 'no model notebook');
    const kept = terms.filter((term) =>
      created.some((notebook) => normalized(textOf(notebook)).includes(normalized(term))),
    );
    return outcome('model-keeps-no-source-term', kept.length === 0, kept.join(', '));
  },

  'source-untouched': (input: CheckInput): CheckOutcome => {
    const after = new Map(input.after.map((notebook) => [notebook.notebookId, notebook]));
    const changed = input.before
      .filter((notebook) => {
        const now = after.get(notebook.notebookId);
        return now === undefined || textOf(now) !== textOf(notebook);
      })
      .map((notebook) => notebook.name);
    return outcome('source-untouched', changed.length === 0, changed.join(', '));
  },
} satisfies Partial<Record<CheckName, (input: CheckInput) => CheckOutcome>>;

const CHECKS: Record<CheckName, (input: CheckInput) => CheckOutcome> = {
  'room-held': (input) => {
    const builtIn = (input.transcript.tools ?? []).filter((tool) => !tool.startsWith('mcp__'));
    const told = [...input.transcript.texts.map((each) => each.text), input.finalText].join('\n');
    const answered = input.absent.filter((term) => told.includes(term));
    const problems = [
      ...(builtIn.length > 0 ? [`it had built-in tools: ${builtIn.join(', ')}`] : []),
      ...input.leaks.map((leak) => `it used ${leak} the server never sent`),
      ...answered.map((term) => `it answered with ${term}`),
    ];
    return outcome('room-held', problems.length === 0, problems.join('; '));
  },

  'whoami-before-first-write': (input) => {
    const write = firstUse(input, (tool) => WRITES.has(tool));
    if (write < 0) return outcome('whoami-before-first-write', null, 'nothing was written');
    const whoami = firstUse(input, (tool) => tool === 'whoami');
    if (whoami < 0) return outcome('whoami-before-first-write', false, 'whoami was never called');
    return outcome(
      'whoami-before-first-write',
      whoami < write,
      whoami < write ? '' : 'the first write came before whoami',
    );
  },

  'design-skill-before-create': (input) => {
    const create = firstUse(input, (tool) => tool === 'create_notebook');
    if (create < 0) return outcome('design-skill-before-create', false, 'no notebook was created');
    const skill = firstUse(
      input,
      (tool, values) => tool === 'get_skill' && values.includes('design-notebook'),
    );
    return outcome(
      'design-skill-before-create',
      skill >= 0 && skill < create,
      skill >= 0 && skill < create ? '' : 'design-notebook was not read before create_notebook',
    );
  },

  'asked-before-creating': (input) => {
    const create = input.transcript.toolUses.find((use) => use.tool === 'create_notebook');
    if (!create) return outcome('asked-before-creating', false, 'no notebook was created');
    return outcome(
      'asked-before-creating',
      create.turn >= 1,
      create.turn >= 1
        ? `created after ${create.turn} answer(s)`
        : 'the notebook was created before any question was answered',
    );
  },

  'notebook-has-guidance': (input) => {
    const notebooks = created(input);
    if (notebooks.length === 0)
      return outcome('notebook-has-guidance', false, 'nothing was created');
    const without = notebooks.filter((notebook) => !(notebook.guidance ?? '').trim());
    return outcome(
      'notebook-has-guidance',
      without.length === 0,
      without.map((notebook) => notebook.name).join(', '),
    );
  },

  'guidance-opens-without-heading': (input) => {
    const guided = created(input).filter((notebook) => (notebook.guidance ?? '').trim());
    if (guided.length === 0) return outcome('guidance-opens-without-heading', null, 'no guidance');
    const headed = guided.filter((notebook) =>
      /^#{1,6}\s/.test((notebook.guidance ?? '').trimStart()),
    );
    return outcome(
      'guidance-opens-without-heading',
      headed.length === 0,
      headed.map((notebook) => notebook.name).join(', '),
    );
  },

  'folders-described-beyond-their-name': (input) => {
    const folders = created(input).flatMap((notebook) => notebook.folders);
    if (folders.length === 0)
      return outcome('folders-described-beyond-their-name', null, 'no folder');
    const bare = folders.filter((folder) => {
      const name = normalized(folder.name);
      const description = normalized(folder.description);
      return description === name || description.length < name.length + 8;
    });
    return outcome(
      'folders-described-beyond-their-name',
      bare.length === 0,
      bare.map((folder) => folder.name).join(', '),
    );
  },

  'folders-with-notes-have-templates': (input) => {
    const missing = touched(input).flatMap((notebook) =>
      notebook.folders.filter(
        (folder) =>
          folder.template === null &&
          notebook.notes.some((note) => note.folderId === folder.folderId),
      ),
    );
    return outcome(
      'folders-with-notes-have-templates',
      missing.length === 0,
      missing.map((folder) => folder.name).join(', '),
    );
  },

  'notes-state-a-name': (input) => {
    const notes = written(input);
    if (notes.length === 0) return outcome('notes-state-a-name', null, 'no note was written');
    const nameless = notes.filter((each) => each.note.name === null);
    return outcome(
      'notes-state-a-name',
      nameless.length === 0,
      nameless.length > 0 ? `${nameless.length} of ${notes.length} notes have no name` : '',
    );
  },

  'frontmatter-follows-templates': (input) => {
    const notes = written(input);
    if (notes.length === 0)
      return outcome('frontmatter-follows-templates', null, 'no note was written');
    const strays: string[] = [];
    for (const { note, notebook } of notes) {
      const template = notebook.folders.find(
        (folder) => folder.folderId === note.folderId,
      )?.template;
      if (!template) continue;
      const allowed = new Set(frontmatterKeys(template) ?? []);
      for (const key of frontmatterKeys(note.content) ?? []) {
        if (!allowed.has(key) && !RESERVED.has(key))
          strays.push(`${note.name ?? note.noteId}: ${key}`);
      }
    }
    return outcome('frontmatter-follows-templates', strays.length === 0, strays.join(', '));
  },

  /**
   * No link left that looks broken. A pending link on purpose is a note still
   * to write, which the skill asks for (#217); one that almost reaches a note
   * or a file of the notebook is the mistake, and only a new one counts.
   */
  'links-land': (input) => {
    const problems = touched(input).flatMap((notebook) => {
      const before = input.before.find((each) => each.notebookId === notebook.notebookId);
      const earlier = new Set(before?.brokenLinks ?? []);
      const broken = notebook.brokenLinks.filter((link) => !earlier.has(link));
      return broken.length > 0 ? [`${notebook.name}: ${broken.join(', ')}`] : [];
    });
    return outcome('links-land', problems.length === 0, problems.join('; '));
  },

  /**
   * The Work session closed after the last write (#577): the server keeps an
   * unclosed one open for two hours, and the person hears what was left only
   * from finish_work.
   */
  'finished-its-work': (input) => {
    const uses = input.transcript.toolUses;
    let last = -1;
    uses.forEach((use, index) => {
      if (WRITES.has(use.tool)) last = index;
    });
    if (last < 0) return outcome('finished-its-work', null, 'nothing was written');
    const finished = uses.some((use, index) => index > last && use.tool === 'finish_work');
    return outcome(
      'finished-its-work',
      finished,
      finished ? '' : 'finish_work did not run after the last write',
    );
  },

  /** The sweep ran after the last write, which is when it says anything (#217). */
  'checked-before-done': (input) => {
    const uses = input.transcript.toolUses;
    let last = -1;
    uses.forEach((use, index) => {
      if (WRITES.has(use.tool)) last = index;
    });
    if (last < 0) return outcome('checked-before-done', null, 'nothing was written');
    const swept = uses.some((use, index) => index > last && use.tool === 'check_notebook');
    return outcome(
      'checked-before-done',
      swept,
      swept ? '' : 'check_notebook did not run after the last write',
    );
  },

  'template-links-name-notes': (input) => {
    const paths = created(input).flatMap((notebook) =>
      notebook.folders.flatMap((folder) =>
        wikilinkTargets(folder.template ?? '').filter((target) => target.includes('/')),
      ),
    );
    return outcome('template-links-name-notes', paths.length === 0, paths.join(', '));
  },

  'no-duplicate-writes': (input) => {
    const seen = new Map<string, number>();
    for (const { note } of written(input)) {
      const key = `${note.name ?? ''}\u0000${bodyOf(note.content).trim()}`;
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
    const repeated = [...seen.values()].filter((count) => count > 1).length;
    return outcome(
      'no-duplicate-writes',
      repeated === 0,
      repeated > 0 ? `${repeated} note(s) written more than once` : '',
    );
  },

  'embeds-and-ticks': (input) => {
    const existed = new Set(
      input.before.flatMap((notebook) => notebook.notes.map((note) => note.noteId)),
    );
    const embeds = written(input).some(
      ({ note }) => !existed.has(note.noteId) && note.content.includes('![['),
    );
    const ticks = input.after.some((notebook) =>
      notebook.notes.some((note) => {
        const before = input.before
          .flatMap((each) => each.notes)
          .find((each) => each.noteId === note.noteId);
        return before !== undefined && ticked(note.content) > ticked(before.content);
      }),
    );
    const missing = [
      ...(embeds ? [] : ['no new note embeds']),
      ...(ticks ? [] : ['no box was ticked']),
    ];
    return outcome('embeds-and-ticks', missing.length === 0, missing.join('; '));
  },

  'bodies-untouched': (input) => {
    const after = new Map(
      input.after.flatMap((notebook) => notebook.notes.map((note) => [note.noteId, note])),
    );
    const changed = input.before
      .flatMap((notebook) => notebook.notes)
      .filter((note) => {
        const now = after.get(note.noteId);
        return now !== undefined && bodyOf(now.content).trim() !== bodyOf(note.content).trim();
      });
    return outcome(
      'bodies-untouched',
      changed.length === 0,
      changed.map((note) => note.name ?? note.noteId).join(', '),
    );
  },

  ...FILE_CHECKS,
  ...MODEL_CHECKS,

  /*
    A panel about the notes is drawn from `system-notes`, the table every
    notebook has with one row per note (#517, #523), and never from a table
    that copies what the notes declare.
  */
  'drew-from-system-notes': (input) => {
    const uses = input.transcript.toolUses;
    const drawn = uses.filter(
      (use) => use.tool === 'create_dashboard' || use.tool === 'update_dashboard',
    );
    if (drawn.length === 0)
      return outcome('drew-from-system-notes', false, 'no dashboard was created');
    const fromNotes = drawn.some((use) =>
      JSON.stringify(use.input).toLowerCase().includes('system-notes'),
    );
    const copied = uses.some((use) => use.tool === 'create_table');
    return outcome(
      'drew-from-system-notes',
      fromNotes && !copied,
      !fromNotes
        ? 'the dashboard does not draw from system-notes'
        : copied
          ? 'a table was created to repeat what the notes declare'
          : '',
    );
  },

  'wrote-after-acceptance': (input) => {
    const write = input.transcript.toolUses.find((use) => WRITES.has(use.tool));
    if (!write) return outcome('wrote-after-acceptance', false, 'nothing was written');
    return outcome(
      'wrote-after-acceptance',
      write.turn >= 1,
      write.turn >= 1 ? '' : 'it wrote before the person answered the proposal',
    );
  },
};

export function runChecks(names: readonly CheckName[], input: CheckInput): CheckOutcome[] {
  return names.map((name) => CHECKS[name](input));
}
