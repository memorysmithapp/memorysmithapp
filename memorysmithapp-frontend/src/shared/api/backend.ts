// The HTTP-backed source. It answers exactly the same shapes the seed source
// answers, which is what lets the components stay unchanged: swapping the
// backend in is choosing a different implementation of this contract, not
// rewriting the screens.
//
// The interface addresses by identifier, as the API does (RN-DSC-045), so a
// call names the notebook it reads with the identifier the address carried and
// never goes through the listing to find it.

import type { NotebookStyle, NotebookStylePatch } from '@memorysmithapp/contracts';
import type {
  AgentProfileDto,
  AgentProfileSummaryDto,
  NotebookTableUsesDto,
  PreviewDto,
  DashboardCrossFilter as DashboardCross,
  DashboardDataDto,
  DashboardListDto,
  NotebookDashboardDto,
  NotebookTableDto,
  TableListDto,
  TablePageDto,
  TableImportDto,
  ImportTableRequest,
  AccountLocaleDto,
  ChangedPassword,
  AvatarSourceDto,
  IncomingShareDto,
  NotificationDto,
  NotificationListDto,
  MemberInvitationDto,
  NotebookInvitationDto,
  OutgoingShareDto,
  ShareProfileDto,
  NoteContextDto,
  TransferSelection,
  BeginUploadRequest,
  FinishedUploadDto,
  FinishingUploadDto,
  UploadStatusDto,
  TransferDto,
  TransferListDto,
  DownloadLinkDto,
  PrintDto,
  PrintRequest,
  FolderDto,
  ContentDto,
  NoteDto,
  NoteSummaryDto,
  ResolvedTargetDto,
  SessionDto,
  FacetStatsDto,
  NotebookHealthDto,
  NoteFacetsDto,
  NotebookDetailDto,
  NotebookGraphDto,
  NotebookNamesDto,
  NotebookAttachmentsDto,
  NotebookFileDto,
  FileLinkDto,
  FileListDto,
  NoteRefDto,
  NotebookSummaryDto,
  PersonalTagsDto,
  CommunityPersonalTagsDto,
  TimelinePageDto,
  ConnectionListDto,
  ConnectionDto,
  SubscriptionUsageDto,
  DeclareModelRequest,
  ModelListDto,
  ModelContentsDto,
  ModelHistoryDto,
  NotebookHistoryDto,
  CreateFromModelRequest,
  PublicModelDto,
  PublicModelContentsDto,
  PublicModelHistoryDto,
  NotebookModelDto,
  WorkSessionDto,
  EnterpriseMemberFaceDto,
  EnterpriseMemberFaceListDto,
  EnterpriseMemberListDto,
} from '@memorysmithapp/contracts';
import type {
  FolderNode,
  NoteDetail,
  SearchHit,
  TemplateDetail,
  NotebookStructure,
  NotebookSummary,
} from '../types/api';
import { splitFrontmatter } from './markdown';
import { INVITATION_REFUSALS_ROUTE } from '@memorysmithapp/contracts';
import { publicPost, publicRequest, request } from './http';
import { ApiError } from './error-mapper';
import { adoptSession } from '../auth/oauth';

export async function getSession(): Promise<SessionDto> {
  return request<SessionDto>('/access/session');
}

/**
 * A page of the members of the enterprise subscription, to a member of it
 * (#707, RN-ACC-050, #738): who they are, and nothing of their notebooks,
 * searched on the server by `q` and continued by `cursor`.
 */
export async function listEnterpriseMembers(ask: {
  q?: string;
  cursor?: string;
  limit?: number;
}): Promise<EnterpriseMemberListDto> {
  const query = new URLSearchParams();
  if (ask.q !== undefined) query.set('q', ask.q);
  if (ask.cursor) query.set('cursor', ask.cursor);
  if (ask.limit !== undefined) query.set('limit', String(ask.limit));
  const asked = query.toString();
  return request<EnterpriseMemberListDto>(`/access/enterprise/members${asked ? `?${asked}` : ''}`);
}

/** The pictures of at most 20 members, asked apart from the list (#738). */
export async function listEnterpriseMemberFaces(
  userIds: readonly string[],
): Promise<EnterpriseMemberFaceDto[]> {
  const ids = encodeURIComponent(userIds.join(','));
  return (
    await request<EnterpriseMemberFaceListDto>(`/access/enterprise/members/pictures?ids=${ids}`)
  ).faces;
}

/**
 * Records the language the person chose on their account, which every message
 * the product sends them is written in (RN-ACC-018).
 */
export async function recordAccountLocale(locale: AccountLocaleDto): Promise<void> {
  await request<void>('/access/session/locale', { method: 'PUT', body: { locale } });
}

/**
 * Asks for a subscription of this person's own (#705). It grants nothing by
 * itself: the platform administrator is told, and approves it, or not.
 */
export async function requestSubscription(): Promise<{ subscriptionId: string }> {
  return request<{ subscriptionId: string }>('/access/subscriptions', { method: 'POST' });
}

/**
 * Records that this person has been shown what the product is (#167), which is
 * what makes the welcome surface stop opening on its own.
 */
export async function recordWelcomeSeen(): Promise<void> {
  await request<void>('/access/session/welcomed', { method: 'POST' });
}

/**
 * The name and the source of the picture (#168, RN-ACC-021). What the person
 * typed wins over what any provider says about them, from here on.
 */
export async function editProfile(name: string, avatar: AvatarSourceDto): Promise<void> {
  await request<void>('/access/profile', { method: 'PUT', body: { name, avatar } });
}

/**
 * The picture itself, already drawn down to a square by the browser: the bytes
 * that cross are the bytes that get stored, so nothing large ever travels.
 */
export async function setProfilePicture(mime: string, bytes: string): Promise<void> {
  await request<void>('/access/profile/picture', { method: 'PUT', body: { mime, bytes } });
}

/**
 * A change and not a recovery, so it states the current password (RN-ACC-023).
 * It ends every other session of the account, which the screen says first, and
 * this one goes on with the tokens the change hands back (#331).
 */
export async function changePassword(current: string, next: string): Promise<void> {
  const changed = await request<ChangedPassword>('/access/password', {
    method: 'POST',
    body: { current, next },
  });
  if (changed?.session) adoptSession(changed.session);
}

function toSummary(notebook: NotebookSummaryDto): NotebookSummary {
  return {
    id: notebook.notebookId,
    slug: notebook.slug,
    name: notebook.name,
    description: notebook.description,
    noteCount: notebook.noteCount,
    updatedAt: notebook.updatedAt,
    effectiveRole: notebook.effectiveRole,
    // A server from before tags answers none (#601).
    tags: notebook.tags ?? [],
  };
}

/**
 * What fills the space of the subscription (#197, RN-SUB-024): the split by
 * kind, the counts, and a line per notebook the requester reads.
 */
export async function readUsage(): Promise<SubscriptionUsageDto> {
  return request<SubscriptionUsageDto>('/access/usage');
}

/**
 * Deleting a notebook, which is definitive: one write on the notebook, and a
 * purge in the background destroys what it held (RN-KNW-033). The owner alone
 * may; anybody else is refused by the API whatever the screen shows.
 */
export async function deleteNotebook(notebookId: string): Promise<void> {
  await request<void>(`/knowledge/notebooks/${notebookId}`, { method: 'DELETE' });
}

/**
 * A new name for a notebook, its owner's alone (RN-KNW-099): the identifier,
 * the folders, the notes and every link stay, and a name another notebook of
 * the subscription holds is refused (RN-KNW-032).
 */
export async function renameNotebook(notebookId: string, name: string): Promise<void> {
  await request<void>(`/knowledge/notebooks/${notebookId}`, { method: 'PATCH', body: { name } });
}

// ---- Tags (#601) -----------------------------------------------------------

/** The notebook's own tags, set whole by whoever administers it; answers them as kept. */
export async function setNotebookTags(notebookId: string, tags: string[]): Promise<string[]> {
  return (
    await request<{ tags: string[] }>(`/knowledge/notebooks/${notebookId}/tags`, {
      method: 'PUT',
      body: { tags },
    })
  ).tags;
}

/** The person's own tags, on every notebook they tagged. */
export async function listPersonalTags(): Promise<PersonalTagsDto[]> {
  return request<PersonalTagsDto[]>('/knowledge/personal-tags');
}

/** One page of the Audit timeline (#602), the query as the address writes it. */
export async function getAuditTimeline(query: string): Promise<TimelinePageDto> {
  return request<TimelinePageDto>(`/audit/timeline${query ? `?${query}` : ''}`);
}

/** The assistants connected to the person's account, newest first (#695). */
export async function listConnections(): Promise<ConnectionDto[]> {
  return (await request<ConnectionListDto>('/access/connections')).connections;
}

/** Disconnects one of the person's assistants: it reaches nothing from then on (#695). */
export async function disconnectConnection(connectionId: string): Promise<void> {
  await request<void>(`/access/connections/${encodeURIComponent(connectionId)}`, {
    method: 'DELETE',
  });
}

/** The person's own tags on one notebook, set whole; none forgets the notebook. */
export async function setPersonalTags(notebookId: string, tags: string[]): Promise<string[]> {
  return (
    await request<{ tags: string[] }>(`/knowledge/personal-tags/${notebookId}`, {
      method: 'PUT',
      body: { tags },
    })
  ).tags;
}

/** The person's own tags on the community models they tagged (#653). */
export async function listCommunityTags(): Promise<CommunityPersonalTagsDto[]> {
  return request<CommunityPersonalTagsDto[]>('/knowledge/community-tags');
}

/** The person's own tags on one community model, set whole; none forgets it (#653). */
export async function setCommunityTags(publicId: string, tags: string[]): Promise<string[]> {
  return (
    await request<{ tags: string[] }>(`/knowledge/community-tags/${publicId}`, {
      method: 'PUT',
      body: { tags },
    })
  ).tags;
}

// ---- Notebook models (#353, #354, #359) ------------------------------------

export async function listModels(): Promise<ModelListDto['models']> {
  return (await request<ModelListDto>('/portability/models')).models;
}

/** The model of a notebook, or null when the notebook is no model. */
export async function getModel(notebookId: string): Promise<NotebookModelDto | null> {
  try {
    return await request<NotebookModelDto>(`/portability/models/${notebookId}`);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

export async function declareModel(
  notebookId: string,
  declaration: DeclareModelRequest,
): Promise<void> {
  await request<unknown>(`/portability/models/${notebookId}`, {
    method: 'PUT',
    body: declaration,
  });
}

/**
 * What a model notebook holds, read as it stands now (#431): a model has no
 * frozen version, so this is what a notebook created from it starts as.
 */
export async function getModelContents(notebookId: string): Promise<ModelContentsDto> {
  return request<ModelContentsDto>(`/portability/models/${notebookId}/contents`);
}

/** The history of a model: the changes of its notebook, the newest first (#431). */
/** The history of a notebook as its overview shows it, from its creation (#446). */
export async function getNotebookHistory(notebookId: string): Promise<NotebookHistoryDto> {
  return request<NotebookHistoryDto>(`/audit/notebooks/${notebookId}/history`);
}

/** The Work sessions that touched a notebook, the newest first (#577, RN-KNW-103). */
export async function getNotebookWorkSessions(
  notebookId: string,
): Promise<{ sessions: WorkSessionDto[] }> {
  return request<{ sessions: WorkSessionDto[] }>(
    `/knowledge/notebooks/${notebookId}/work-sessions`,
  );
}

export async function getModelHistory(notebookId: string): Promise<ModelHistoryDto> {
  return request<ModelHistoryDto>(`/portability/models/${notebookId}/history`);
}

/** An independent notebook created from a model as it stands; the answer is the import to follow. */
export async function createFromModel(
  notebookId: string,
  input: CreateFromModelRequest,
): Promise<TransferDto> {
  return request<TransferDto>(`/portability/models/${notebookId}/notebooks`, {
    method: 'POST',
    body: input,
  });
}

// ---- The community catalog (#360) -----------------------------------------

/** Publishes a model of this subscription, or says its entry again. */
export async function publishModel(
  notebookId: string,
  input: { language: string; acceptLicence: boolean },
): Promise<PublicModelDto> {
  return request<PublicModelDto>(`/portability/models/${notebookId}/publication`, {
    method: 'PUT',
    body: input,
  });
}

export async function withdrawModel(notebookId: string): Promise<void> {
  await request<void>(`/portability/models/${notebookId}/publication`, { method: 'DELETE' });
}

/** What anybody finds, with no session: read through the edge. */
export async function searchCatalog(query: {
  text: string;
  language: string | null;
}): Promise<PublicModelDto[]> {
  const params = new URLSearchParams();
  if (query.text.trim()) params.set('q', query.text.trim());
  if (query.language) params.set('language', query.language);
  const suffix = params.size > 0 ? `?${params.toString()}` : '';
  return (await publicRequest<{ models: PublicModelDto[] }>(`/public/catalog${suffix}`)).models;
}

/**
 * One page of what a search of the catalog finds, the newest published first
 * (#432), and where the next one starts, null on the last.
 */
export async function searchCatalogPage(query: {
  text: string;
  limit: number;
  cursor: string | null;
}): Promise<{ models: PublicModelDto[]; next: string | null; total: number }> {
  const params = new URLSearchParams({ limit: String(query.limit) });
  if (query.text.trim()) params.set('q', query.text.trim());
  if (query.cursor) params.set('cursor', query.cursor);
  return publicRequest<{ models: PublicModelDto[]; next: string | null; total: number }>(
    `/public/catalog?${params.toString()}`,
  );
}

export async function getCatalogModel(publicId: string): Promise<PublicModelDto> {
  return publicRequest<PublicModelDto>(`/public/catalog/${publicId}`);
}

/** A published model, read whole as it stands now (#431). */
export async function getCatalogContents(publicId: string): Promise<PublicModelContentsDto> {
  return publicRequest<PublicModelContentsDto>(`/public/catalog/${publicId}/contents`);
}

/** The history of a published model: when and what, never who (#431). */
export async function getCatalogHistory(publicId: string): Promise<PublicModelHistoryDto> {
  return publicRequest<PublicModelHistoryDto>(`/public/catalog/${publicId}/history`);
}

/** A notebook of this subscription from a published model, for whoever signed in. */
export async function createFromCatalog(
  publicId: string,
  input: CreateFromModelRequest,
): Promise<TransferDto> {
  return request<TransferDto>(`/portability/catalog/${publicId}/notebooks`, {
    method: 'POST',
    body: input,
  });
}

export async function listNotebooks(): Promise<NotebookSummary[]> {
  const notebooks = await request<NotebookSummaryDto[]>('/knowledge/notebooks');
  return notebooks.map(toSummary);
}

/**
 * The API returns the tree flat and in the defined order, with a fractional
 * position key. The UI wants it nested, and it wants a number to sort by, so
 * the index within the level is the number: the key itself is storage detail.
 */
function nest(folders: FolderDto[], notes: NoteSummaryDto[]): FolderNode[] {
  const byParent = new Map<string | null, FolderDto[]>();
  for (const folder of folders) {
    const siblings = byParent.get(folder.parentFolderId) ?? [];
    siblings.push(folder);
    byParent.set(folder.parentFolderId, siblings);
  }

  const build = (parentId: string | null): FolderNode[] =>
    (byParent.get(parentId) ?? []).map((folder, index) => ({
      id: folder.folderId,
      parentId: folder.parentFolderId,
      name: folder.name,
      slug: folder.slug,
      description: folder.description,
      position: index,
      // An API older than the order answers none, and that is every folder
      // ordered by hand.
      noteOrder: folder.noteOrder === 'alphabetical' ? 'alphabetical' : 'manual',
      hasTemplate: folder.hasTemplate,
      noteCount: folder.noteCount,
      notes: notes
        .filter((note) => note.folderId === folder.folderId)
        .map((note) => ({
          id: note.noteId,
          name: note.name,
          folderId: note.folderId,
          ...(note.staleContext ? { staleContext: note.staleContext } : {}),
          ...(note.archived ? { archivedAt: note.archived.at } : {}),
          updatedAt: note.updatedAt,
          updatedBy: {
            userId: note.updatedBy.userId,
            agent: note.updatedBy.agent?.clientName ?? null,
            profile: note.updatedBy.agentProfile ?? null,
          },
        })),
      children: build(folder.folderId),
    }));

  return build(null);
}

/**
 * What the notebook answers to, from the context that reads an alias: the
 * name each note states and the spellings it declares (RN-DSC-046). Knowledge
 * never reads either, so the structure the page is drawn from cannot carry
 * them (INV-05).
 */
export async function getNotebookNames(notebookId: string): Promise<NoteRefDto[]> {
  const answer = await request<NotebookNamesDto>(`/discovery/notebooks/${notebookId}/names`);
  return answer.notes;
}

/**
 * Every file the notebook keeps with the notes that show it, by an embed or an
 * image (#307, RN-DSC-066). What a file is comes from Knowledge; which notes
 * show it is read by Discovery, which reads the notes.
 */
export async function getNotebookAttachments(
  notebookId: string,
): Promise<NotebookAttachmentsDto['attachments']> {
  const answer = await request<NotebookAttachmentsDto>(
    `/discovery/notebooks/${notebookId}/attachments`,
  );
  return answer.attachments;
}

/** The tables the notes of a notebook name, each with those notes (#366, §5.9). */
export async function getTableUses(notebookId: string): Promise<NotebookTableUsesDto['tables']> {
  const answer = await request<NotebookTableUsesDto>(
    `/discovery/notebooks/${notebookId}/table-uses`,
  );
  return answer.tables;
}

/** The Tables of a notebook, with their schemas and how many rows each holds (#366). */
export async function listTables(notebookId: string): Promise<NotebookTableDto[]> {
  const answer = await request<TableListDto>(`/knowledge/notebooks/${notebookId}/tables`);
  return answer.tables;
}

/** One page of the rows of a table, filtered and sorted as asked (#366). */
export async function queryTable(
  notebookId: string,
  table: string,
  query: {
    all?: boolean;
    aggregate?: { group?: string; measures: string[] };
    where?: string | null;
    sort?: Array<{ column: string; direction: 'asc' | 'desc' }>;
    page?: number;
    pageSize?: number;
  },
): Promise<TablePageDto> {
  return request<TablePageDto>(
    `/knowledge/notebooks/${notebookId}/tables/${encodeURIComponent(table)}/query`,
    { method: 'POST', body: query },
  );
}

/**
 * Rows from a file the notebook keeps, into a table (#366, #615): with
 * `dryRun` it answers what the import would do and writes nothing.
 */
export async function importTableRows(
  notebookId: string,
  body: Partial<ImportTableRequest> & { file: string },
): Promise<TableImportDto> {
  return request<TableImportDto>(`/knowledge/notebooks/${notebookId}/tables/import`, {
    method: 'POST',
    body,
  });
}

/** The Dashboards of a notebook, each with its definition (#368). */
export async function listDashboards(notebookId: string): Promise<NotebookDashboardDto[]> {
  const answer = await request<DashboardListDto>(`/knowledge/notebooks/${notebookId}/dashboards`);
  return answer.dashboards;
}

/** What every component of a dashboard shows now, under the periods and pages asked (#368). */
export async function readDashboardData(
  notebookId: string,
  dashboard: string,
  filters: Record<string, string | null>,
  pages: Record<string, number>,
  cross: DashboardCross | null = null,
): Promise<DashboardDataDto> {
  return request<DashboardDataDto>(
    `/knowledge/notebooks/${notebookId}/dashboards/${encodeURIComponent(dashboard)}/data`,
    { method: 'POST', body: { filters, pages, cross } },
  );
}

/**
 * Starts drawing a dashboard as an image on the server (#368, RN-PRT-032), as
 * the person who asks, and answers the preview to ask for until it is drawn.
 */
export async function startDashboardImage(
  notebookId: string,
  dashboard: string,
  locale: string,
  view: { filters: Record<string, string | null>; cross: DashboardCross | null },
): Promise<{ previewId: string }> {
  return request<{ previewId: string }>(`/portability/notebooks/${notebookId}/previews`, {
    method: 'POST',
    body: {
      dashboard,
      locale,
      filters: view.filters,
      ...(view.cross ? { cross: view.cross } : {}),
    },
  });
}

/** A preview, with its image once it is drawn. */
export async function getPreview(previewId: string): Promise<PreviewDto> {
  return request<PreviewDto>(`/portability/previews/${previewId}`);
}

/** The files a notebook keeps beside its notes (#166). */
export async function getNotebookFiles(notebookId: string): Promise<NotebookFileDto[]> {
  const answer = await request<FileListDto>(`/knowledge/notebooks/${notebookId}/files`);
  return answer.files;
}

/**
 * A link a browser follows on its own, minted at this moment and pointing at
 * the object store: it carries its own authorisation, which is what an `<img>`
 * needs, and it is served from an origin that is not the product's.
 */
export async function linkToFile(notebookId: string, fileId: string): Promise<FileLinkDto> {
  // Typed by the DTO the API publishes and not by hand: a response retyped
  // here is what refused every write of a task box for a whole release (0.5.1).
  return request<FileLinkDto>(`/knowledge/notebooks/${notebookId}/files/${fileId}/link`);
}

/**
 * Lets a kept file go, definitively (INV-08): the one way a file changes, since
 * a file has no update. The interface does it only to keep the original in the
 * place of a copy, right before the original is sent (#466, RN-KNW-091).
 */
export async function deleteNotebookFile(notebookId: string, fileId: string): Promise<void> {
  await request<void>(`/knowledge/notebooks/${notebookId}/files/${fileId}`, { method: 'DELETE' });
}

/**
 * The reader of a notebook's style, from the contracts, which bring zod with
 * them: imported when a notebook is first read, never by the entry, which
 * every screen downloads before it draws, the sign-in included (#547).
 */
async function readStyle(value: unknown): Promise<NotebookStyle> {
  const { notebookStyleOf } = await import('@memorysmithapp/contracts');
  return notebookStyleOf(value);
}

export async function getNotebookStructure(notebookId: string): Promise<NotebookStructure> {
  const [detail, notes] = await Promise.all([
    request<NotebookDetailDto>(`/knowledge/notebooks/${notebookId}`),
    request<NoteSummaryDto[]>(`/knowledge/notebooks/${notebookId}/notes`),
  ]);
  const style = await readStyle(detail.style);

  return {
    notebook: toSummary(detail),
    guidance: detail.guidance?.content ?? null,
    guidanceRevision: detail.guidance?.revision.versionId ?? null,
    structureRevision: detail.structureRevision,
    permissions: detail.permissions,
    // An API older than the style answers none, which is the default (#493).
    style,
    effectiveRole: detail.effectiveRole,
    folders: nest(detail.folders, notes),
  };
}

/**
 * What one wikilink target resolves to in this notebook: the notes it reaches and
 * whether a name or an alias answered (RN-DSC-046). Resolution belongs to
 * Discovery, which is the context that holds the index a notebook answers with.
 */
export async function resolveLinkTarget(
  notebookId: string,
  target: string,
): Promise<ResolvedTargetDto> {
  return request<ResolvedTargetDto>(
    `/discovery/notebooks/${notebookId}/links/${encodeURIComponent(target)}`,
  );
}

export async function getNote(notebookId: string, noteId: string): Promise<NoteDetail> {
  const [note, detail] = await Promise.all([
    /**
     * Typed by the DTO the API publishes, and NOT by a shape retyped here.
     *
     * The local shape declared `revision: string`, and the DTO says it is a
     * `ContentRef` — an object. So the whole object was carried into
     * `NoteDetail.revision` and sent back as `baseRevision`, which the API
     * requires to be a string: every task-box write was refused at validation
     * and never reached the conflict check. The guidance and the template
     * read `.versionId` and worked, which is why only the note was broken.
     *
     * A hand-written mirror of a published contract is a claim the compiler
     * cannot check. Taking the DTO is what makes the next divergence a build
     * error instead of a screen that fails.
     */
    request<NoteDto>(`/knowledge/notebooks/${notebookId}/notes/${noteId}`),
    request<NotebookDetailDto>(`/knowledge/notebooks/${notebookId}`),
  ]);

  // The breadcrumb wants the names of the folders above it.
  const byId = new Map(detail.folders.map((folder) => [folder.folderId, folder]));
  const folderNames: string[] = [];
  let current = byId.get(note.folderId);
  while (current) {
    folderNames.unshift(current.name);
    current = current.parentFolderId ? byId.get(current.parentFolderId) : undefined;
  }

  const { frontmatter, lists, body } = splitFrontmatter(note.content);
  return {
    id: note.noteId,
    notebookId,
    folderId: note.folderId,
    name: note.name,
    folderNames,
    frontmatter,
    listProperties: [...lists],
    body,
    raw: note.content,
    // The version, which is what a write echoes back (RN-AGT-005).
    revision: note.revision.versionId,
    updatedAt: note.updatedAt,
    ...(note.archived ? { archivedAt: note.archived.at } : {}),
  };
}

export async function getTemplate(
  notebookId: string,
  folderId: string,
): Promise<TemplateDetail | null> {
  /**
   * The route answers `{ content: null }` when the folder carries no template
   * yet, and the published `ContentDto` when it does. That union is the
   * contract, so it is written as one instead of as a shape with everything
   * made optional — which is how the note DTO drifted.
   */
  const template = await request<ContentDto | { content: null }>(
    `/knowledge/notebooks/${notebookId}/folders/${folderId}/template`,
  );
  return template.content === null
    ? null
    : { folderId, body: template.content, revision: template.revision.versionId };
}

/** The composed document the agent reads, shown in the connect screen. */
/** The two Discovery reads the dashboard aggregates. */
export async function getFacetsById(notebookId: string): Promise<FacetStatsDto> {
  return request<FacetStatsDto>(`/discovery/notebooks/${notebookId}/facets`);
}

/** The orphans and the pending links of a notebook (RN-DSC-004), for its overview (#417). */
export async function getNotebookHealth(notebookId: string): Promise<NotebookHealthDto> {
  return request<NotebookHealthDto>(`/discovery/notebooks/${notebookId}/health`);
}

/** What each note of a notebook declares in its frontmatter, by note (#416). */
export async function getNoteFacets(
  notebookId: string,
): Promise<Map<string, Record<string, string[]>>> {
  const answer = await request<NoteFacetsDto>(`/discovery/notebooks/${notebookId}/note-facets`);
  return new Map(answer.notes.map((note) => [note.noteId, note.facets]));
}

/**
 * The whole link graph of a notebook, drawn by the graph view. The API answers
 * with edges as index pairs, and the note identifiers it names are resolved
 * against the structure the screen already loaded, so a click can open a note
 * without another round trip.
 */
export async function getNotebookGraph(notebookId: string): Promise<NotebookGraphDto> {
  return request<NotebookGraphDto>(`/discovery/notebooks/${notebookId}/graph`);
}

/** What an agent did in a notebook, or what a write changed once projected (#495). */
export interface GraphActivityDto {
  id: string;
  kind: 'read' | 'write' | 'projected';
  at: string;
  tool?: string;
  noteId?: string;
  folderId?: string;
  query?: string;
  /** The table or dashboard a tool named, by name or identifier, and the file (#502). */
  table?: string;
  dashboard?: string;
  fileId?: string;
  version?: number;
  /** The notes a search returned, in its order (#506). */
  noteIds?: string[];
  /** Who did it; `profile` is the agent profile the agent worked as (#586). */
  who?: { userId: string; client: string; person: string; profile?: string };
}

/** The activity of a notebook after the entry the graph saw last, oldest first (#495). */
export async function getNotebookActivity(
  notebookId: string,
  after: string | null,
): Promise<GraphActivityDto[]> {
  const query = after ? `?after=${encodeURIComponent(after)}` : '';
  const answer = await request<{ entries: GraphActivityDto[] }>(
    `/discovery/notebooks/${notebookId}/activity${query}`,
  );
  return answer.entries;
}

/** A short-lived address to upload a `.notebook` file to (RN-PRT-014). */
export async function prepareImport(): Promise<{ uploadKey: string; uploadUrl: string }> {
  return request<{ uploadKey: string; uploadUrl: string }>('/portability/imports', {
    method: 'POST',
    body: {},
  });
}

/**
 * Starts the import and answers the transfer (RN-PRT-018). Writing a notebook
 * of several hundred notes does not fit in one request, so what comes back is
 * the job, which the page then follows.
 */
export async function applyImport(
  uploadKey: string,
  name: string,
  selection: TransferSelection | null,
  fileName: string | null = null,
): Promise<TransferDto> {
  return request<TransferDto>('/portability/imports/apply', {
    method: 'POST',
    body: { uploadKey, name, selection, fileName },
  });
}

/**
 * The transfers: a notebook on its way out, and what is kept of it afterwards
 * (RN-PRT-019, RN-PRT-020).
 *
 * An export is STARTED here and finished by a worker, because reading every
 * note of a notebook does not fit in one request. What comes back is the
 * transfer, which the interface then follows.
 */
export async function startExport(
  notebookId: string,
  selection: TransferSelection | null = null,
  tables?: Array<{ name: string; rows: boolean }>,
): Promise<TransferDto> {
  return request<TransferDto>(`/portability/notebooks/${notebookId}/export`, {
    method: 'POST',
    // Absent is the whole notebook, which is what almost everyone wants
    // (RN-PRT-024); and absent tables are every table with its rows (#366).
    body: { selection, ...(tables ? { tables } : {}) },
  });
}

export async function listTransfers(): Promise<TransferListDto> {
  return request<TransferListDto>('/portability/transfers');
}

export async function getTransfer(transferId: string): Promise<TransferDto> {
  return request<TransferDto>(`/portability/transfers/${transferId}`);
}

/** A link minted at this moment: a stored one would have expired (RN-PRT-019). */
export async function downloadTransfer(transferId: string): Promise<DownloadLinkDto> {
  return request<DownloadLinkDto>(`/portability/transfers/${transferId}/download`, {
    method: 'POST',
  });
}

/**
 * A note as a PDF made by the server (#263): the print starts, and is asked
 * for until its file is made.
 */
export async function startPrint(
  notebookId: string,
  noteId: string,
  body: PrintRequest,
): Promise<PrintDto> {
  return request<PrintDto>(`/portability/notebooks/${notebookId}/notes/${noteId}/pdf`, {
    method: 'POST',
    body,
  });
}

export async function getPrint(printId: string): Promise<PrintDto> {
  return request<PrintDto>(`/portability/prints/${printId}`);
}

/**
 * An upload key made from a kept export, copied server-side (#207): the same
 * key the upload of a file ends in, which `applyImport` takes unchanged.
 */
export async function importFromExport(transferId: string): Promise<{ uploadKey: string }> {
  return request<{ uploadKey: string }>('/portability/imports/from-export', {
    method: 'POST',
    body: { transferId },
  });
}

/** Stops a running transfer; an import that stops is taken back down whole (RN-PRT-018). */
/** The person read the notice of a transfer that ended, on every device (#454). */
export async function markTransferRead(transferId: string): Promise<void> {
  await request<void>(`/portability/transfers/${transferId}/read`, { method: 'POST' });
}

export async function cancelTransfer(transferId: string): Promise<void> {
  await request<void>(`/portability/transfers/${transferId}/cancel`, { method: 'POST' });
}

export async function deleteTransfer(transferId: string): Promise<void> {
  await request<void>(`/portability/transfers/${transferId}`, { method: 'DELETE' });
}

/**
 * An upload in parts, started from the interface (#242, RN-PRT-027): the same
 * door an agent uses, answering where each part goes.
 */
export async function beginUpload(input: BeginUploadRequest): Promise<UploadStatusDto> {
  return request<UploadStatusDto>('/portability/uploads', { method: 'POST', body: input });
}

/**
 * The open uploads of the person, and the files requested of them (RN-PRT-030):
 * where an interrupted upload is found again by the hash of its file (#253).
 */
export async function listUploads(): Promise<TransferDto[]> {
  const listed = await request<{ transfers: TransferDto[] }>('/portability/uploads');
  return listed.transfers;
}

/** What an upload is missing, with a fresh address for every missing part. */
export async function uploadStatus(transferId: string): Promise<UploadStatusDto> {
  return request<UploadStatusDto>(`/portability/uploads/${transferId}`);
}

/** Joins the parts and keeps the file, or answers why not. */
export async function finishUpload(
  transferId: string,
): Promise<FinishedUploadDto | FinishingUploadDto> {
  return request<FinishedUploadDto | FinishingUploadDto>(
    `/portability/uploads/${transferId}/finish`,
    {
      method: 'POST',
    },
  );
}

/**
 * Points an open upload of an agent at another notebook, when its own is no
 * longer available (RN-PRT-029). No byte moves: the parts name no notebook.
 */
export async function linkUpload(transferId: string, notebookId: string): Promise<TransferDto> {
  return request<TransferDto>(`/portability/uploads/${transferId}/link`, {
    method: 'POST',
    body: { notebookId },
  });
}

// ---- Writes ----------------------------------------------------------------

export async function createNotebook(input: {
  name: string;
  description: string;
}): Promise<NotebookSummary> {
  return toSummary(
    await request<NotebookSummaryDto>('/knowledge/notebooks', { method: 'POST', body: input }),
  );
}

export async function createFolder(
  notebookId: string,
  input: { parentFolderId: string | null; name: string; description: string },
): Promise<FolderDto> {
  return request<FolderDto>(`/knowledge/notebooks/${notebookId}/folders`, {
    method: 'POST',
    body: input,
  });
}

/**
 * How a folder orders its notes (RN-KNW-056). The notes the structure already
 * holds come back in the new order with the next read of it, which the caller
 * asks for: the order is the server's, so the screen and the agent agree.
 */
export async function setNoteOrder(
  notebookId: string,
  folderId: string,
  noteOrder: 'manual' | 'alphabetical',
): Promise<void> {
  await request<void>(`/knowledge/notebooks/${notebookId}/folders/${folderId}`, {
    method: 'PATCH',
    body: { noteOrder },
  });
}

/**
 * Sets how a notebook's notes are drawn and printed (#493): the settings named
 * change, the others keep theirs, and the answer is the style as it now is.
 */
export async function setNotebookStyle(
  notebookId: string,
  style: NotebookStylePatch,
): Promise<NotebookStyle> {
  const answered = await request<{ style: unknown }>(`/knowledge/notebooks/${notebookId}/style`, {
    method: 'PATCH',
    body: style,
  });
  return readStyle(answered.style);
}

/**
 * Renames a folder or changes its description (#278): one write that changes
 * only what is given, with the folder keeping its identifier, its notes and
 * every address that reaches it (RN-KNW-009, RN-DSC-057).
 */
export async function updateFolder(
  notebookId: string,
  folderId: string,
  change: { name?: string; description?: string },
): Promise<void> {
  await request<void>(`/knowledge/notebooks/${notebookId}/folders/${folderId}`, {
    method: 'PATCH',
    body: change,
  });
}

export async function putGuidance(
  notebookId: string,
  content: string,
  baseRevision: string | null,
  options: { keepalive?: boolean } = {},
): Promise<string> {
  // The revision this write produced, which the next write has to name.
  const written = await request<{ revision: { versionId: string } }>(
    `/knowledge/notebooks/${notebookId}/guidance`,
    { method: 'PUT', body: { content, baseRevision }, ...options },
  );
  return written.revision.versionId;
}
export async function putTemplate(
  notebookId: string,
  folderId: string,
  content: string,
  baseRevision: string | null,
  options: { keepalive?: boolean } = {},
): Promise<string> {
  const written = await request<{ revision: { versionId: string } }>(
    `/knowledge/notebooks/${notebookId}/folders/${folderId}/template`,
    { method: 'PUT', body: { content, baseRevision }, ...options },
  );
  return written.revision.versionId;
}

export async function createNote(
  notebookId: string,
  input: { folderId: string; name: string; content: string },
): Promise<NoteSummaryDto> {
  return request<NoteSummaryDto>(`/knowledge/notebooks/${notebookId}/notes`, {
    method: 'POST',
    body: input,
  });
}

export async function updateNote(
  notebookId: string,
  noteId: string,
  input: {
    content: string;
    baseRevision: string;
    name?: string;
    message?: string;
    /** The edit session of the interface the save belongs to (RN-AUD-013). */
    session?: string;
    /** The context the page read before the edit, which the answer compares (RN-KNW-061). */
    context?: NoteContextDto;
  },
  options: { keepalive?: boolean } = {},
): Promise<NoteDto> {
  // The answer carries the revision this write produced, which is what the
  // NEXT write has to be based on.
  return request<NoteDto>(`/knowledge/notebooks/${notebookId}/notes/${noteId}`, {
    method: 'PUT',
    body: input,
    ...options,
  });
}

// ---- Discovery and audit ----------------------------------------------------

export interface BacklinkDto {
  noteId: string;
  name: string;
  slug: string;
  folderId: string;
}

export async function backlinksOf(notebookId: string, noteId: string): Promise<BacklinkDto[]> {
  const found = await request<{ backlinks: BacklinkDto[] }>(
    `/discovery/notebooks/${notebookId}/notes/${noteId}/backlinks`,
  );
  return found.backlinks;
}

/**
 * The search of the Discovery context, which reads the text of the whole notebook
 * and answers the query language of `SearchQuery` (RN-DSC-026).
 * The screen sends what the person typed, verbatim: the fields, the quotes,
 * the exclusions and the facets are parsed by the backend, not here.
 */
export async function searchNotebook(
  notebookId: string,
  query: string,
  k: number,
): Promise<{ hits: SearchHit[]; terms: string[] }> {
  const found = await request<{ mode: string; hits: SearchHit[]; terms?: string[] }>(
    `/discovery/notebooks/${notebookId}/search`,
    { method: 'POST', body: { query, k } },
  );
  // What the query looks for, to highlight it in a note opened from a hit (#610).
  return { hits: found.hits, terms: found.terms ?? [] };
}

export interface HistoryEntryDto {
  occurredAt: string;
  type: string;
  authorship: {
    userId: string;
    agent: { clientName: string } | null;
    /** The agent profile the write was made as (#586). */
    agentProfile?: string;
  };
  contentRef: { versionId: string } | null;
  /** The line its author left about the change, or null (RN-AUD-012). */
  message: string | null;
  /** The edit session of the interface the write belonged to, or null (RN-AUD-013). */
  session?: string | null;
}

export async function noteHistory(notebookId: string, noteId: string): Promise<HistoryEntryDto[]> {
  const history = await request<{ entries: HistoryEntryDto[] }>(
    `/audit/notebooks/${notebookId}/notes/${noteId}/history`,
  );
  return history.entries;
}

// ---- Shares (#256, RN-ACC-024 to RN-ACC-030) ---------------------------------

/** Every share the owner made, for the cards that say a notebook is shared. */
export async function listOwnShares(): Promise<OutgoingShareDto[]> {
  return request<OutgoingShareDto[]>('/access/shares');
}

/** The people one notebook is shared with, and where each one stands. */
export async function listNotebookShares(notebookId: string): Promise<OutgoingShareDto[]> {
  return request<OutgoingShareDto[]>(`/access/notebooks/${notebookId}/shares`);
}

/**
 * The answer is the same whatever the e-mail is (RN-ACC-025), but in the open
 * edition, which says of an e-mail that it has no subscription and invites it
 * when `inviteIn` names the language of the message (#741).
 */
export async function shareNotebook(
  notebookId: string,
  email: string,
  profile: ShareProfileDto,
  /** Sharing a model distributes it under CC0 1.0, accepted once (#355). */
  acceptLicence = false,
  inviteIn?: string,
): Promise<void> {
  await request<void>(`/access/notebooks/${notebookId}/shares`, {
    method: 'POST',
    body: {
      email,
      profile,
      acceptLicence,
      ...(inviteIn ? { invite: true, locale: inviteIn } : {}),
    },
  });
}

/** The people a notebook is offered to who have no subscription yet (#741). */
export async function listNotebookInvitations(
  notebookId: string,
): Promise<NotebookInvitationDto[]> {
  return request<NotebookInvitationDto[]>(`/access/notebooks/${notebookId}/invitations`);
}

export async function resendInvitation(
  notebookId: string,
  invitee: string,
  locale: string,
): Promise<void> {
  await request<void>(`/access/notebooks/${notebookId}/invitations/${invitee}/message`, {
    method: 'POST',
    body: { locale },
  });
}

export async function cancelInvitation(notebookId: string, invitee: string): Promise<void> {
  await request<void>(`/access/notebooks/${notebookId}/invitations/${invitee}`, {
    method: 'DELETE',
  });
}

/** Whom the person invited, and what became of each (#741, RN-SUB-039). */
export async function listOwnInvitations(): Promise<MemberInvitationDto[]> {
  return request<MemberInvitationDto[]>('/access/invitations');
}

/** An address asks for no other invitation, by the token of its message (#741). */
export async function refuseInvitations(token: string): Promise<void> {
  await publicPost(INVITATION_REFUSALS_ROUTE, { token });
}

/**
 * The owner changes what a share grants (RN-ACC-033): a reduction applies at
 * once, an increase waits for the grantee's renewed acceptance.
 */
export async function changeShareProfile(
  notebookId: string,
  granteeUserId: string,
  profile: ShareProfileDto,
  acceptLicence = false,
): Promise<void> {
  await request<void>(`/access/notebooks/${notebookId}/shares/${granteeUserId}/profile`, {
    method: 'PUT',
    body: { profile, acceptLicence },
  });
}

/** The grantee answers an increase of a share they accepted (RN-ACC-033). */
export async function answerShareIncrease(notebookId: string, accept: boolean): Promise<void> {
  await request<void>(`/access/shared/${notebookId}/increase/${accept ? 'accept' : 'reject'}`, {
    method: 'POST',
  });
}

export async function revokeShare(notebookId: string, granteeUserId: string): Promise<void> {
  await request<void>(`/access/notebooks/${notebookId}/shares/${granteeUserId}`, {
    method: 'DELETE',
  });
}

export async function dismissShareAnswer(notebookId: string, granteeUserId: string): Promise<void> {
  await request<void>(`/access/notebooks/${notebookId}/shares/${granteeUserId}/seen`, {
    method: 'POST',
  });
}

/** The notebooks shared with the person, pending and accepted. */
export async function listIncomingShares(): Promise<IncomingShareDto[]> {
  return request<IncomingShareDto[]>('/access/shared');
}

export async function answerShare(notebookId: string, accept: boolean): Promise<void> {
  await request<void>(`/access/shared/${notebookId}/${accept ? 'accept' : 'reject'}`, {
    method: 'POST',
  });
}

export async function leaveShare(notebookId: string, notifyOwner: boolean): Promise<void> {
  await request<void>(`/access/shared/${notebookId}/leave`, {
    method: 'POST',
    body: { notifyOwner },
  });
}

export async function dismissRevokedShare(notebookId: string): Promise<void> {
  await request<void>(`/access/shared/${notebookId}`, { method: 'DELETE' });
}

export async function listNotifications(): Promise<NotificationDto[]> {
  return (await request<NotificationListDto>('/access/notifications')).notifications;
}

/** The agent profiles a notebook declares, by name and description (#586, RN-KNW-105). */
export async function listAgentProfiles(notebookId: string): Promise<AgentProfileSummaryDto[]> {
  const listed = await request<{ profiles: AgentProfileSummaryDto[] }>(
    `/knowledge/notebooks/${notebookId}/agent-profiles`,
  );
  return listed.profiles;
}

/** One agent profile whole, with the revision its next write names. */
export async function getAgentProfile(notebookId: string, name: string): Promise<AgentProfileDto> {
  return request<AgentProfileDto>(
    `/knowledge/notebooks/${notebookId}/agent-profiles/${encodeURIComponent(name)}`,
  );
}

/** Declares or rewrites an agent profile; `baseRevision` is null for a new one. */
export async function putAgentProfile(
  notebookId: string,
  name: string,
  input: { description: string; content: string; baseRevision: string | null },
): Promise<AgentProfileSummaryDto> {
  return request<AgentProfileSummaryDto>(
    `/knowledge/notebooks/${notebookId}/agent-profiles/${encodeURIComponent(name)}`,
    { method: 'PUT', body: input },
  );
}

export async function deleteAgentProfile(notebookId: string, name: string): Promise<void> {
  await request<void>(
    `/knowledge/notebooks/${notebookId}/agent-profiles/${encodeURIComponent(name)}`,
    { method: 'DELETE' },
  );
}
