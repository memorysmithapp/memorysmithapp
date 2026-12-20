/**
 * What a target becomes, once there is a notebook to resolve it against.
 *
 * Resolution used to be a lookup: one slug, one note, one edge. Specification
 * 0.6.0 makes it a question with three answers and, for the first one, a
 * count — because two notes may carry one name (RN-KNW-037) and a link into
 * both is two edges, never the first one, since there is no order to appeal
 * to (RN-DSC-042).
 *
 * **Step 7 before step 8 is the whole of what keeps the frontmatter out of the
 * graph.** A name always wins; an alias resolves ONLY what no name matched
 * (RN-DSC-052). The objection that used to keep aliases out of resolution
 * entirely was that one could move an edge invisibly — editing a third note,
 * neither end of the link, to take a link away from the note it had landed on.
 * An alias that may only take what nothing holds cannot do that. What it can
 * do is create an edge where a pending link was, and lose it again the day
 * somebody writes the note that owns the name (RN-DSC-053).
 *
 * **And that is the price: resolution is no longer monotonic.** Writing a note
 * used to only ever create edges. Now it can destroy one, in a note nobody
 * touched, so whoever holds the projection has to re-resolve what it holds by
 * alias whenever a name appears, changes or goes.
 */

import { tableNameKey } from '@memorysmithapp/kernel';
import type { NoteRef } from './ports.js';

/** What a notebook answers to: its names, its aliases, its attachments and its dashboards. */
export interface NotebookNames {
  /** Note identifiers by the name they carry. Several notes may share one. */
  readonly byName: ReadonlyMap<string, readonly string[]>;
  /** Note identifiers by each alias they declare (RN-DSC-052). */
  readonly byAlias: ReadonlyMap<string, readonly string[]>;
  /** The names of the files that are not notes, extension included (§5.8). */
  readonly attachments: ReadonlySet<string>;
  /**
   * The names of the notebook's dashboards, compared after NFC with case
   * folded (§5.10), or `null` when whoever resolves does not know them: then a
   * `[[dashboard:Name]]` no note answers is pending, as it was before 0.16 of
   * the specification. The link graph keeps no dashboard, since a dashboard
   * is never an edge; whoever answers what a link reaches tells the dashboard
   * a pending target names apart, with `dashboardNamed`.
   */
  readonly dashboards: ReadonlySet<string> | null;
}

export type ResolutionKind = 'note' | 'attachment' | 'dashboard' | 'pending';

/** The prefix of a link to a dashboard, lower case and English in every notebook (§5.10). */
const DASHBOARD_PREFIX = 'dashboard:';

/** A dashboard's name as it is compared: after NFC, with case folded (§5.10). */
export function dashboardKey(name: string): string {
  return name.normalize('NFC').toLowerCase();
}

/**
 * The dashboard a wikilink target names (§5.10): what follows the prefix,
 * trimmed and in NFC, or `null` when the target writes no prefix, writes it in
 * another case, or writes nothing after it. It says what the target WOULD name
 * once no note answers it; whether one does is `resolveTarget`'s question.
 */
export function dashboardNamed(target: string): string | null {
  if (!target.startsWith(DASHBOARD_PREFIX)) return null;
  const name = target.slice(DASHBOARD_PREFIX.length).trim().normalize('NFC');
  return name.length === 0 ? null : name;
}

export interface Resolution {
  readonly target: string;
  readonly kind: ResolutionKind;
  /** Whether the notes were found by name or by alias; `null` when neither. */
  readonly by: 'name' | 'alias' | null;
  /** Every note the target resolves to. Two notes with one name are two. */
  readonly noteIds: readonly string[];
}

/** A name is compared after NFC and folded in no other way (§5.3). */
const asName = (raw: string): string => raw.normalize('NFC');

/**
 * Builds the index a notebook is resolved against. The names are the `name:`
 * of each note, read by the kernel, and the aliases come from the same
 * frontmatter — which is the reason resolution stopped being the business of
 * one extractor: a note points with its body and answers with both.
 */
export function notebookNames(
  notes: ReadonlyArray<{
    readonly noteId: string;
    readonly name: string | null;
    readonly aliases?: readonly string[];
  }>,
  attachments: readonly string[] = [],
  /** The names of the notebook's dashboards, when they are known (§5.10). */
  dashboards: readonly string[] | null = null,
): NotebookNames {
  const byName = new Map<string, string[]>();
  const byAlias = new Map<string, string[]>();

  for (const note of notes) {
    if (note.name) {
      const key = asName(note.name);
      byName.set(key, [...(byName.get(key) ?? []), note.noteId]);
    }
    for (const alias of note.aliases ?? []) {
      const key = asName(alias);
      if (key.length === 0) continue;
      const held = byAlias.get(key) ?? [];
      // One note, one edge, however many times it declares the spelling: a
      // note repeating an alias used to answer its own id twice, and the two
      // became the same edge written twice (#163).
      if (!held.includes(note.noteId)) byAlias.set(key, [...held, note.noteId]);
    }
  }

  return {
    byName,
    byAlias,
    attachments: new Set(attachments.map(asName)),
    dashboards: dashboards === null ? null : new Set(dashboards.map(dashboardKey)),
  };
}

/**
 * The spellings a note answered to and answers to no more: its old name when
 * it was renamed, and every alias it stopped declaring (RN-DSC-053, #316).
 *
 * A link that reached the note by one of them reached it by a spelling the
 * notebook may no longer hold, and nothing in the note that wrote the link
 * changed, so that note has to be resolved again for the edge to go back to
 * pending, or to land on whoever carries the spelling now.
 */
export function spellingsLost(
  before: { readonly name: string | null; readonly aliases?: readonly string[] } | null,
  after: { readonly name: string | null; readonly aliases?: readonly string[] },
): string[] {
  if (!before) return [];
  const spellings = (note: typeof after): string[] =>
    [note.name ?? '', ...(note.aliases ?? [])].map(asName).filter((each) => each.length > 0);
  const kept = new Set(spellings(after));
  return [...new Set(spellings(before))].filter((each) => !kept.has(each));
}

/**
 * One target, resolved by the order the specification fixes: every note whose
 * NAME matches, then — only if none did — every note whose ALIAS matches,
 * then an attachment, then a dashboard, then nothing.
 *
 * An attachment reference renders and is never an edge (RN-DSC-044): the graph
 * is between notes, and a name matching nothing is reported as pending rather
 * than treated as an error.
 *
 * **An embed never reaches the note it is written in (RN-DSC-067, §5.2).**
 * Given the note an embed is written in, that note is taken out of what
 * matched, by name or else by alias, and the notes left are what the embed
 * reaches. When it was the only match no later step is tried: a name it alone
 * carries does not fall through to the aliases, and the embed reaches the file
 * of that name, else nothing. So `![[foto.jpg]]` in a note named `foto.jpg`
 * shows the file, as the page draws it, instead of resolving to the note and
 * being dropped as a link to itself (#472). A link is resolved with the note
 * included, so `[[x#Section]]` in `x` still reaches its own note; and whoever
 * asks with no source — the route behind a link's choice — is answered every
 * note, because the renderer takes the note out itself.
 */
export function resolveTarget(
  target: string,
  names: NotebookNames,
  /**
   * Whether the reference was written as an embed (#174). A file is named by
   * `![[…]]` and by nothing else (§5.8), so a plain link of that name is
   * resolved against the notes alone and is pending when none answers —
   * §5.2 lists the whole of resolution and an attachment is in none of its
   * steps. An edge is unaffected either way: an attachment is never one.
   */
  embed = true,
  /** The note the reference is written in, which an embed never reaches. */
  sourceNoteId?: string,
): Resolution {
  const key = asName(target);
  const leaving = embed ? sourceNoteId : undefined;

  const byName = names.byName.get(key) ?? [];
  const byAlias = byName.length > 0 ? [] : (names.byAlias.get(key) ?? []);
  const by = byName.length > 0 ? 'name' : byAlias.length > 0 ? 'alias' : null;
  const matched = by === 'name' ? byName : byAlias;
  const reached = leaving === undefined ? matched : matched.filter((id) => id !== leaving);

  if (by !== null && reached.length > 0) {
    return { target: key, kind: 'note', by, noteIds: reached };
  }

  if (embed && names.attachments.has(key)) {
    return { target: key, kind: 'attachment', by: null, noteIds: [] };
  }

  // A target no note answers that names a dashboard the notebook keeps is the
  // dashboard's, and never an edge (§5.10, step 9 of §5.2); a link and an embed
  // alike, since an embed of a dashboard is drawn as its link.
  const dashboard = dashboardNamed(key);
  if (dashboard !== null && names.dashboards?.has(dashboardKey(dashboard))) {
    return { target: key, kind: 'dashboard', by: null, noteIds: [] };
  }

  return { target: key, kind: 'pending', by: null, noteIds: [] };
}

/**
 * One reference, resolved by the form it was written in (#305, RN-DSC-065).
 *
 * A link and an embed are `resolveTarget`, the embed alone reaching a file and
 * never the note it is written in (RN-DSC-067). An image by path names a file
 * and nothing else: a note called `curva.png` is not what `![Curva](curva.png)`
 * draws, so it never becomes an edge, and with no file of that name it is
 * pending the way `![[curva.png]]` is.
 */
export function resolveReference(
  target: string,
  names: NotebookNames,
  form: 'link' | 'embed' | 'image' = 'embed',
  /** The note the reference is written in, which an embed never reaches. */
  sourceNoteId?: string,
): Resolution {
  if (form !== 'image') return resolveTarget(target, names, form === 'embed', sourceNoteId);
  const key = asName(target);
  return {
    target: key,
    kind: names.attachments.has(key) ? 'attachment' : 'pending',
    by: null,
    noteIds: [],
  };
}

/** Every target of one note, resolved against the same notebook. */
export function resolveTargets(
  targets: readonly string[],
  names: NotebookNames,
): readonly Resolution[] {
  return targets.map((target) => resolveTarget(target, names));
}

/** The references of each note, gathered by table, a table keeping its first spelling. */
export function usesOf(
  references: ReadonlyArray<{ note: NoteRef; tables: readonly string[] }>,
): Array<{ table: string; notes: NoteRef[] }> {
  const uses = new Map<string, { table: string; notes: NoteRef[] }>();
  for (const { note, tables } of references) {
    for (const table of tables) {
      const use = uses.get(tableNameKey(table)) ?? { table, notes: [] };
      use.notes.push(note);
      uses.set(tableNameKey(table), use);
    }
  }
  return [...uses.values()];
}

/** Whether a name a block wrote reaches a table the notebook keeps (§5.9). */
export function resolveTableReference(
  name: string,
  tables: readonly string[],
): { target: string; kind: 'table' | 'pending' } {
  const key = tableNameKey(name);
  return {
    target: name,
    kind: tables.some((table) => tableNameKey(table) === key) ? 'table' : 'pending',
  };
}
