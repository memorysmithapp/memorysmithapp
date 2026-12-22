// DTO shapes mirror the future internal API.
// The seed adapter fills them today; the HTTP client will fill them tomorrow.

import type { NotebookStyle, SearchHitDto } from '@memorysmithapp/contracts';

export interface NotebookSummary {
  id: string;
  slug: string;
  name: string;
  description: string;
  noteCount: number;
  /** ISO instant of the last write in the notebook, formatted at the edge. */
  updatedAt: string;
  /** min(subscription role, notebook ceiling), owner above both (RN-ACC-011). */
  effectiveRole: string;
  /** Its own tags, which everybody who reaches it sees (#601). */
  tags: string[];
}

export interface NoteSummary {
  id: string;
  /** `null` when the content of the note states no name a link could name. */
  name: string | null;
  folderId: string;
  /**
   * What had changed of the context its live revision was written against
   * (RN-KNW-062): the Guidance, the folder's Template or the structure.
   */
  staleContext?: readonly ('guidance' | 'template' | 'structure')[];
  /** When the note last changed, and who changed it: a person, or an agent for one (#416, #417). */
  updatedAt: string;
  updatedBy: NoteAuthor;
  /** Set when the note is archived, with when it was (RN-KNW-120). */
  archivedAt?: string;
}

/** Who wrote a revision: the person, and the agent when one wrote it for them. */
export interface NoteAuthor {
  userId: string;
  /** The client the agent called itself, or null when the person wrote it. */
  agent: string | null;
  /** The agent profile the agent wrote as, when it worked as one (#586). */
  profile?: string | null;
}

export interface FolderNode {
  id: string;
  parentId: string | null;
  name: string;
  slug: string;
  description: string;
  position: number;
  /** How its notes are ordered: by hand, or by name (RN-KNW-056). */
  noteOrder: 'manual' | 'alphabetical';
  hasTemplate: boolean;
  noteCount: number;
  notes: NoteSummary[];
  children: FolderNode[];
}

export interface NotebookStructure {
  notebook: NotebookSummary;
  guidance: string | null;
  /** The revision of the guidance slot, null when nothing is written yet. */
  guidanceRevision: string | null;
  /** The revision of the notebook's structure, a part of a note's context (RN-KNW-061). */
  structureRevision: string;
  /**
   * What the person may do here (#346): write its notes and files, maintain
   * its folders, Guidance and Templates, administer it. A share decides them
   * by its profile, a member by role.
   */
  permissions: { writeContent: boolean; maintain: boolean; administer: boolean };
  /** How its notes are drawn and printed, for everybody who reads it (#493). */
  style: NotebookStyle;
  /** min(papel de assinatura, teto do caderno), owner acima dos dois. */
  effectiveRole: string;
  folders: FolderNode[];
}

export interface NoteDetail {
  id: string;
  notebookId: string;
  /** The folder the note lives in, which the breadcrumb reads and no address carries. */
  folderId: string;
  /** `null` when the frontmatter of the note states no name a link could use. */
  name: string | null;
  folderNames: string[];
  frontmatter: Record<string, string>;
  /** Which of those the notebook wrote as a list; they are drawn as chips. */
  listProperties: string[];
  body: string;
  raw: string;
  /** Set when the note is archived, with when it was (RN-KNW-120). */
  archivedAt?: string;
  /** The revision a write has to echo back (RN-AGT-005). */
  revision: string; /** When it last changed, which the history of the note reaches a moment later. */
  updatedAt: string;
}

/**
 * One hit of a notebook search, exactly as the API publishes it. The note is
 * resolved by its identifier against the structure the caller has already
 * loaded; the excerpt is the passage around the match, cut from the text as the
 * author wrote it, and the section is the heading it fell under when it fell
 * under one.
 */
export type SearchHit = SearchHitDto;

export interface TemplateDetail {
  folderId: string;
  body: string;
  /** The revision a write has to echo back (RN-KNW-034). */
  revision: string;
}
