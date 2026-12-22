/**
 * What an import writes a notebook with, outside a request: the ordinary
 * Knowledge use cases, so the quota, the limits and the events of an import
 * are the ones of any other write.
 *
 * The transfer worker builds it for the person who asked for an import, and
 * the job that uploads into the free subscription builds it for the platform
 * (#705). Both resolve the role the writer holds in the subscription as the API
 * resolves it: one who may not write has the import refused on its first write,
 * exactly as they would anywhere else.
 */

import type { SubscriptionContext } from '@memorysmithapp/kernel';
import { ResolveRequestContext } from '@memorysmithapp/svc-access/application/context';
import {
  CreateNotebook,
  DeleteNotebook,
  PutGuidance,
  StyleNotebook,
  TagNotebook,
} from '@memorysmithapp/svc-knowledge/application/notebooks';
import { PutAgentProfile } from '@memorysmithapp/svc-knowledge/application/agent-profiles';
import {
  CreateFolder,
  PutTemplate,
  RestoreFolderNumber,
} from '@memorysmithapp/svc-knowledge/application/folders';
import { ArchiveNote, CreateNote } from '@memorysmithapp/svc-knowledge/application/notes';
import { KeepAssembledFile, KeepFile } from '@memorysmithapp/svc-knowledge/application/files';
import { CreateTable, InsertRows } from '@memorysmithapp/svc-knowledge/application/tables';
import { CreateDashboard } from '@memorysmithapp/svc-knowledge/application/dashboards';
import { buildAccess, buildKnowledge, type Infrastructure } from './composition-root.js';
import { KnowledgeNotebookWriter } from './import-writer.js';

export async function notebookWriterFor(
  infra: Infrastructure,
  context: SubscriptionContext,
): Promise<KnowledgeNotebookWriter> {
  const { scoped, enterprise } = buildAccess(infra, context);
  if (!scoped) throw new Error('unreachable: an import was given a subscription');
  const resolved = await new ResolveRequestContext(scoped.subscriptions, enterprise).execute(
    context,
  );
  if (!resolved.ok) throw new Error(`An import could not be authorised: ${resolved.error.message}`);

  const knowledge = buildKnowledge(infra, context);
  return new KnowledgeNotebookWriter(
    {
      createNotebook: new CreateNotebook(knowledge),
      putGuidance: new PutGuidance(knowledge),
      putAgentProfile: new PutAgentProfile(knowledge),
      styleNotebook: new StyleNotebook(knowledge),
      tagNotebook: new TagNotebook(knowledge),
      createFolder: new CreateFolder(knowledge),
      putTemplate: new PutTemplate(knowledge),
      restoreFolderNumber: new RestoreFolderNumber(knowledge),
      createNote: new CreateNote(knowledge),
      archiveNote: new ArchiveNote(knowledge),
      keepFile: new KeepFile(knowledge),
      keepAssembledFile: new KeepAssembledFile(knowledge),
      createTable: new CreateTable(knowledge),
      insertRows: new InsertRows(knowledge),
      createDashboard: new CreateDashboard(knowledge),
      deleteNotebook: new DeleteNotebook(knowledge),
    },
    resolved.value,
    context.subscriptionId,
    // Where a revision of the past lands, when a history comes back with the
    // notebook (RN-PRT-023).
    knowledge.content,
  );
}
