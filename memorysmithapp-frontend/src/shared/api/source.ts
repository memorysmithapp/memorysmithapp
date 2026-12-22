// The single source that answers the screens: the product API.
//
// There used to be a second one here, a bundled seed the app fell back to when
// VITE_API_ORIGIN was unset, and it was how the interface was designed before
// the API existed. It is gone on purpose. A fallback that answers with
// different data, silently, is worse than no answer: the screen looks right
// and is showing something else, and every bug found that way is found twice.
//
// So where the API is comes from the configuration the environment publishes
// (shared/config/runtime-config.ts), and a page that cannot read it says so
// before it renders anything.

import type {
  DownloadLinkDto,
  FileLinkDto,
  NotebookFileDto,
  PersonalTagsDto,
  CommunityPersonalTagsDto,
  TimelinePageDto,
  ConnectionDto,
  SubscriptionUsageDto,
  TransferSelection,
  BeginUploadRequest,
  FinishedUploadDto,
  FinishingUploadDto,
  UploadStatusDto,
  TransferDto,
  TransferListDto,
  NotebookStyle,
  NotebookStylePatch,
} from '@memorysmithapp/contracts';
import * as backend from './backend';
import { linkTargetAddress, noteAddress } from './note-address';
import type {
  NoteDetail,
  SearchHit,
  TemplateDetail,
  NotebookStructure,
  NotebookSummary,
} from '../types/api';

/**
 * The structures the screens have already loaded. A wikilink resolves against
 * this instead of asking the API again: the tree it needs is the tree the page
 * is already showing.
 */
const loaded = new Map<string, NotebookStructure>();

/**
 * The spellings each notebook answers to, by target: an alias is read by
 * Discovery and by nothing else (INV-05), so it arrives in a call of its own
 * and is remembered beside the structure.
 *
 * Until it arrives a target no NAME matches reaches nothing, which is exactly
 * what the page drew before this existed — so a slow answer costs a moment of
 * the old behaviour and never a wrong address.
 */
const spellings = new Map<string, Map<string, string[]>>();

/**
 * The files each notebook keeps, by the name a note addresses them with
 * (#166). The extension of a name decides nothing: what a target reaches is
 * decided by what the notebook HOLDS, which is this map, and how it is drawn
 * is decided by its type.
 */
const files = new Map<string, Map<string, NotebookFileDto>>();

export async function getNotebookFiles(notebookId: string): Promise<NotebookFileDto[]> {
  const kept = await backend.getNotebookFiles(notebookId);
  files.set(notebookId, new Map(kept.map((file) => [file.name.normalize('NFC'), file])));
  return kept;
}

/** The file the notebook keeps under that name, or `null` when it keeps none. */
export function fileKept(notebookId: string, name: string): NotebookFileDto | null {
  return files.get(notebookId)?.get(name.normalize('NFC')) ?? null;
}

/** The Tables of a notebook, a page of rows of one, and its deletion (#366). */
export function listTables(notebookId: string): ReturnType<typeof backend.listTables> {
  return backend.listTables(notebookId);
}

export function queryTable(
  ...args: Parameters<typeof backend.queryTable>
): ReturnType<typeof backend.queryTable> {
  return backend.queryTable(...args);
}

export function importTableRows(
  ...args: Parameters<typeof backend.importTableRows>
): ReturnType<typeof backend.importTableRows> {
  return backend.importTableRows(...args);
}

/** The Dashboards of a notebook, what one shows now, and its deletion (#368). */
export function listDashboards(notebookId: string): ReturnType<typeof backend.listDashboards> {
  return backend.listDashboards(notebookId);
}

export function readDashboardData(
  ...args: Parameters<typeof backend.readDashboardData>
): ReturnType<typeof backend.readDashboardData> {
  return backend.readDashboardData(...args);
}

/**
 * A dashboard as a PNG drawn by the server (#368): asked for, and asked again
 * until it is drawn, for at most a minute.
 */
export async function dashboardImage(
  notebookId: string,
  dashboard: string,
  locale: string,
  view: Parameters<typeof backend.startDashboardImage>[3],
): Promise<Blob> {
  const { previewId } = await backend.startDashboardImage(notebookId, dashboard, locale, view);
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const preview = await backend.getPreview(previewId);
    if (preview.status === 'failed') throw new Error(preview.failure ?? 'FAILED');
    if (preview.status === 'ready' && preview.image) {
      const bytes = Uint8Array.from(atob(preview.image.base64), (char) => char.charCodeAt(0));
      return new Blob([bytes], { type: 'image/png' });
    }
  }
  throw new Error('TIMED_OUT');
}

export function linkToFile(notebookId: string, fileId: string): Promise<FileLinkDto> {
  return backend.linkToFile(notebookId, fileId);
}

export function deleteNotebookFile(notebookId: string, fileId: string): Promise<void> {
  return backend.deleteNotebookFile(notebookId, fileId);
}

export async function getNotebookNames(notebookId: string): Promise<number> {
  const notes = await backend.getNotebookNames(notebookId);
  const byAlias = new Map<string, string[]>();
  for (const note of notes) {
    for (const alias of note.aliases) {
      const key = alias.normalize('NFC').trim();
      if (key.length === 0) continue;
      const held = byAlias.get(key) ?? [];
      if (!held.includes(note.noteId)) byAlias.set(key, [...held, note.noteId]);
    }
  }
  spellings.set(notebookId, byAlias);
  return notes.length;
}

/**
 * The notes a target REACHES, which is the question a reading surface has to
 * answer to draw a link: every note whose name matches it, or — only when
 * none does — every note carrying it as an alias (§5.2, steps 7 and 8).
 *
 * The surface used to ask how many notes were NAMED that, which is a different
 * question: a target an alias answered counted zero, so the link was painted
 * as a link to nothing and an embed of it expanded nothing, while clicking it
 * reached the note (#164).
 */
export function notesReaching(notebookId: string, target: string): string[] {
  const wanted = target.normalize('NFC');
  const named = noteIdsNamed(notebookId, wanted);
  if (named.length > 0) return named;
  return spellings.get(notebookId)?.get(wanted) ?? [];
}

export function readUsage(): Promise<SubscriptionUsageDto> {
  return backend.readUsage();
}

export function renameNotebook(notebookId: string, name: string): Promise<void> {
  return backend.renameNotebook(notebookId, name);
}

export function setNotebookTags(notebookId: string, tags: string[]): Promise<string[]> {
  return backend.setNotebookTags(notebookId, tags);
}

export function getAuditTimeline(query: string): Promise<TimelinePageDto> {
  return backend.getAuditTimeline(query);
}

export function listConnections(): Promise<ConnectionDto[]> {
  return backend.listConnections();
}

export function disconnectConnection(connectionId: string): Promise<void> {
  return backend.disconnectConnection(connectionId);
}

export function listPersonalTags(): Promise<PersonalTagsDto[]> {
  return backend.listPersonalTags();
}

export function setPersonalTags(notebookId: string, tags: string[]): Promise<string[]> {
  return backend.setPersonalTags(notebookId, tags);
}

export function listCommunityTags(): Promise<CommunityPersonalTagsDto[]> {
  return backend.listCommunityTags();
}

export function setCommunityTags(publicId: string, tags: string[]): Promise<string[]> {
  return backend.setCommunityTags(publicId, tags);
}

export function deleteNotebook(notebookId: string): Promise<void> {
  return backend.deleteNotebook(notebookId);
}

export function listNotebooks(): Promise<NotebookSummary[]> {
  return backend.listNotebooks();
}

export async function getNotebookStructure(notebookId: string): Promise<NotebookStructure> {
  const structure = await backend.getNotebookStructure(notebookId);
  loaded.set(notebookId, structure);
  return structure;
}

export function getNote(notebookId: string, noteId: string): Promise<NoteDetail> {
  return backend.getNote(notebookId, noteId);
}

export function getTemplate(notebookId: string, folderId: string): Promise<TemplateDetail | null> {
  return backend.getTemplate(notebookId, folderId);
}

/**
 * The address of the one note a target names, or `null` when none or several
 * do. A reading surface resolves a wikilink with `wikilinkUrl`, which tells
 * the three cases apart; this is the one-note half of it.
 */
export function resolveNoteUrl(notebookId: string, target: string): string | null {
  const noteId = resolveNoteId(notebookId, target);
  return noteId ? noteAddress(notebookId, noteId) : null;
}

/** The identifier of the one note a target names, which a transclusion expands. */
export function resolveNoteId(notebookId: string, target: string): string | null {
  const reached = notesReaching(notebookId, target);
  return reached.length === 1 ? (reached[0] ?? null) : null;
}

/**
 * Where a wikilink goes: the note when exactly one carries the name, and the
 * address of the TARGET otherwise — several notes, which is the choice, or
 * none, which is pending and still asks (RN-DSC-046, RN-DSC-060).
 *
 * The interface can tell one note from several without asking the server,
 * because the structure it drew the page from already carries every name.
 * What it cannot tell from here is an alias: an alias only ever resolves what
 * no name matched, so a target no name answers is asked of Discovery when it
 * is clicked.
 */
export function wikilinkUrl(notebookId: string, target: string): string | null {
  const reached = notesReaching(notebookId, target);
  if (reached.length === 1) return resolveNoteUrl(notebookId, target);
  return linkTargetAddress(notebookId, target);
}

/** The name of a note of a notebook the page already loaded, or null when it is not known. */
export function loadedNoteName(notebookId: string, noteId: string): string | null {
  const find = (folders: NotebookStructure['folders']): string | null => {
    for (const folder of folders) {
      const name = folder.notes.find((note) => note.id === noteId)?.name ?? find(folder.children);
      if (name) return name;
    }
    return null;
  };
  return find(loaded.get(notebookId)?.folders ?? []);
}

/**
 * The names of the folders from the root down to the one that holds a note, in
 * the structure the page already loaded. It is what tells two notes of one
 * name apart in the choice of a link (RN-DSC-046): two folders may hold one
 * name each, and two subfolders of one name under different parents are told
 * apart by the trail above them.
 */
export function folderTrailOfNote(notebookId: string, noteId: string): string[] {
  return folderOfNote(notebookId, noteId).trail;
}

/**
 * The same walk, answering what the choice of a link actually shows: the trail
 * of names, and the **description of the folder that holds the note**.
 *
 * The trail tells two notes of one name apart, and the description is what
 * says which of the two somebody meant — `Decisões` and `Decisões` under
 * different parents are told apart by the path, and `01 Contexto` is told from
 * `02 Integrações` by what each one is for, which is written on the folder and
 * was being left on the server.
 */
export function folderOfNote(
  notebookId: string,
  noteId: string,
): { trail: string[]; description: string } {
  const walk = (
    nodes: NotebookStructure['folders'],
    above: string[],
  ): { trail: string[]; description: string } | null => {
    for (const node of nodes) {
      const trail = [...above, node.name];
      if (node.notes.some((note) => note.id === noteId)) {
        return { trail, description: node.description };
      }
      const nested = walk(node.children, trail);
      if (nested) return nested;
    }
    return null;
  };
  return walk(loaded.get(notebookId)?.folders ?? [], []) ?? { trail: [], description: '' };
}

/**
 * The notes of the loaded structure that carry that name, by identifier. A
 * name is compared after NFC and folded in no other way (RN-DSC-041).
 */
function noteIdsNamed(notebookId: string, wanted: string): string[] {
  const structure = loaded.get(notebookId);
  if (!structure) return [];
  const found: string[] = [];
  const walk = (nodes: NotebookStructure['folders']): void => {
    for (const node of nodes) {
      for (const note of node.notes) {
        if ((note.name ?? '').normalize('NFC') === wanted) found.push(note.id);
      }
      walk(node.children);
    }
  };
  walk(structure.folders);
  return found;
}

/**
 * Every name a link of this notebook can reach a note by, in the order of the
 * tree, and then the aliases (#300): what the editor offers after `[[`.
 */
export function noteNamesIn(notebookId: string): string[] {
  const names: string[] = [];
  const walk = (nodes: NotebookStructure['folders']): void => {
    for (const node of nodes) {
      for (const note of node.notes) if (note.name) names.push(note.name);
      walk(node.children);
    }
  };
  walk(loaded.get(notebookId)?.folders ?? []);
  return [...names, ...(spellings.get(notebookId)?.keys() ?? [])];
}

/**
 * How many notes of the loaded structure carry that name. One is a link, none
 * is pending, and several is the choice.
 */
export function notesNamed(notebookId: string, target: string): number {
  return noteIdsNamed(notebookId, target.normalize('NFC')).length;
}

/** The whole notebook as a downloadable archive, prepared on demand. */
export function prepareImport() {
  return backend.prepareImport();
}

export function applyImport(
  uploadKey: string,
  name: string,
  selection: TransferSelection | null,
  fileName: string | null = null,
) {
  return backend.applyImport(uploadKey, name, selection, fileName);
}

export function startExport(
  notebookId: string,
  selection: TransferSelection | null = null,
  tables?: Array<{ name: string; rows: boolean }>,
): Promise<TransferDto> {
  return backend.startExport(notebookId, selection, tables);
}

export function listTransfers(): Promise<TransferListDto> {
  return backend.listTransfers();
}

export function getTransfer(transferId: string): Promise<TransferDto> {
  return backend.getTransfer(transferId);
}

export function downloadTransfer(transferId: string): Promise<DownloadLinkDto> {
  return backend.downloadTransfer(transferId);
}

export function importFromExport(transferId: string): Promise<{ uploadKey: string }> {
  return backend.importFromExport(transferId);
}

export function markTransferRead(transferId: string): Promise<void> {
  return backend.markTransferRead(transferId);
}

export function cancelTransfer(transferId: string): Promise<void> {
  return backend.cancelTransfer(transferId);
}

export function deleteTransfer(transferId: string): Promise<void> {
  return backend.deleteTransfer(transferId);
}

export function beginUpload(input: BeginUploadRequest): Promise<UploadStatusDto> {
  return backend.beginUpload(input);
}

export function finishUpload(transferId: string): Promise<FinishedUploadDto | FinishingUploadDto> {
  return backend.finishUpload(transferId);
}

export function listUploads(): Promise<TransferDto[]> {
  return backend.listUploads();
}

export function uploadStatus(transferId: string): Promise<UploadStatusDto> {
  return backend.uploadStatus(transferId);
}

export function linkUpload(transferId: string, notebookId: string): Promise<TransferDto> {
  return backend.linkUpload(transferId, notebookId);
}

export function resolveLinkTarget(notebookId: string, target: string) {
  return backend.resolveLinkTarget(notebookId, target);
}

export function searchNotes(
  notebookId: string,
  query: string,
  k: number,
): Promise<{ hits: SearchHit[]; terms: string[] }> {
  return backend.searchNotebook(notebookId, query, k);
}

/**
 * The three writes the reading surface makes. They are the whole write surface
 * of the UI today, and each carries the revision it is based on: a notebook that
 * sustains auditing does not accept blind overwrite (RN-KNW-034).
 */
export function updateNote(
  notebookId: string,
  noteId: string,
  input: {
    content: string;
    baseRevision: string;
    /** One line about this change, recorded in the trail (RN-AUD-012). */
    message?: string;
    /** The session of the page the write belongs to, which groups the history (RN-AUD-013). */
    session?: string;
  },
  options: { keepalive?: boolean } = {},
): Promise<string> {
  // The version the write produced. Every writer of a Content Slot answers
  // it, so the caller can chain a second write without reloading the note.
  return backend
    .updateNote(notebookId, noteId, input, options)
    .then((note) => note.revision.versionId);
}

export function putGuidance(
  notebookId: string,
  content: string,
  baseRevision: string | null,
  options: { keepalive?: boolean } = {},
): Promise<string> {
  return backend.putGuidance(notebookId, content, baseRevision, options);
}

export function putTemplate(
  notebookId: string,
  folderId: string,
  content: string,
  baseRevision: string | null,
  options: { keepalive?: boolean } = {},
): Promise<string> {
  return backend.putTemplate(notebookId, folderId, content, baseRevision, options);
}

/**
 * The two Content Slots that are not notes are deleted on their own, and their
 * parent stays (RN-KNW-045).
 */
export function setNotebookStyle(
  notebookId: string,
  style: NotebookStylePatch,
): Promise<NotebookStyle> {
  return backend.setNotebookStyle(notebookId, style);
}

export function setNoteOrder(
  notebookId: string,
  folderId: string,
  noteOrder: 'manual' | 'alphabetical',
): Promise<void> {
  return backend.setNoteOrder(notebookId, folderId, noteOrder);
}

export function updateFolder(
  notebookId: string,
  folderId: string,
  change: { name?: string; description?: string },
): Promise<void> {
  return backend.updateFolder(notebookId, folderId, change);
}

/**
 * Who may tick a box: whoever may write in THIS notebook. The effective role is
 * min(subscription role, notebook ceiling), and it is the only thing that
 * decides (INV-13). Never the role in the subscription, which would let an
 * EDITOR demoted in this notebook write here.
 */
export function canWrite(effectiveRole: string): boolean {
  return effectiveRole === 'OWNER' || effectiveRole === 'EDITOR';
}

// Sharing a notebook with a person of another subscription (#256): straight to
// the API, because nothing a screen already holds answers any of it.
export {
  answerShare,
  answerShareIncrease,
  changeShareProfile,
  dismissRevokedShare,
  dismissShareAnswer,
  leaveShare,
  listIncomingShares,
  listNotebookShares,
  listNotifications,
  listOwnShares,
  cancelInvitation,
  listNotebookInvitations,
  listOwnInvitations,
  refuseInvitations,
  resendInvitation,
  revokeShare,
  shareNotebook,
} from './backend';

// The members of the enterprise subscription, to a member of it (#707).
export { listEnterpriseMemberFaces, listEnterpriseMembers } from './backend';

// Notebook models (#353, #354, #359), and a blank notebook beside them: straight
// to the API, as sharing is.
export {
  createFromModel,
  declareModel,
  getModel,
  getModelContents,
  getModelHistory,
  getNotebookHistory,
  listModels,
  createNotebook,
} from './backend';

// The Work sessions of the agents that wrote in a notebook (#577).
export { getNotebookWorkSessions } from './backend';

// What Discovery says of a notebook as a whole: its orphans and pending links
// for its overview (#417), and what each note declares for a folder (#416).
export { getFacetsById, getNoteFacets, getNotebookGraph, getNotebookHealth } from './backend';

// The community catalog (#360): what anybody reads, and what a person signed
// in does with it.
export {
  createFromCatalog,
  getCatalogContents,
  getCatalogHistory,
  getCatalogModel,
  publishModel,
  searchCatalog,
  searchCatalogPage,
  withdrawModel,
} from './backend';

/** The agent profiles of a notebook (#586). */
export function listAgentProfiles(
  notebookId: string,
): ReturnType<typeof backend.listAgentProfiles> {
  return backend.listAgentProfiles(notebookId);
}

export function getAgentProfile(
  notebookId: string,
  name: string,
): ReturnType<typeof backend.getAgentProfile> {
  return backend.getAgentProfile(notebookId, name);
}

export function putAgentProfile(
  notebookId: string,
  name: string,
  input: Parameters<typeof backend.putAgentProfile>[2],
): ReturnType<typeof backend.putAgentProfile> {
  return backend.putAgentProfile(notebookId, name, input);
}

export function deleteAgentProfile(notebookId: string, name: string): Promise<void> {
  return backend.deleteAgentProfile(notebookId, name);
}
