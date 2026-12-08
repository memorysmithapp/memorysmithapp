/**
 * The Knowledge domain: aggregates, value objects, domain services and ports.
 * Zero imports of any AWS SDK, and the CI dependency rule is what keeps it
 * that way (INV-03).
 */

export { Notebook } from './notebook/Notebook.js';
export { Folder } from './notebook/Folder.js';
export { FolderTree } from './notebook/FolderTree.js';
export { Note } from './note/Note.js';
export {
  WorkSession,
  isWorkSessionId,
  skillRead,
  contextRead,
  templateRead,
  profileRead,
  type WorkIntentProfile,
  type WorkIntentDeclaration,
  type WorkRules,
  type WorkKindRule,
  type WorkStepRule,
  type WorkSessionSnapshot,
  type WorkIntent,
  type WorkSessionResult,
  type WorkSessionStatus,
  type WorkStepView,
} from './work/WorkSession.js';
export {
  NoteContexts,
  type ContextNotice,
  type ContextPart,
  type NoteContext,
  type NoteContextRecord,
} from './note/NoteContext.js';
export { ContentSlot, type ContentSlotRole } from './content-slot/ContentSlot.js';
export { Guidance } from './content-slot/Guidance.js';
export { Template } from './content-slot/Template.js';
export {
  AgentProfile,
  agentProfileDescription,
  agentProfileName,
} from './content-slot/AgentProfile.js';
export {
  FolderDescription,
  FolderName,
  RemovalPolicy,
  ShortText,
  NotebookName,
  NotebookStyle,
  NOTEBOOK_LIMITS,
} from './values.js';
export { FolderTreePlacement, type Placement } from './services/FolderTreePlacement.js';
export { NotePlacement, type NoteOrder } from './services/NotePlacement.js';
export { NotebookFile } from './file/NotebookFile.js';
export { Table, type TableChange } from './table/Table.js';
export type { Row } from './table/Row.js';
export { presentCell, tableSchema, type Column } from './table/TableSchema.js';
export { presentDefinition } from './dashboard/DashboardDefinition.js';
export type { FileTypes, NoteProjections } from './ports/index.js';
export {
  isSystemTable,
  SYSTEM_NOTES_ID,
  SYSTEM_NOTES_NAME,
  type NoteFacet,
} from './table/SystemTable.js';
export {
  composeNotebookContext,
  type NotebookContextInput,
} from './services/NotebookContextComposer.js';
export { admitWrite, type StorageBudget, type StorageState } from './services/StorageQuota.js';
export {
  EMPTY_NOTEBOOK_USAGE,
  EMPTY_SUBSCRIPTION_USAGE,
  usageChangeOf,
  type NotebookUsageCounters,
  type StorageUsageReader,
  type StorageUsageSnapshot,
  type SubscriptionUsageCounters,
  type UsageChange,
} from './services/StorageUsage.js';
export {
  AuthorizationPolicy,
  type Action,
  type RequestContext,
  type ShareAccess,
  type ShareProfile,
} from './access/AuthorizationPolicy.js';
export type {
  ContentSlotRepository,
  ContentStore,
  EventPublisher,
  FileRepository,
  FileStore,
  TableRepository,
  DashboardRepository,
  FolderNumbers,
  NoteRepository,
  NotebookRepository,
} from './ports/index.js';
