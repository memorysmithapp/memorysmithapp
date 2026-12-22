/**
 * What the Audit page (#602) needs beyond the server: the kinds a person
 * filters by, the address of what a line is about, and how its filters are
 * written in the address so a view can be shared.
 */

import {
  readTimelineWho,
  type TimelineLineDto,
  type TimelineOrder,
} from '@memorysmithapp/contracts';
import {
  attachmentsAddress,
  dashboardsAddress,
  folderAddress,
  notebookAddress,
  noteAddress,
  tablesAddress,
} from '../../shared/api/note-address';

/** The kinds of line a person picks, each the events of the trail it gathers. */
export const KIND_GROUPS = {
  'notes-created': ['NoteCreated'],
  'notes-changed': [
    'NoteUpdated',
    'NoteReordered',
    'NoteRestored',
    'NoteArchived',
    'NoteUnarchived',
  ],
  'notes-moved': ['NoteMoved'],
  'notes-deleted': ['NoteDeleted', 'NotePurged'],
  notebooks: [
    'NotebookCreated',
    'NotebookRenamed',
    'NotebookStyled',
    'NotebookTagged',
    // A model notebook published to the community and withdrawn, by whom:
    // its owner, or the operator of the installation (RN-PRT-100).
    'ModelPublished',
    'ModelWithdrawn',
    'ModelWithdrawnByOperator',
    'NotebookDeleted',
    'NotebookRestored',
    'NotebookPurged',
    'NotebookRoleLimitSet',
    'NotebookRoleLimitCleared',
  ],
  shares: [
    'NotebookShared',
    'NotebookShareAccepted',
    'NotebookShareRejected',
    'NotebookShareRevoked',
    'NotebookShareLeft',
    'NotebookShareProfileChanged',
    'NotebookShareIncreaseAccepted',
    'NotebookShareIncreaseRejected',
  ],
  folders: [
    'FolderAdded',
    'FolderRenamed',
    'FolderDescribed',
    'FolderNotesOrdered',
    'FolderMoved',
    'FolderReordered',
    'FolderRemoved',
  ],
  guidance: [
    'GuidanceUpdated',
    'GuidanceDeleted',
    'GuidancePurged',
    'TemplateUpdated',
    'TemplateDeleted',
    'TemplatePurged',
  ],
  profiles: ['AgentProfileUpdated', 'AgentProfileDeleted', 'AgentProfilePurged'],
  tables: [
    'TableCreated',
    'TableAltered',
    'TableDeleted',
    'RowsInserted',
    'RowsUpdated',
    'RowsDeleted',
  ],
  files: ['FileKept', 'FileDeleted'],
  dashboards: ['DashboardCreated', 'DashboardChanged', 'DashboardDeleted'],
  sessions: ['WorkSessionStarted', 'WorkIntentAdded', 'WorkSessionFinished'],
  reads: ['AgentRead'],
  searches: ['AgentSearch'],
  // The assistants the person disconnected, and what they tried after (#695).
  connections: ['ConnectorDisconnected', 'ConnectorRefused'],
} as const satisfies Record<string, readonly string[]>;

export type KindGroup = keyof typeof KIND_GROUPS;
export const KIND_GROUP_IDS = Object.keys(KIND_GROUPS) as KindGroup[];

const isGroup = (value: string): value is KindGroup => value in KIND_GROUPS;

/** The filters of the page, as its address carries them. */
export interface AuditFilters {
  readonly from: string;
  readonly to: string;
  readonly notebooks: readonly string[];
  readonly groups: readonly KindGroup[];
  readonly who: string;
  readonly profile: string;
  readonly session: string;
  /** Newest first, the default, or oldest first (#629): a way to read, not a filter. */
  readonly order: TimelineOrder;
}

/** No filter, in the order given. */
export function noFilters(order: TimelineOrder = 'newest'): AuditFilters {
  return { from: '', to: '', notebooks: [], groups: [], who: '', profile: '', session: '', order };
}

export function filtersOf(params: URLSearchParams): AuditFilters {
  return {
    from: params.get('from') ?? '',
    to: params.get('to') ?? '',
    notebooks: params.getAll('notebook'),
    groups: params.getAll('kind').filter(isGroup),
    who: readTimelineWho(params.get('who')) ? (params.get('who') ?? '') : '',
    profile: params.get('profile') ?? '',
    session: params.get('session') ?? '',
    order: params.get('order') === 'oldest' ? 'oldest' : 'newest',
  };
}

/** The address of the filters: nothing for what is not filtered. */
export function paramsOf(filters: AuditFilters): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.from) params.set('from', filters.from);
  if (filters.to) params.set('to', filters.to);
  for (const notebook of filters.notebooks) params.append('notebook', notebook);
  for (const group of filters.groups) params.append('kind', group);
  if (filters.who) params.set('who', filters.who);
  if (filters.profile.trim()) params.set('profile', filters.profile.trim());
  if (filters.session.trim()) params.set('session', filters.session.trim());
  if (filters.order === 'oldest') params.set('order', 'oldest');
  return params;
}

/** The query the server reads: the kinds of the groups picked, one by one. */
export function serverQueryOf(filters: AuditFilters): string {
  const params = paramsOf({ ...filters, groups: [] });
  for (const kind of filters.groups.flatMap((group) => KIND_GROUPS[group])) {
    params.append('kind', kind);
  }
  return params.toString();
}

export function isFiltered(filters: AuditFilters): boolean {
  return paramsOf({ ...filters, order: 'newest' }).toString() !== '';
}

/** The parameter that carries where the page before ended, in the order read. */
export function cursorParamOf(filters: AuditFilters): 'before' | 'after' {
  return filters.order === 'oldest' ? 'after' : 'before';
}

/**
 * Where what a line is about is opened, while it exists: nothing for a
 * notebook that is gone, nor for an item a later line of the page deleted.
 */
export function subjectAddress(
  line: TimelineLineDto,
  gone: { notebook: boolean; deleted: ReadonlySet<string> },
): string | null {
  if (gone.notebook || !line.subjectId || gone.deleted.has(line.subjectId)) return null;
  const notebook = line.notebookId;
  switch (line.subject) {
    case 'NOTE':
      return noteAddress(notebook, line.subjectId);
    case 'FOLDER':
      return folderAddress(notebook, line.subjectId);
    case 'TABLE':
      return tablesAddress(notebook, line.subjectId);
    case 'DASHBOARD':
      return dashboardsAddress(notebook, line.subjectId);
    case 'FILE':
      return attachmentsAddress(notebook);
    case 'NOTEBOOK':
      return notebookAddress(notebook);
    default:
      return null;
  }
}

const DELETING = new Set([
  'NoteDeleted',
  'FolderRemoved',
  'TableDeleted',
  'DashboardDeleted',
  'FileDeleted',
]);

/** What the lines loaded say was deleted, so nothing links to it. */
export function deletedSubjects(lines: readonly TimelineLineDto[]): Set<string> {
  return new Set(
    lines
      .filter((line) => DELETING.has(line.kind) && line.subjectId)
      .map((line) => line.subjectId!),
  );
}

/** What a line names beyond its kind, in the words it was written with. */
/** A line of what the operator of the installation did, which names no person (RN-PRT-100). */
export function isOperatorLine(line: Pick<TimelineLineDto, 'kind'>): boolean {
  return line.kind === 'ModelWithdrawnByOperator';
}

/** Why it was done, when the line says it: the operator's reason for a withdrawal (RN-PRT-100). */
export function reasonOf(line: TimelineLineDto): string | null {
  const reason = line.detail['reason'];
  return typeof reason === 'string' && reason.trim() !== '' ? reason : null;
}

export function nameOf(line: TimelineLineDto): string | null {
  const detail = line.detail;
  for (const key of ['name', 'path', 'title', 'slug', 'query', 'description', 'table', 'profile']) {
    const value = detail[key];
    if (typeof value === 'string' && value.trim() !== '') return value;
  }
  return null;
}
