/**
 * The addresses this interface gives what it shows: identifiers, and nothing
 * else (RN-DSC-045).
 *
 * ```
 * /notebooks/:notebookId
 * /notebooks/:notebookId/folders
 * /notebooks/:notebookId/folders/:folderId
 * /notebooks/:notebookId/folders/:folderId/read
 * /notebooks/:notebookId/read
 * /notebooks/:notebookId/notes/:noteId
 * /notebooks/:notebookId/links/:target
 * ```
 *
 * **No name, slug, label or folder trail is part of an address.** A segment
 * that is read goes stale the day what it reads is renamed or moved, and a
 * segment nothing reads is a segment somebody eventually starts reading. An
 * identifier never changes, so pasting an address back lands on what it was
 * copied from whatever happened to its name in between (RN-DSC-057). What a
 * person reads is the title of the tab (RN-DSC-058).
 *
 * **A note is not nested under its folder.** A folder in the address of a note
 * would either be read, and moving the note would break it, or be decoration,
 * which is exactly what this design removes.
 *
 * An identifier is written in lower case, because an address somebody looks at
 * should not shout, and read in either case, because Crockford base32 is
 * case-insensitive. What reaches the API is the canonical upper-case form.
 *
 * A link target is the one place a name legitimately lives in an address: a
 * wikilink is a name, a name may be carried by several notes, and the choice
 * between them has an address of its own (RN-DSC-046).
 */

const ULID = /^[0-9a-hjkmnp-tv-z]{26}$/i;

/**
 * The canonical identifier a segment carries, or `null` when it carries none.
 * A segment that is not an identifier addresses nothing, and the page answers
 * not-found without asking the API.
 */
export function identifierOf(segment: string | undefined): string | null {
  return segment !== undefined && ULID.test(segment) ? segment.toUpperCase() : null;
}

const written = (identifier: string): string => identifier.toLowerCase();

export function notebookAddress(notebookId: string): string {
  return `/notebooks/${written(notebookId)}`;
}

/**
 * The Notebook Context: its Guidance, its Templates and its folders (#227). It
 * was the root of the notebook until the root became its overview (#417).
 */
export function contextAddress(notebookId: string): string {
  return `${notebookAddress(notebookId)}/context`;
}

/**
 * A folder is addressed under `folders/` (RN-DSC-045). `folders` alone is the
 * page of the folders, a part of the Notebook Context (#227): it answered
 * not-found while the Context itself listed them (#196).
 */
export function folderAddress(notebookId: string, folderId: string): string {
  return `${notebookAddress(notebookId)}/folders/${written(folderId)}`;
}

/** Reading mode: the whole notebook as one text (#745). */
export function readingAddress(notebookId: string): string {
  return `${notebookAddress(notebookId)}/read`;
}

/** Reading mode of one folder and what is under it (#745). */
export function folderReadingAddress(notebookId: string, folderId: string): string {
  return `${folderAddress(notebookId, folderId)}/read`;
}

/** The address of a note, which every surface that links to one builds. */
export function noteAddress(notebookId: string, noteId: string): string {
  return `${notebookAddress(notebookId)}/notes/${written(noteId)}`;
}

/**
 * The note alone, drawn for paper (#258). It is an address of the application
 * and not a file: the browser prints the page and saves it as a PDF, so no
 * host but the one the person is on ever appears.
 */
/** The tab that becomes a note's PDF (#522). */
export function pdfAddress(notebookId: string, noteId: string): string {
  return `${noteAddress(notebookId, noteId)}/pdf`;
}

/** The tab that becomes the PDF of a folder and what is under it (#746). */
export function folderPdfAddress(notebookId: string, folderId: string): string {
  return `${folderAddress(notebookId, folderId)}/pdf`;
}

/** The tab that becomes the PDF of the whole notebook (#746). */
export function notebookPdfAddress(notebookId: string): string {
  return `${notebookAddress(notebookId)}/pdf`;
}

export function printAddress(notebookId: string, noteId: string): string {
  return `${noteAddress(notebookId, noteId)}/print`;
}

export function foldersAddress(notebookId: string): string {
  return `${notebookAddress(notebookId)}/folders`;
}

export function guidanceAddress(notebookId: string): string {
  return `${notebookAddress(notebookId)}/guidance`;
}

export function templatesAddress(notebookId: string): string {
  return `${notebookAddress(notebookId)}/templates`;
}

/** The roles the notebook declares for its assistant (#586). */
export function agentProfilesAddress(notebookId: string): string {
  return `${notebookAddress(notebookId)}/agent-profiles`;
}

/** The style of a notebook: how its notes are drawn and printed (#493). */
export function styleAddress(notebookId: string): string {
  return `${notebookAddress(notebookId)}/style`;
}

/** The files the notebook keeps, with the notes that show each (#307). */
export function attachmentsAddress(notebookId: string): string {
  return `${notebookAddress(notebookId)}/attachments`;
}

/** The Tables of a notebook, one of them open when it is named (#366). */
export function tablesAddress(notebookId: string, table?: string): string {
  const base = `${notebookAddress(notebookId)}/tables`;
  return table ? `${base}?table=${encodeURIComponent(table)}` : base;
}

export function graphAddress(notebookId: string): string {
  return `${notebookAddress(notebookId)}/graph`;
}

/** What a notebook declared as a model says of itself, holds and went through (#353, #431). */
export function modelAddress(notebookId: string): string {
  return `${notebookAddress(notebookId)}/model`;
}

/**
 * A model shared with the person as a model reader (#355), which opens the
 * model and never the notebook, so it lives outside the notebook's pages.
 */
export function sharedModelAddress(notebookId: string): string {
  return `/models/${written(notebookId)}`;
}

/**
 * The address of a link target, which is where a name legitimately gets
 * encoded: a route reached by clicking and never by typing (RN-DSC-046).
 */
export function linkTargetAddress(notebookId: string, target: string): string {
  return `${notebookAddress(notebookId)}/links/${encodeURIComponent(target.normalize('NFC'))}`;
}

/** The community catalog (#360), which anybody reads, signed in or not. */
export function communityAddress(): string {
  return '/community';
}

export function communityModelAddress(publicId: string): string {
  return `/community/${publicId.toLowerCase()}`;
}

/** The Dashboards of a notebook, one of them open when it is named (#368). */
export function dashboardsAddress(notebookId: string, dashboard?: string): string {
  const base = `${notebookAddress(notebookId)}/dashboards`;
  return dashboard ? `${base}?dashboard=${encodeURIComponent(dashboard)}` : base;
}
