/**
 * HTTP implementations of the gateways. svc-agent is its own deployable, on
 * its own host (mcp.memorysmith.app), so it reaches the other contexts over
 * the internal API.
 *
 * It forwards THE CALLER'S OWN TOKEN rather than acting as itself. Two things
 * follow, and both are properties we want:
 *
 *  - the subscription reaching the core is the one fixed at consent, carried
 *    by the claim, exactly as it is for a browser session (RN-SUB-014);
 *  - the core finds the connector that token was handed out to in the
 *    binding the proxy recorded at /token, so the authorship records the agent
 *    AND the human, and a token with no binding writes nothing (RN-AGT-001).
 */

import { CORRELATION_HEADER, currentCorrelationId } from '@memorysmithapp/observability';
import { pageOf } from '../mcp/note-pages.js';
import type {
  DeclareModelRequest,
  ModelContentsDto,
  ModelHistoryDto,
  ModelListDto,
  PublicModelContentsDto,
  PublicModelDto,
  PublicModelHistoryDto,
  NotebookModelDto,
  BacklinksDto,
  BeginUploadRequest,
  FinishedUploadDto,
  FinishingUploadDto,
  TransferDto,
  UploadStatusDto,
  FileLinkDto,
  FileListDto,
  FolderDto,
  FolderNumberDto,
  GraphNodeDto,
  NoteLinksDto,
  LinkCandidate,
  NoteRefDto,
  NoteSummaryDto,
  NotebookDetailDto,
  NotebookFileDto,
  NotebookHealthDto,
  NotebookNamesDto,
  PreviewDto,
  SearchResultDto,
  DashboardDataDto,
  DashboardListDto,
  ImportTableRequest,
  NotebookDashboardDto,
  NotebookTableDto,
  RowsWrittenDto,
  TableAlteredDto,
  TableImportDto,
  TableListDto,
  TablePageDto,
  TableQueryRequest,
} from '@memorysmithapp/contracts';
import {
  WORK_PROFILE_HEADER,
  WORK_SESSION_HEADER,
  type WorkCallRequest,
  type WorkFinishRequest,
  type WorkIntentRequest,
  type WorkSessionDto,
  likelyMeant,
  noteOrderOf,
  notebookStyleOf,
  type NoteOrder,
  type NotebookStyle,
  type NotebookStylePatch,
} from '@memorysmithapp/contracts';
import {
  GatewayError,
  type AccessGateway,
  type ActivityEntry,
  type WorkGateway,
  type AgentCaller,
  type ConnectorIdentity,
  type AgentActivity,
  type ContextChanged,
  type NoteContextRevisions,
  type ShareAccessName,
  type AuditGateway,
  type DiscoveryGateway,
  type AgentProfileListing,
  type FolderListing,
  type HistoryEntry,
  type KnowledgeGateway,
  type MovedNote,
  type NoteContent,
  type NoteListing,
  type NotePage,
  type NotebookCheck,
  type NoteReference,
  type RelatedNode,
  type SearchHit,
  type NotebookListing,
  type FileLinkRef,
  type NotebookFileRef,
} from '../mcp/gateway.js';

/**
 * The answers of Discovery are read as the DTOs the contracts publish, and
 * turned into what the tools print here, in one place. They used to be retyped
 * by hand as the shape the tools wanted, so related_notes printed
 * "- undefined (undefined)" for every note and no test could see it.
 */
/** A note read back after a write, with what the write said of its context. */
function withContext(note: NoteContent, changed: ContextChanged | undefined): NoteContent {
  return changed ? { ...note, contextChanged: changed } : note;
}

function referenceOf(note: NoteRefDto): NoteReference {
  return {
    noteId: note.noteId,
    name: note.name === '' ? null : note.name,
    folderId: note.folderId,
    ...(note.archived ? { archived: true as const } : {}),
  };
}

/** A note as an index lists it, out of what the knowledge service answers. */
function listingOf(note: NoteSummaryDto): NoteListing {
  return {
    noteId: note.noteId,
    name: note.name,
    folderId: note.folderId,
    position: note.position,
    ...(note.archived ? { archived: true as const } : {}),
  };
}

function relatedNodeOf(node: GraphNodeDto): RelatedNode {
  return {
    noteId: node.note.noteId,
    name: node.note.name,
    folderId: node.note.folderId,
    depth: node.depth,
    ...(node.note.archived ? { archived: true as const } : {}),
    children: (node.children as GraphNodeDto[]).map(relatedNodeOf),
  };
}

function folderListingOf(folder: FolderDto): FolderListing {
  return {
    folderId: folder.folderId,
    parentFolderId: folder.parentFolderId,
    name: folder.name,
    slug: folder.slug,
    description: folder.description,
    position: folder.position,
    noteOrder: noteOrderOf(folder.noteOrder),
  };
}

/**
 * Siblings in the defined order, the moved one at the position its own write
 * answered. Only that item changed, so the order is right even when the rest
 * was read from an index that has not converged yet.
 */
function inDefinedOrder<T extends { position: string }>(
  siblings: readonly T[],
  idOf: (item: T) => string,
  moved: T,
): T[] {
  const others = siblings.filter((item) => idOf(item) !== idOf(moved));
  return [...others, moved].sort((left, right) => {
    if (left.position !== right.position) return left.position < right.position ? -1 : 1;
    return idOf(left).localeCompare(idOf(right));
  });
}

/**
 * The headers of every call to the core: the caller's own token, and the id of
 * the request in course, so the line the core writes for it and the events it
 * causes are found by the id of the tool call that asked.
 */
function headersFor(
  token: string,
  json: boolean,
  workSession?: string | undefined,
  agentProfile?: string | undefined,
): Record<string, string> {
  const correlationId = currentCorrelationId();
  return {
    authorization: `Bearer ${token}`,
    ...(json ? { 'content-type': 'application/json' } : {}),
    ...(correlationId ? { [CORRELATION_HEADER]: correlationId } : {}),
    // The Work session a write runs in, which the core records (#577).
    ...(workSession ? { [WORK_SESSION_HEADER]: workSession } : {}),
    // And the agent profile it is made as, which only rides beside one (#586).
    ...(workSession && agentProfile ? { [WORK_PROFILE_HEADER]: agentProfile } : {}),
  };
}

/** The bearer token travels with the caller, and only inside this process. */
export interface TokenCarrier extends AgentCaller {
  readonly bearerToken: string;
}

/**
 * Where the core answers, and what every call to it carries besides the
 * caller's own: where the WAF is in front, the core is reached at the address
 * API Gateway gave it, with the header its distribution would have added
 * (#709, ADR-040).
 */
export interface CoreEndpoint {
  readonly origin: string;
  readonly headers: Readonly<Record<string, string>>;
}

async function callApi<T>(
  core: CoreEndpoint,
  caller: AgentCaller,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const token = (caller as TokenCarrier).bearerToken;
  const response = await fetch(`${core.origin}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      ...core.headers,
      ...headersFor(token, true, caller.workSession, caller.agentProfile),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });

  if (response.status === 204) return undefined as T;
  const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    // The taxonomy travels intact, so the tool can say something actionable
    // instead of "request failed".
    throw new GatewayError(
      String(payload['code'] ?? 'INTERNAL'),
      String(payload['message'] ?? `The request to ${path} failed`),
      payload['details'],
    );
  }
  return payload as T;
}

/**
 * A name a tool was given, as one segment of a path. Encoding keeps `.` and
 * `..`, and every URL parser resolves them away, so the call would reach
 * another path than the one the tool names: such a name is refused before any
 * call. The core holds no table, dashboard or profile named so (#697).
 */
export function segmentOf(value: string, what: string): string {
  if (/^\.{1,2}$/.test(value.trim())) {
    throw new GatewayError(
      'VALIDATION',
      `${what} "${value}" names nothing: a name is more than dots.`,
    );
  }
  return encodeURIComponent(value);
}

/** A dashboard is named in the path by its name or its identifier, encoded (#368). */
function dashboardPath(notebookId: string, dashboard: string): string {
  return `/knowledge/notebooks/${notebookId}/dashboards/${segmentOf(dashboard, 'The dashboard')}`;
}

/** A table is named in the path by its name or its identifier, encoded (#366). */
function tablePath(notebookId: string, table: string): string {
  return `/knowledge/notebooks/${notebookId}/tables/${segmentOf(table, 'The table')}`;
}

export class HttpAccessGateway implements AccessGateway {
  private readonly core: CoreEndpoint;

  constructor(origin: string, headers: Readonly<Record<string, string>> = {}) {
    this.core = { origin, headers };
  }

  async connector(caller: AgentCaller): Promise<ConnectorIdentity | null> {
    try {
      const found = await callApi<ConnectorIdentity>(this.core, caller, '/access/connector');
      return { clientId: found.clientId, clientName: found.clientName };
    } catch (error) {
      // An unidentified connector is an answer, and whoami says it.
      if (error instanceof GatewayError && error.code === 'NOT_FOUND') return null;
      throw error;
    }
  }

  /** What the session says of the storage (#707); a session that cannot be read says no. */
  async inEnterprise(caller: AgentCaller): Promise<boolean> {
    try {
      const session = await callApi<{ inEnterprise?: unknown }>(
        this.core,
        caller,
        '/access/session',
      );
      return session.inEnterprise === true;
    } catch {
      return false;
    }
  }
}

export class HttpKnowledgeGateway implements KnowledgeGateway {
  private readonly core: CoreEndpoint;

  constructor(origin: string, headers: Readonly<Record<string, string>> = {}) {
    this.core = { origin, headers };
  }

  /**
   * The notebooks of this subscription, then the ones shared with its person
   * and accepted (RN-AGT-046). A share still waiting for an answer is not
   * listed: accepting is the person's, on their Home (RN-ACC-026).
   */
  async listNotebooks(caller: AgentCaller): Promise<NotebookListing[]> {
    const [notebooks, shared, personal] = await Promise.all([
      callApi<
        Array<{
          notebookId: string;
          name: string;
          description: string;
          noteCount: number;
          tags?: string[];
        }>
      >(this.core, caller, '/knowledge/notebooks'),
      callApi<
        Array<{
          notebookId: string;
          name: string;
          description: string;
          ownerEmail: string;
          profile: ShareAccessName | 'model-reader';
          pendingProfile: ShareAccessName | 'model-reader' | null;
          state: string;
          noteCount: number | null;
          tags?: string[];
        }>
      >(this.core, caller, '/access/shared'),
      // The person's own tags (#601), on any notebook they reach.
      callApi<Array<{ notebookId: string; tags: string[] }>>(
        this.core,
        caller,
        '/knowledge/personal-tags',
      ),
    ]);
    const personalOf = new Map(personal.map((entry) => [entry.notebookId, entry.tags]));
    return [
      ...notebooks.map((notebook) => ({
        notebookId: notebook.notebookId,
        name: notebook.name,
        description: notebook.description,
        noteCount: notebook.noteCount,
        ownership: 'own' as const,
        tags: notebook.tags ?? [],
        personalTags: personalOf.get(notebook.notebookId) ?? [],
      })),
      ...shared
        // A model reader's share opens the model and never the notebook
        // (#355): it is reached through list_models, not as a notebook.
        .filter(
          (notebook): notebook is typeof notebook & { profile: ShareAccessName } =>
            notebook.state === 'accepted' && notebook.profile !== 'model-reader',
        )
        .map((notebook) => ({
          notebookId: notebook.notebookId,
          name: notebook.name,
          description: notebook.description,
          noteCount: notebook.noteCount ?? 0,
          ownership: 'shared' as const,
          owner: notebook.ownerEmail,
          access: notebook.profile,
          pendingAccess:
            notebook.pendingProfile === 'model-reader' ? null : notebook.pendingProfile,
          tags: notebook.tags ?? [],
          personalTags: personalOf.get(notebook.notebookId) ?? [],
        })),
    ];
  }

  async createNotebook(
    caller: AgentCaller,
    input: { name: string; description: string },
  ): Promise<NotebookListing> {
    const created = await callApi<{ notebookId: string; name: string; description: string }>(
      this.core,
      caller,
      '/knowledge/notebooks',
      { method: 'POST', body: input },
    );
    return {
      notebookId: created.notebookId,
      name: created.name,
      description: created.description,
      noteCount: 0,
      ownership: 'own',
      tags: [],
      personalTags: [],
    };
  }

  async renameNotebook(
    caller: AgentCaller,
    input: { notebookId: string; name: string },
  ): Promise<void> {
    await callApi(this.core, caller, `/knowledge/notebooks/${input.notebookId}`, {
      method: 'PATCH',
      body: { name: input.name },
    });
  }

  async deleteNotebook(caller: AgentCaller, notebookId: string): Promise<void> {
    await callApi(this.core, caller, `/knowledge/notebooks/${notebookId}`, { method: 'DELETE' });
  }

  async keptExportsOf(caller: AgentCaller, notebookId: string): Promise<number> {
    try {
      const listed = await callApi<{
        transfers: Array<{ kind: string; status: string; notebookId: string | null }>;
      }>(this.core, caller, '/portability/transfers');
      return listed.transfers.filter(
        (transfer) =>
          transfer.kind === 'export' &&
          transfer.status === 'ready' &&
          transfer.notebookId === notebookId,
      ).length;
    } catch {
      // The deletion happened either way, and a sentence about the exports is
      // not worth turning a successful deletion into an error.
      return 0;
    }
  }

  async setGuidance(
    caller: AgentCaller,
    notebookId: string,
    content: string,
    baseRevision: string | null,
  ): Promise<string> {
    // The route answers the revision this write produced; dropping it here
    // left an agent nothing to base its next write on.
    const written = await callApi<{ revision: { versionId: string } }>(
      this.core,
      caller,
      `/knowledge/notebooks/${notebookId}/guidance`,
      { method: 'PUT', body: { content, baseRevision } },
    );
    return written.revision.versionId;
  }

  async deleteGuidance(caller: AgentCaller, notebookId: string): Promise<void> {
    await callApi(this.core, caller, `/knowledge/notebooks/${notebookId}/guidance`, {
      method: 'DELETE',
    });
  }

  async agentProfiles(caller: AgentCaller, notebookId: string): Promise<AgentProfileListing[]> {
    const listed = await callApi<{ profiles: AgentProfileListing[] }>(
      this.core,
      caller,
      `/knowledge/notebooks/${notebookId}/agent-profiles`,
    );
    return listed.profiles;
  }

  agentProfile(
    caller: AgentCaller,
    notebookId: string,
    name: string,
  ): Promise<AgentProfileListing & { content: string }> {
    return callApi(
      this.core,
      caller,
      `/knowledge/notebooks/${notebookId}/agent-profiles/${segmentOf(name, 'The agent profile')}`,
    );
  }

  setAgentProfile(
    caller: AgentCaller,
    notebookId: string,
    name: string,
    input: { description: string; content: string; baseRevision: string | null },
  ): Promise<AgentProfileListing> {
    return callApi(
      this.core,
      caller,
      `/knowledge/notebooks/${notebookId}/agent-profiles/${segmentOf(name, 'The agent profile')}`,
      { method: 'PUT', body: input },
    );
  }

  async deleteAgentProfile(caller: AgentCaller, notebookId: string, name: string): Promise<void> {
    await callApi(
      this.core,
      caller,
      `/knowledge/notebooks/${notebookId}/agent-profiles/${segmentOf(name, 'The agent profile')}`,
      { method: 'DELETE' },
    );
  }

  /**
   * The guidance with its revision. The Notebook Context is a document and cannot
   * carry one, so a write that has to echo the revision back needs this.
   */
  async guidance(
    caller: AgentCaller,
    notebookId: string,
  ): Promise<{ content: string; revision: string } | null> {
    const detail = await callApi<{
      guidance: { content: string; revision: { versionId: string } } | null;
    }>(this.core, caller, `/knowledge/notebooks/${notebookId}`);
    return detail.guidance
      ? { content: detail.guidance.content, revision: detail.guidance.revision.versionId }
      : null;
  }

  async createFolder(
    caller: AgentCaller,
    input: {
      notebookId: string;
      name: string;
      description: string;
      parentFolderId?: string;
      afterFolderId?: string;
      noteOrder?: NoteOrder;
    },
  ): Promise<FolderListing> {
    const created = await callApi<FolderDto>(
      this.core,
      caller,
      `/knowledge/notebooks/${input.notebookId}/folders`,
      {
        method: 'POST',
        body: {
          name: input.name,
          description: input.description,
          parentFolderId: input.parentFolderId ?? null,
          afterFolderId: input.afterFolderId ?? null,
          ...(input.noteOrder ? { noteOrder: input.noteOrder } : {}),
        },
      },
    );
    return folderListingOf(created);
  }

  async setNoteOrder(
    caller: AgentCaller,
    input: { notebookId: string; folderId: string; noteOrder: NoteOrder },
  ): Promise<FolderListing> {
    return this.patchFolder(caller, input.notebookId, input.folderId, {
      noteOrder: input.noteOrder,
    });
  }

  async updateFolder(
    caller: AgentCaller,
    input: {
      notebookId: string;
      folderId: string;
      name?: string;
      description?: string;
      parentFolderId?: string | null;
    },
  ): Promise<FolderListing> {
    return this.patchFolder(caller, input.notebookId, input.folderId, {
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.description === undefined ? {} : { description: input.description }),
      // A move with no anchor lands last among its new siblings.
      ...(input.parentFolderId === undefined
        ? {}
        : { parentFolderId: input.parentFolderId, afterFolderId: null }),
    });
  }

  /** One write that changes only what is given, then the folder as it now is. */
  private async patchFolder(
    caller: AgentCaller,
    notebookId: string,
    folderId: string,
    body: Record<string, unknown>,
  ): Promise<FolderListing> {
    await callApi<void>(
      this.core,
      caller,
      `/knowledge/notebooks/${notebookId}/folders/${folderId}`,
      { method: 'PATCH', body },
    );
    const detail = await callApi<NotebookDetailDto>(
      this.core,
      caller,
      `/knowledge/notebooks/${notebookId}`,
    );
    const folder = detail.folders.find((each) => each.folderId === folderId);
    if (!folder) throw new GatewayError('NOT_FOUND', 'Folder not found in this notebook');
    return folderListingOf(folder);
  }

  async reorderFolder(
    caller: AgentCaller,
    input: { notebookId: string; folderId: string; afterFolderId: string | null },
  ): Promise<FolderListing[]> {
    const moved = await callApi<FolderDto>(
      this.core,
      caller,
      `/knowledge/notebooks/${input.notebookId}/folders/${input.folderId}/reorder`,
      { method: 'POST', body: { afterFolderId: input.afterFolderId } },
    );
    const detail = await callApi<NotebookDetailDto>(
      this.core,
      caller,
      `/knowledge/notebooks/${input.notebookId}`,
    );
    const level = detail.folders
      .filter((folder) => folder.parentFolderId === moved.parentFolderId)
      .map(folderListingOf);
    return inDefinedOrder(level, (folder) => folder.folderId, folderListingOf(moved));
  }

  async deleteFolder(
    caller: AgentCaller,
    input: { notebookId: string; folderId: string; policy: string },
  ): Promise<{ removedFolderIds: string[] }> {
    // The policy travels in the query, and there is no default (RN-KNW-007).
    return callApi<{ removedFolderIds: string[] }>(
      this.core,
      caller,
      `/knowledge/notebooks/${input.notebookId}/folders/${input.folderId}?policy=${encodeURIComponent(input.policy)}`,
      { method: 'DELETE' },
    );
  }

  async setTemplate(
    caller: AgentCaller,
    input: { notebookId: string; folderId: string; content: string; baseRevision: string | null },
  ): Promise<string> {
    const written = await callApi<{ revision: { versionId: string } }>(
      this.core,
      caller,
      `/knowledge/notebooks/${input.notebookId}/folders/${input.folderId}/template`,
      { method: 'PUT', body: { content: input.content, baseRevision: input.baseRevision } },
    );
    return written.revision.versionId;
  }

  async nextNumber(caller: AgentCaller, notebookId: string, folderId: string): Promise<number> {
    const issued = await callApi<FolderNumberDto>(
      this.core,
      caller,
      `/knowledge/notebooks/${notebookId}/folders/${folderId}/numbers`,
      { method: 'POST' },
    );
    return issued.number;
  }

  async deleteTemplate(caller: AgentCaller, notebookId: string, folderId: string): Promise<void> {
    await callApi(
      this.core,
      caller,
      `/knowledge/notebooks/${notebookId}/folders/${folderId}/template`,
      { method: 'DELETE' },
    );
  }

  async keepFile(
    caller: AgentCaller,
    notebookId: string,
    file: {
      name: string;
      description: string;
      mimeType: string;
      tags: string[];
      path: string;
      contentBase64: string;
    },
  ): Promise<NotebookFileRef> {
    const kept = await callApi<NotebookFileDto>(
      this.core,
      caller,
      `/knowledge/notebooks/${notebookId}/files`,
      { method: 'POST', body: file },
    );
    return fileRefOf(kept);
  }

  async declareModel(
    caller: AgentCaller,
    notebookId: string,
    declaration: DeclareModelRequest,
  ): Promise<NotebookModelDto> {
    await callApi(this.core, caller, `/portability/models/${notebookId}`, {
      method: 'PUT',
      body: declaration,
    });
    return this.model(caller, notebookId);
  }

  async model(caller: AgentCaller, notebookId: string): Promise<NotebookModelDto> {
    return callApi<NotebookModelDto>(this.core, caller, `/portability/models/${notebookId}`);
  }

  async modelContents(caller: AgentCaller, notebookId: string): Promise<ModelContentsDto> {
    return callApi<ModelContentsDto>(
      this.core,
      caller,
      `/portability/models/${notebookId}/contents`,
    );
  }

  async modelHistory(caller: AgentCaller, notebookId: string): Promise<ModelHistoryDto> {
    return callApi<ModelHistoryDto>(this.core, caller, `/portability/models/${notebookId}/history`);
  }

  async listModels(caller: AgentCaller): Promise<ModelListDto['models']> {
    return (await callApi<ModelListDto>(this.core, caller, '/portability/models')).models;
  }

  /** A copy of the model notebook as it stands now, its parameters filled in (#431). */
  async createFromModel(
    caller: AgentCaller,
    input: { notebookId: string; name: string; values: Record<string, unknown> },
  ): Promise<TransferDto> {
    return callApi<TransferDto>(
      this.core,
      caller,
      `/portability/models/${input.notebookId}/notebooks`,
      { method: 'POST', body: { name: input.name, values: input.values } },
    );
  }

  async transfer(caller: AgentCaller, transferId: string): Promise<TransferDto> {
    return callApi<TransferDto>(this.core, caller, `/portability/transfers/${transferId}`);
  }

  async publishModel(
    caller: AgentCaller,
    notebookId: string,
    input: { language: string; acceptLicence: boolean },
  ): Promise<PublicModelDto> {
    return callApi<PublicModelDto>(
      this.core,
      caller,
      `/portability/models/${notebookId}/publication`,
      { method: 'PUT', body: input },
    );
  }

  async withdrawModel(caller: AgentCaller, notebookId: string): Promise<void> {
    await callApi(this.core, caller, `/portability/models/${notebookId}/publication`, {
      method: 'DELETE',
    });
  }

  /** The catalog is read on its public route, as anybody reads it (#360). */
  async searchCommunity(
    caller: AgentCaller,
    query: { text: string; language: string | null; tags: readonly string[] },
  ): Promise<PublicModelDto[]> {
    const params = new URLSearchParams();
    if (query.text) params.set('q', query.text);
    if (query.language) params.set('language', query.language);
    // Every tag asked, once each, which a model answers all of (#651).
    for (const tag of query.tags) params.append('tag', tag);
    const suffix = params.size > 0 ? `?${params.toString()}` : '';
    return (
      await callApi<{ models: PublicModelDto[] }>(this.core, caller, `/public/catalog${suffix}`)
    ).models;
  }

  /** A published model, read whole as it stands now, with what the catalog says of it (#431). */
  async communityContents(caller: AgentCaller, publicId: string): Promise<PublicModelContentsDto> {
    return callApi<PublicModelContentsDto>(
      this.core,
      caller,
      `/public/catalog/${segmentOf(publicId, 'The model')}/contents`,
    );
  }

  /** When and what changed in a published model, never who (#431). */
  async communityHistory(caller: AgentCaller, publicId: string): Promise<PublicModelHistoryDto> {
    return callApi<PublicModelHistoryDto>(
      this.core,
      caller,
      `/public/catalog/${segmentOf(publicId, 'The model')}/history`,
    );
  }

  async createFromCommunity(
    caller: AgentCaller,
    input: { publicId: string; name: string; values: Record<string, unknown> },
  ): Promise<TransferDto> {
    return callApi<TransferDto>(
      this.core,
      caller,
      `/portability/catalog/${segmentOf(input.publicId, 'The model')}/notebooks`,
      { method: 'POST', body: { name: input.name, values: input.values } },
    );
  }

  async beginFileUpload(caller: AgentCaller, input: BeginUploadRequest): Promise<UploadStatusDto> {
    return callApi<UploadStatusDto>(this.core, caller, '/portability/uploads', {
      method: 'POST',
      body: input,
    });
  }

  async fileUploadStatus(caller: AgentCaller, uploadId: string): Promise<UploadStatusDto> {
    return callApi<UploadStatusDto>(this.core, caller, `/portability/uploads/${uploadId}`);
  }

  async finishFileUpload(
    caller: AgentCaller,
    uploadId: string,
  ): Promise<FinishedUploadDto | FinishingUploadDto> {
    return callApi<FinishedUploadDto | FinishingUploadDto>(
      this.core,
      caller,
      `/portability/uploads/${uploadId}/finish`,
      { method: 'POST' },
    );
  }

  async listFileUploads(caller: AgentCaller, notebookId: string | null): Promise<TransferDto[]> {
    const query = notebookId ? `?notebookId=${encodeURIComponent(notebookId)}` : '';
    const listed = await callApi<{ transfers: TransferDto[] }>(
      this.core,
      caller,
      `/portability/uploads${query}`,
    );
    return listed.transfers;
  }

  async discardFileUpload(caller: AgentCaller, uploadId: string): Promise<void> {
    await callApi<unknown>(this.core, caller, `/portability/transfers/${uploadId}`, {
      method: 'DELETE',
    });
  }

  /**
   * The renderer draws as the person the connector acts for because the core
   * hands it the token this request carries, which is the caller's own
   * (RN-PRT-032): the page reads exactly what they read.
   */
  async startPreview(
    caller: AgentCaller,
    input: {
      notebookId: string;
      noteId?: string;
      content?: string;
      folderId?: string;
      part?: string;
      dashboard?: string;
      filters?: Record<string, string | null>;
      cross?: { component: string; key: string };
      locale?: string;
    },
  ): Promise<{ previewId: string }> {
    const { notebookId, ...body } = input;
    return callApi<{ previewId: string }>(
      this.core,
      caller,
      `/portability/notebooks/${notebookId}/previews`,
      { method: 'POST', body },
    );
  }

  async getPreview(caller: AgentCaller, previewId: string): Promise<PreviewDto> {
    return callApi<PreviewDto>(this.core, caller, `/portability/previews/${previewId}`);
  }

  async listFiles(caller: AgentCaller, notebookId: string): Promise<NotebookFileRef[]> {
    const listed = await callApi<FileListDto>(
      this.core,
      caller,
      `/knowledge/notebooks/${notebookId}/files`,
    );
    return listed.files.map(fileRefOf);
  }

  async linkToFile(caller: AgentCaller, notebookId: string, fileId: string): Promise<FileLinkRef> {
    return callApi<FileLinkDto>(
      this.core,
      caller,
      `/knowledge/notebooks/${notebookId}/files/${segmentOf(fileId, 'The file')}/link`,
    );
  }

  async downloadLinked(url: string, maxBytes: number): Promise<Uint8Array> {
    const response = await fetch(url);
    if (!response.ok) {
      throw new GatewayError(
        'UPSTREAM',
        `The file could not be read: its link answered ${response.status}.`,
      );
    }
    const declared = Number(response.headers.get('content-length') ?? '0');
    if (declared > maxBytes) {
      throw new GatewayError(
        'LIMIT_EXCEEDED',
        `The file holds ${declared} bytes, above ${maxBytes}.`,
      );
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) {
      throw new GatewayError(
        'LIMIT_EXCEEDED',
        `The file holds ${bytes.byteLength} bytes, above ${maxBytes}.`,
      );
    }
    return bytes;
  }

  async listTables(caller: AgentCaller, notebookId: string): Promise<NotebookTableDto[]> {
    const listed = await callApi<TableListDto>(
      this.core,
      caller,
      `/knowledge/notebooks/${notebookId}/tables`,
    );
    return listed.tables;
  }

  async createTable(
    caller: AgentCaller,
    notebookId: string,
    input: {
      name: string;
      description: string;
      schema: Record<string, unknown>;
      key: string[] | null;
    },
  ): Promise<NotebookTableDto> {
    return callApi<NotebookTableDto>(
      this.core,
      caller,
      `/knowledge/notebooks/${notebookId}/tables`,
      {
        method: 'POST',
        body: input,
      },
    );
  }

  async alterTable(
    caller: AgentCaller,
    notebookId: string,
    table: string,
    changes: unknown[],
  ): Promise<TableAlteredDto> {
    return callApi<TableAlteredDto>(this.core, caller, tablePath(notebookId, table), {
      method: 'PATCH',
      body: { changes },
    });
  }

  async deleteTable(
    caller: AgentCaller,
    notebookId: string,
    table: string,
  ): Promise<{ rows: number }> {
    return callApi<{ rows: number }>(this.core, caller, tablePath(notebookId, table), {
      method: 'DELETE',
    });
  }

  async queryTable(
    caller: AgentCaller,
    notebookId: string,
    table: string,
    query: Partial<TableQueryRequest>,
  ): Promise<TablePageDto> {
    return callApi<TablePageDto>(this.core, caller, `${tablePath(notebookId, table)}/query`, {
      method: 'POST',
      body: query,
    });
  }

  async insertRows(
    caller: AgentCaller,
    notebookId: string,
    table: string,
    input: { rows: unknown[]; mode: 'insert' | 'upsert' },
  ): Promise<RowsWrittenDto> {
    return callApi<RowsWrittenDto>(this.core, caller, `${tablePath(notebookId, table)}/rows`, {
      method: 'POST',
      body: input,
    });
  }

  async updateRows(
    caller: AgentCaller,
    notebookId: string,
    table: string,
    updates: unknown[],
  ): Promise<RowsWrittenDto> {
    return callApi<RowsWrittenDto>(this.core, caller, `${tablePath(notebookId, table)}/rows`, {
      method: 'PATCH',
      body: { updates },
    });
  }

  async deleteRows(
    caller: AgentCaller,
    notebookId: string,
    table: string,
    targets: unknown[],
  ): Promise<RowsWrittenDto> {
    return callApi<RowsWrittenDto>(
      this.core,
      caller,
      `${tablePath(notebookId, table)}/rows/delete`,
      {
        method: 'POST',
        body: { targets },
      },
    );
  }

  async listDashboards(caller: AgentCaller, notebookId: string): Promise<NotebookDashboardDto[]> {
    const listed = await callApi<DashboardListDto>(
      this.core,
      caller,
      `/knowledge/notebooks/${notebookId}/dashboards`,
    );
    return listed.dashboards;
  }

  async createDashboard(
    caller: AgentCaller,
    notebookId: string,
    input: { name: string; description: string; definition: Record<string, unknown> },
  ): Promise<NotebookDashboardDto> {
    return callApi<NotebookDashboardDto>(
      this.core,
      caller,
      `/knowledge/notebooks/${notebookId}/dashboards`,
      {
        method: 'POST',
        body: input,
      },
    );
  }

  async updateDashboard(
    caller: AgentCaller,
    notebookId: string,
    dashboard: string,
    input: { name?: string; description?: string; definition?: Record<string, unknown> },
  ): Promise<NotebookDashboardDto> {
    return callApi<NotebookDashboardDto>(this.core, caller, dashboardPath(notebookId, dashboard), {
      method: 'PATCH',
      body: input,
    });
  }

  async readDashboard(
    caller: AgentCaller,
    notebookId: string,
    dashboard: string,
    filters: Record<string, string | null>,
    cross: { component: string; key: string } | null = null,
  ): Promise<DashboardDataDto> {
    return callApi<DashboardDataDto>(
      this.core,
      caller,
      `${dashboardPath(notebookId, dashboard)}/data`,
      {
        method: 'POST',
        body: { filters, cross },
      },
    );
  }

  async deleteDashboard(caller: AgentCaller, notebookId: string, dashboard: string): Promise<void> {
    await callApi(this.core, caller, dashboardPath(notebookId, dashboard), { method: 'DELETE' });
  }

  async importTable(
    caller: AgentCaller,
    notebookId: string,
    input: Partial<ImportTableRequest> & { file: string },
  ): Promise<TableImportDto> {
    return callApi<TableImportDto>(
      this.core,
      caller,
      `/knowledge/notebooks/${notebookId}/tables/import`,
      {
        method: 'POST',
        body: input,
      },
    );
  }

  async deleteFile(caller: AgentCaller, notebookId: string, fileId: string): Promise<void> {
    await callApi(this.core, caller, `/knowledge/notebooks/${notebookId}/files/${fileId}`, {
      method: 'DELETE',
    });
  }

  async deleteNote(caller: AgentCaller, notebookId: string, noteId: string): Promise<void> {
    await callApi(this.core, caller, `/knowledge/notebooks/${notebookId}/notes/${noteId}`, {
      method: 'DELETE',
    });
  }

  async setArchived(
    caller: AgentCaller,
    input: { notebookId: string; noteId: string; archived: boolean },
  ): Promise<NoteListing> {
    const action = input.archived ? 'archive' : 'unarchive';
    return listingOf(
      await callApi<NoteSummaryDto>(
        this.core,
        caller,
        `/knowledge/notebooks/${input.notebookId}/notes/${input.noteId}/${action}`,
        { method: 'POST' },
      ),
    );
  }

  async contextRevisions(
    caller: AgentCaller,
    notebookId: string,
  ): Promise<{ guidance: string | null; structure: string; style: NotebookStyle }> {
    const detail = await callApi<{
      guidance: { revision: { versionId: string } } | null;
      structureRevision: string;
      style?: unknown;
    }>(this.core, caller, `/knowledge/notebooks/${notebookId}`);
    return {
      guidance: detail.guidance?.revision.versionId ?? null,
      structure: detail.structureRevision,
      style: notebookStyleOf(detail.style),
    };
  }

  async setStyle(
    caller: AgentCaller,
    notebookId: string,
    style: NotebookStylePatch,
  ): Promise<NotebookStyle> {
    const answered = await callApi<{ style: unknown }>(
      this.core,
      caller,
      `/knowledge/notebooks/${notebookId}/style`,
      { method: 'PATCH', body: style },
    );
    return notebookStyleOf(answered.style);
  }

  async setTags(
    caller: AgentCaller,
    notebookId: string,
    tags: readonly string[],
  ): Promise<string[]> {
    const answered = await callApi<{ tags: string[] }>(
      this.core,
      caller,
      `/knowledge/notebooks/${notebookId}/tags`,
      { method: 'PUT', body: { tags } },
    );
    return answered.tags;
  }

  async notebookContext(caller: AgentCaller, notebookId: string): Promise<string> {
    const token = (caller as TokenCarrier).bearerToken;
    const response = await fetch(`${this.core.origin}/knowledge/notebooks/${notebookId}/context`, {
      headers: {
        ...this.core.headers,
        ...headersFor(token, false, caller.workSession, caller.agentProfile),
      },
    });
    if (!response.ok) {
      const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      throw new GatewayError(
        String(payload['code'] ?? 'INTERNAL'),
        String(payload['message'] ?? 'Notebook not found'),
      );
    }
    return response.text();
  }

  async template(
    caller: AgentCaller,
    notebookId: string,
    folderId: string,
  ): Promise<{ content: string; folderName: string; revision: string } | null> {
    // The route answers `{ content: null }` for a folder with no Template, and
    // the whole Template with its revision otherwise. Written as that union, so
    // a revision missing from the answer is a type error here rather than an
    // empty string an agent echoes back into a write that conflicts.
    const found = await callApi<
      { content: null } | { content: string; folderName: string; revision: { versionId: string } }
    >(this.core, caller, `/knowledge/notebooks/${notebookId}/folders/${folderId}/template`);
    return found.content === null
      ? null
      : {
          content: found.content,
          folderName: found.folderName,
          revision: found.revision.versionId,
        };
  }

  /**
   * The index, in pages (RN-AGT-031). The route answers every note with its
   * size, instant and authorship, which the interface uses; an agent receives
   * the four fields of an index, one page at a time, in the defined order —
   * which across folders is the order of the tree, read from the notebook.
   */
  async recentNotes(
    caller: AgentCaller,
    notebookId: string,
  ): Promise<
    Array<{
      noteId: string;
      name: string | null;
      updatedAt: string;
      staleContext?: readonly string[];
      archived?: true;
    }>
  > {
    const notes = await callApi<
      Array<{
        noteId: string;
        name: string | null;
        updatedAt: string;
        staleContext?: string[];
        archived?: unknown;
      }>
    >(this.core, caller, `/knowledge/notebooks/${notebookId}/notes`);
    return notes
      .map(({ noteId, name, updatedAt, staleContext, archived }) => ({
        noteId,
        name,
        updatedAt,
        ...(staleContext && staleContext.length > 0 ? { staleContext } : {}),
        ...(archived ? { archived: true as const } : {}),
      }))
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }

  async listNotes(
    caller: AgentCaller,
    input: { notebookId: string; folderId?: string; limit?: number; cursor?: string },
  ): Promise<NotePage> {
    const query = input.folderId ? `?folderId=${encodeURIComponent(input.folderId)}` : '';
    const [notes, detail] = await Promise.all([
      callApi<NoteSummaryDto[]>(
        this.core,
        caller,
        `/knowledge/notebooks/${input.notebookId}/notes${query}`,
      ),
      // The notebook, for the order of its folders and how each orders its
      // notes (RN-KNW-056), which a page of one folder needs as much as a page
      // of all of them.
      callApi<{ folders: Array<{ folderId: string; noteOrder?: string }> }>(
        this.core,
        caller,
        `/knowledge/notebooks/${input.notebookId}`,
      ),
    ]);
    return pageOf(
      notes.map(listingOf),
      detail.folders.map((folder) => ({
        folderId: folder.folderId,
        noteOrder: noteOrderOf(folder.noteOrder),
      })),
      { limit: input.limit, cursor: input.cursor },
    );
  }

  /**
   * The note, where it lives and where its links go (RN-AGT-033, RN-AGT-034).
   * The links come from Discovery in the same breath, so an agent sees that a
   * target reaches two notes the moment it reads the note, with no further call.
   */
  async readNote(caller: AgentCaller, notebookId: string, noteId: string): Promise<NoteContent> {
    const [note, found] = await Promise.all([
      this.noteOf(caller, notebookId, noteId),
      callApi<NoteLinksDto>(
        this.core,
        caller,
        `/discovery/notebooks/${notebookId}/notes/${noteId}/links`,
      ),
    ]);
    return {
      ...note,
      links: found.links.map((link) => ({
        target: link.target,
        resolvedBy: link.by ?? (link.kind === 'attachment' ? 'attachment' : 'pending'),
        notes: link.notes.map((each) => ({
          noteId: each.noteId,
          name: each.name === '' ? null : each.name,
          folder: each.folderTrail,
          ...(each.archived ? { archived: true as const } : {}),
        })),
        // Whether the notebook keeps the dashboard is Knowledge's answer, which
        // the tool asks once it knows a link names one (§5.10, #721).
        ...(link.dashboard === undefined ? {} : { dashboard: link.dashboard }),
      })),
    };
  }

  /**
   * The note alone, which is what a write answers: the links of a note just
   * written are not projected yet, and answering them would answer the ones
   * from before the write.
   */
  private async noteOf(
    caller: AgentCaller,
    notebookId: string,
    noteId: string,
  ): Promise<NoteContent> {
    const note = await callApi<{
      noteId: string;
      name: string | null;
      folderId: string;
      folderTrail?: string[];
      position: string;
      content: string;
      revision: { versionId: string };
      updatedAt: string;
    }>(this.core, caller, `/knowledge/notebooks/${notebookId}/notes/${noteId}`);
    return {
      noteId: note.noteId,
      name: note.name,
      folderId: note.folderId,
      position: note.position,
      ...(note.folderTrail ? { folder: note.folderTrail } : {}),
      content: note.content,
      revision: note.revision.versionId,
      updatedAt: note.updatedAt,
    };
  }

  async createNote(
    caller: AgentCaller,
    input: {
      notebookId: string;
      folderId: string;
      content: string;
      afterNoteId?: string;
      context?: NoteContextRevisions;
    },
  ): Promise<NoteContent> {
    const created = await callApi<NoteSummaryDto>(
      this.core,
      caller,
      `/knowledge/notebooks/${input.notebookId}/notes`,
      {
        method: 'POST',
        body: {
          folderId: input.folderId,
          content: input.content,
          afterNoteId: input.afterNoteId ?? null,
          ...(input.context ? { context: input.context } : {}),
        },
      },
    );
    // The note is read back, which is where its links are; what the write said
    // of its context is the write's alone, and travels with it (RN-KNW-061).
    return withContext(
      await this.noteOf(caller, input.notebookId, created.noteId),
      created.contextChanged,
    );
  }

  async reorderNote(
    caller: AgentCaller,
    input: { notebookId: string; noteId: string; afterNoteId: string | null },
  ): Promise<NoteListing[]> {
    const moved = await callApi<NoteSummaryDto>(
      this.core,
      caller,
      `/knowledge/notebooks/${input.notebookId}/notes/${input.noteId}/reorder`,
      { method: 'POST', body: { afterNoteId: input.afterNoteId } },
    );
    // Every sibling, not a page of them: the answer is the whole folder in
    // its new order.
    const siblings = (
      await callApi<NoteSummaryDto[]>(
        this.core,
        caller,
        `/knowledge/notebooks/${input.notebookId}/notes?folderId=${encodeURIComponent(moved.folderId)}`,
      )
    ).map(listingOf);
    return inDefinedOrder(siblings, (note) => note.noteId, listingOf(moved));
  }

  async moveNote(
    caller: AgentCaller,
    input: {
      notebookId: string;
      noteId: string;
      folderId: string;
      afterNoteId?: string;
      context?: NoteContextRevisions;
    },
  ): Promise<MovedNote> {
    const written = await callApi<NoteSummaryDto>(
      this.core,
      caller,
      `/knowledge/notebooks/${input.notebookId}/notes/${input.noteId}/move`,
      {
        method: 'POST',
        body: {
          toFolderId: input.folderId,
          afterNoteId: input.afterNoteId ?? null,
          ...(input.context ? { context: input.context } : {}),
        },
      },
    );
    // An archived note is not read back: its content is not given to an agent
    // (RN-KNW-121), and what the write answered says where it is.
    if (written.archived) {
      return {
        ...listingOf(written),
        updatedAt: written.updatedAt,
        ...(written.contextChanged ? { contextChanged: written.contextChanged } : {}),
      };
    }
    // Read back from the note itself, which says the folder by its names as
    // well; the listing of a folder converges after the write.
    const note = await this.noteOf(caller, input.notebookId, input.noteId);
    return {
      noteId: note.noteId,
      name: note.name,
      folderId: note.folderId ?? input.folderId,
      ...(note.folder ? { folder: note.folder } : {}),
      position: note.position ?? '',
      revision: note.revision,
      updatedAt: note.updatedAt,
      ...(written.contextChanged ? { contextChanged: written.contextChanged } : {}),
    };
  }

  async updateNote(
    caller: AgentCaller,
    input: {
      notebookId: string;
      noteId: string;
      content: string;
      baseRevision: string;
      message?: string | null;
      context?: NoteContextRevisions;
    },
  ): Promise<NoteContent> {
    const written = await callApi<NoteSummaryDto>(
      this.core,
      caller,
      `/knowledge/notebooks/${input.notebookId}/notes/${input.noteId}`,
      {
        method: 'PUT',
        body: {
          content: input.content,
          baseRevision: input.baseRevision,
          // Only when there is one: an empty line is no line, and the entry
          // is written without it (RN-AUD-012).
          ...(input.message ? { message: input.message } : {}),
          ...(input.context ? { context: input.context } : {}),
        },
      },
    );
    return withContext(
      await this.noteOf(caller, input.notebookId, input.noteId),
      written.contextChanged,
    );
  }

  async searchNotes(caller: AgentCaller, notebookId: string, query: string): Promise<SearchHit[]> {
    const found = await callApi<SearchResultDto>(
      this.core,
      caller,
      `/discovery/notebooks/${notebookId}/search`,
      { method: 'POST', body: { query } },
    );
    return found.hits.map((hit) => ({
      noteId: hit.note.noteId,
      name: hit.note.name,
      folderId: hit.note.folderId,
      section: hit.section,
      excerpt: hit.excerpt,
      score: hit.score,
    }));
  }
}

export class HttpDiscoveryGateway implements DiscoveryGateway {
  private readonly core: CoreEndpoint;

  constructor(origin: string, headers: Readonly<Record<string, string>> = {}) {
    this.core = { origin, headers };
  }

  async recordActivity(
    caller: AgentCaller,
    notebookId: string,
    activity: AgentActivity,
  ): Promise<void> {
    await callApi<void>(this.core, caller, `/discovery/notebooks/${notebookId}/activity`, {
      method: 'POST',
      body: activity,
    });
  }

  async relatedNotes(
    caller: AgentCaller,
    input: { notebookId: string; noteId: string; depth?: number },
  ): Promise<RelatedNode> {
    const depth = input.depth ? `?depth=${input.depth}` : '';
    const tree = await callApi<GraphNodeDto>(
      this.core,
      caller,
      `/discovery/notebooks/${input.notebookId}/notes/${input.noteId}/graph${depth}`,
    );
    return relatedNodeOf(tree);
  }

  async backlinks(
    caller: AgentCaller,
    notebookId: string,
    noteId: string,
  ): Promise<NoteReference[]> {
    const found = await callApi<BacklinksDto>(
      this.core,
      caller,
      `/discovery/notebooks/${notebookId}/notes/${noteId}/backlinks`,
    );
    return found.backlinks.map(referenceOf);
  }

  /**
   * The pending links of the notebook and the names it answers to, read side
   * by side: a target that almost reaches one of those names looks broken,
   * and the rule of "almost" is the one the contracts publish (#217).
   */
  async checkNotebook(caller: AgentCaller, notebookId: string): Promise<NotebookCheck> {
    const [health, names] = await Promise.all([
      callApi<NotebookHealthDto>(this.core, caller, `/discovery/notebooks/${notebookId}/health`),
      callApi<NotebookNamesDto>(this.core, caller, `/discovery/notebooks/${notebookId}/names`),
    ]);
    const candidates: LinkCandidate[] = [
      ...names.notes.flatMap((note) =>
        // What an archived note says of itself stays in it: its name alone.
        [note.name, ...(note.archived ? [] : note.aliases)].map((name) => ({
          name,
          kind: 'note' as const,
          noteId: note.noteId,
        })),
      ),
      ...names.attachments.map((name) => ({ name, kind: 'file' as const })),
    ];
    const byTarget = new Map<string, NoteReference[]>();
    const dashboards = new Map<string, string>();
    for (const link of health.pendingLinks) {
      const from = byTarget.get(link.targetName) ?? [];
      if (!from.some((note) => note.noteId === link.fromNote.noteId)) {
        from.push(referenceOf(link.fromNote));
      }
      byTarget.set(link.targetName, from);
      if (link.dashboard !== undefined) dashboards.set(link.targetName, link.dashboard);
    }
    return {
      pending: [...byTarget].map(([target, from]) => {
        const meant = likelyMeant(target, candidates);
        const dashboard = dashboards.get(target);
        return {
          target,
          // The dashboard it names, which the tool sets apart once it knows
          // the notebook's dashboards (§5.10, #721).
          ...(dashboard === undefined ? {} : { dashboard }),
          from,
          likelyMeant: meant
            ? { name: meant.name, kind: meant.kind, noteId: meant.noteId ?? null }
            : null,
        };
      }),
      orphans: health.orphans.map(referenceOf),
      unshownFiles: health.unshownFiles ?? [],
    };
  }
}

export class HttpAuditGateway implements AuditGateway {
  private readonly core: CoreEndpoint;

  constructor(origin: string, headers: Readonly<Record<string, string>> = {}) {
    this.core = { origin, headers };
  }

  async noteHistory(
    caller: AgentCaller,
    notebookId: string,
    noteId: string,
  ): Promise<HistoryEntry[]> {
    const history = await callApi<{
      entries: Array<{
        occurredAt: string;
        type: string;
        authorship: {
          userId: string;
          agent: { clientId: string; clientName: string } | null;
          agentProfile?: string;
        };
        contentRef: { versionId: string } | null;
        message: string | null;
        session?: string | null;
      }>;
    }>(this.core, caller, `/audit/notebooks/${notebookId}/notes/${noteId}/history`);

    return history.entries.map((entry) => ({
      occurredAt: entry.occurredAt,
      type: entry.type,
      userId: entry.authorship.userId,
      agentName: entry.authorship.agent?.clientName ?? null,
      agentClientId: entry.authorship.agent?.clientId ?? null,
      agentProfile: entry.authorship.agentProfile ?? null,
      revision: entry.contentRef?.versionId ?? null,
      message: entry.message ?? null,
      session: entry.session ?? null,
    }));
  }

  async activity(caller: AgentCaller, notebookId: string, from: string): Promise<ActivityEntry[]> {
    const activity = await callApi<{
      entries: Array<{
        occurredAt: string;
        type: string;
        subject: string;
        subjectId: string;
        authorship: { workSession?: string };
        payload?: Record<string, unknown> | null;
      }>;
    }>(
      this.core,
      caller,
      `/audit/notebooks/${notebookId}/activity?from=${encodeURIComponent(from)}`,
    );
    return activity.entries.map((entry) => ({
      occurredAt: entry.occurredAt,
      type: entry.type,
      subject: entry.subject,
      subjectId: entry.subjectId,
      workSession: entry.authorship.workSession ?? null,
      ...profileOf(entry.payload),
    }));
  }

  async revisionAt(
    caller: AgentCaller,
    input: { notebookId: string; noteId: string; asOf: string },
  ): Promise<NoteContent> {
    const revision = await callApi<{
      noteId: string;
      occurredAt: string;
      contentRef: { versionId: string };
      content: string;
    }>(
      this.core,
      caller,
      `/audit/notebooks/${input.notebookId}/notes/${input.noteId}/revisions?asOf=${encodeURIComponent(input.asOf)}`,
    );
    return {
      noteId: revision.noteId,
      // A revision answers content, not identity: what the note is called now
      // is what its current content says, and this is an older one.
      name: null,
      content: revision.content,
      revision: revision.contentRef.versionId,
      updatedAt: revision.occurredAt,
    };
  }
}

/** A file as the API answers it, as the connector says it. */
function fileRefOf(file: NotebookFileDto): NotebookFileRef {
  return {
    fileId: file.fileId,
    name: file.name,
    description: file.description,
    mimeType: file.mimeType,
    tags: file.tags,
    path: file.path,
    bytes: file.bytes,
    sha256: file.sha256,
  };
}

/**
 * The Work sessions (#577). None of these calls runs in a session: the
 * session is the path, and the core refuses its own routes the header.
 */
export class HttpWorkGateway implements WorkGateway {
  private readonly core: CoreEndpoint;

  constructor(origin: string, headers: Readonly<Record<string, string>> = {}) {
    this.core = { origin, headers };
  }

  private outside(caller: AgentCaller): AgentCaller {
    return {
      userId: caller.userId,
      email: caller.email,
      subscriptionId: caller.subscriptionId,
      bearerToken: (caller as TokenCarrier).bearerToken,
    } as TokenCarrier;
  }

  begin(caller: AgentCaller, intent: WorkIntentRequest): Promise<WorkSessionDto> {
    return callApi(this.core, this.outside(caller), '/knowledge/work-sessions', {
      method: 'POST',
      body: intent,
    });
  }

  addIntent(
    caller: AgentCaller,
    sessionId: string,
    intent: WorkIntentRequest,
  ): Promise<WorkSessionDto> {
    return callApi(this.core, this.outside(caller), `${sessionPath(sessionId)}/intents`, {
      method: 'POST',
      body: intent,
    });
  }

  record(
    caller: AgentCaller,
    sessionId: string,
    call: WorkCallRequest,
  ): Promise<{ sessionId: string; intent: number | null; profile?: string | null }> {
    return callApi(this.core, this.outside(caller), `${sessionPath(sessionId)}/calls`, {
      method: 'POST',
      body: call,
    });
  }

  finish(caller: AgentCaller, sessionId: string, body: WorkFinishRequest): Promise<WorkSessionDto> {
    return callApi(this.core, this.outside(caller), `${sessionPath(sessionId)}/finish`, {
      method: 'POST',
      body,
    });
  }
}

function sessionPath(sessionId: string): string {
  return `/knowledge/work-sessions/${segmentOf(sessionId, 'The work session')}`;
}

/** The profile an event of an agent profile names in its payload, and whether it created it (#592). */
function profileOf(
  payload: Record<string, unknown> | null | undefined,
): Pick<ActivityEntry, 'profile' | 'created'> {
  const profile = payload?.['profile'];
  if (typeof profile !== 'string') return {};
  return payload?.['created'] === true ? { profile, created: true } : { profile };
}
