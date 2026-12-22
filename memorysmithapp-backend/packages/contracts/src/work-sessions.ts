/**
 * Work sessions (#577): the plan an agent declares before it writes, and the
 * one table of kinds the connector, the core and the interface all read.
 *
 * A session holds one or more intents. Each intent is a kind from the fixed
 * list below, and each kind brings its mandatory reads and the operations it
 * releases. The server runs a write only when an intent of the session
 * releases it and that intent's reads are done (RN-AGT-075, RN-KNW-100).
 */

import { z } from 'zod';

/** The kinds of work an intent declares, derived from the skills of the connector. */
export const WORK_KINDS = [
  'design-notebook',
  'write-notes',
  'keep-files',
  'keep-tables',
  'build-dashboards',
  'derive-model',
] as const;
export type WorkKind = (typeof WORK_KINDS)[number];

/** How a session ended: the agent's own account, and abandoned when it never said. */
export const WORK_RESULTS = ['done', 'partial', 'given-up'] as const;
export type WorkResult = (typeof WORK_RESULTS)[number];

/** Where a session stands: open, closed by the agent, or abandoned once it went quiet. */
export const WORK_STATUSES = ['open', 'closed', 'abandoned'] as const;
export type WorkStatus = (typeof WORK_STATUSES)[number];

/** An open session with no call for this long is abandoned. */
export const WORK_SESSION_IDLE_MS = 2 * 60 * 60 * 1000;
/** The open sessions one person may hold at once. */
export const WORK_SESSION_OPEN_LIMIT = 3;
/** The intents one session may hold. */
export const WORK_SESSION_INTENT_LIMIT = 12;
/** The notebooks one intent may name. */
export const WORK_INTENT_NOTEBOOK_LIMIT = 10;
/** The longest description of an intent, and summary of a session. */
export const WORK_TEXT_MAX = 2000;

/** One step of a kind: a read, or one of the operations that do the work. */
export interface WorkStepSpec {
  readonly id: string;
  /** What the step is, as the session shows it. */
  readonly does: string;
  /**
   * The read it takes: the kind's skill, the context of each notebook it
   * touches, or the agent profile the intent works as (#586).
   */
  readonly read?: 'skill' | 'context' | 'profile';
  /** The operations any one of which does it. */
  readonly tools?: readonly string[];
}

export interface WorkKindSpec {
  readonly kind: WorkKind;
  /** What the kind is for, in a line. */
  readonly summary: string;
  /** The skill read before anything of the kind is written, when it has one. */
  readonly skill: string | null;
  /** Whether an intent of the kind may name no notebook, because it creates one. */
  readonly createsNotebook: boolean;
  /** Every write tool an intent of the kind releases. */
  readonly releases: readonly string[];
  /** Its steps, in order; a session closed with one still open is partial. */
  readonly steps: readonly WorkStepSpec[];
}

const NOTE_TOOLS = ['create_note', 'update_note', 'move_note'] as const;
/** What sets a note aside and brings it back (#740). */
const ARCHIVE_TOOLS = ['archive_note', 'unarchive_note'] as const;

/** The table of kinds (#577). */
export const WORK_KIND_SPECS: Readonly<Record<WorkKind, WorkKindSpec>> = {
  'design-notebook': {
    kind: 'design-notebook',
    summary:
      'Create a notebook, or reshape one: its name, tags, Guidance, folders, Templates and style.',
    skill: 'design-notebook',
    createsNotebook: true,
    releases: [
      'create_notebook',
      'create_notebook_from_model',
      'create_notebook_from_community_model',
      'update_notebook',
      'delete_notebook',
      'set_guidance',
      'delete_guidance',
      'create_folder',
      'update_folder',
      'reorder_folder',
      'delete_folder',
      'set_note_order',
      'set_style',
      // The notebook's own tags (#601).
      'set_tags',
      'set_template',
      'delete_template',
      // The roles the notebook declares for its assistant (#586).
      'set_agent_profile',
      'delete_agent_profile',
    ],
    steps: [
      { id: 'read-skill', does: 'Read the skill design-notebook', read: 'skill' },
      { id: 'read-context', does: 'Read the context of each notebook', read: 'context' },
    ],
  },
  'write-notes': {
    kind: 'write-notes',
    summary: 'Write, change, move, order, archive or delete notes.',
    // The notation a note is written in is the skill's, and a note written
    // without it is where unnamed notes and malformed blocks come from (#659).
    skill: 'write-notes',
    createsNotebook: false,
    releases: [...NOTE_TOOLS, 'reorder_note', ...ARCHIVE_TOOLS, 'delete_note', 'next_number'],
    steps: [
      { id: 'read-skill', does: 'Read the skill write-notes', read: 'skill' },
      { id: 'read-context', does: 'Read the context of each notebook', read: 'context' },
      {
        id: 'write',
        does: 'Write the notes',
        tools: [...NOTE_TOOLS, 'reorder_note', ...ARCHIVE_TOOLS, 'delete_note'],
      },
    ],
  },
  'keep-files': {
    kind: 'keep-files',
    summary: 'Keep a file in a notebook, and the note that references it.',
    skill: 'keep-files',
    createsNotebook: false,
    releases: [
      'keep_file',
      'begin_file_upload',
      'finish_file_upload',
      'discard_file_upload',
      'delete_file',
      'create_note',
      'update_note',
    ],
    steps: [
      { id: 'read-skill', does: 'Read the skill keep-files', read: 'skill' },
      { id: 'read-context', does: 'Read the context of each notebook', read: 'context' },
      { id: 'upload', does: 'Upload the file', tools: ['keep_file', 'begin_file_upload'] },
      { id: 'finish', does: 'Finish the upload', tools: ['keep_file', 'finish_file_upload'] },
      {
        id: 'reference',
        does: 'Write the note that references the file',
        tools: ['create_note', 'update_note'],
      },
    ],
  },
  'keep-tables': {
    kind: 'keep-tables',
    summary: 'Create, change or fill the Tables of a notebook.',
    skill: 'keep-tables',
    createsNotebook: false,
    releases: [
      'create_table',
      'alter_table',
      'delete_table',
      'insert_rows',
      'import_table',
      'update_rows',
      'delete_rows',
    ],
    steps: [
      { id: 'read-skill', does: 'Read the skill keep-tables', read: 'skill' },
      { id: 'read-context', does: 'Read the context of each notebook', read: 'context' },
      {
        id: 'write',
        does: 'Write the tables',
        tools: [
          'create_table',
          'alter_table',
          'delete_table',
          'insert_rows',
          'import_table',
          'update_rows',
          'delete_rows',
        ],
      },
    ],
  },
  'build-dashboards': {
    kind: 'build-dashboards',
    summary: 'Build, change or delete a dashboard over the tables of a notebook.',
    skill: 'build-dashboards',
    createsNotebook: false,
    releases: ['create_dashboard', 'update_dashboard', 'delete_dashboard'],
    steps: [
      { id: 'read-skill', does: 'Read the skill build-dashboards', read: 'skill' },
      { id: 'read-context', does: 'Read the context of each notebook', read: 'context' },
      {
        id: 'write',
        does: 'Write the dashboard',
        tools: ['create_dashboard', 'update_dashboard', 'delete_dashboard'],
      },
    ],
  },
  'derive-model': {
    kind: 'derive-model',
    summary: 'Declare a notebook a model, publish it to the community, or withdraw it.',
    skill: 'derive-model',
    createsNotebook: false,
    releases: ['declare_model', 'publish_model', 'withdraw_model'],
    steps: [
      { id: 'read-skill', does: 'Read the skill derive-model', read: 'skill' },
      { id: 'read-context', does: 'Read the context of each notebook', read: 'context' },
      {
        id: 'write',
        does: 'Declare, publish or withdraw the model',
        tools: ['declare_model', 'publish_model', 'withdraw_model'],
      },
    ],
  },
};

/** The writes of a note, which also take the Template of the folder written in. */
export const WORK_NOTE_WRITES: readonly string[] = NOTE_TOOLS;

/**
 * The tools whose `notebook` names where the work comes from, not where it
 * lands, and the ones that name no notebook at all: they match an intent
 * whatever notebooks it names.
 */
export const WORK_NOTEBOOKLESS: readonly string[] = [
  'create_notebook',
  'create_notebook_from_model',
  'create_notebook_from_community_model',
  'finish_file_upload',
  'discard_file_upload',
];

/**
 * The header the connector sends a write in, naming the Work session it was
 * made in. It is never the subscription, which comes from the token alone
 * (INV-02): the core checks the session is this person's, open, and in the
 * subscription the token names, then records it in the write's authorship.
 */
export const WORK_SESSION_HEADER = 'x-memorysmith-work-session';

/**
 * The header beside it naming the agent profile the write was made as (#586):
 * the profile of the intent the gate matched. The core records it in the
 * write's authorship only when an intent of that session works as it.
 */
export const WORK_PROFILE_HEADER = 'x-memorysmith-agent-profile';

/** The reads a session records: the tool, and the read it counts as. */
export const WORK_READ_TOOLS: readonly string[] = [
  'get_skill',
  'get_notebook_context',
  'get_template',
  'get_agent_profile',
];

/**
 * The step an intent that works as an agent profile takes before any other
 * (#586, RN-KNW-106): reading the profile, whose body is the system prompt of
 * the work. It is added to the steps of the intent's kind, never to the table.
 */
export const WORK_PROFILE_STEP: WorkStepSpec = {
  id: 'read-profile',
  does: 'Read the agent profile the intent works as',
  read: 'profile',
};

// ---- The API ---------------------------------------------------------------

const workTextSchema = z.string().trim().min(1).max(WORK_TEXT_MAX);

export const workIntentRequestSchema = z.object({
  kind: z.enum(WORK_KINDS),
  description: workTextSchema,
  notebooks: z.array(z.string().min(1).max(64)).max(WORK_INTENT_NOTEBOOK_LIMIT).default([]),
  /**
   * The agent profile the intent works as (#586): optional when its notebook
   * declares none, the only one when it declares one, and required when it
   * declares several (RN-KNW-106).
   */
  profile: z.string().trim().min(1).max(40).optional(),
});
export type WorkIntentRequest = z.infer<typeof workIntentRequestSchema>;

/** A call the connector records: the gate before a write, the step after it, or a read. */
export const workCallRequestSchema = z.object({
  phase: z.enum(['check', 'done', 'read']),
  tool: z.string().min(1).max(64),
  notebook: z.string().min(1).max(64).optional(),
  folder: z.string().min(1).max(64).optional(),
  note: z.string().min(1).max(64).optional(),
  /** The skill a `get_skill` read. */
  skill: z.string().min(1).max(64).optional(),
  /**
   * The agent profile a `get_agent_profile` read (#586), or the one a write
   * is made as, which picks its intent when the intents that release it work
   * as different ones (#710, RN-KNW-107).
   */
  profile: z.string().min(1).max(40).optional(),
  /** The intent the gate let a write through by, which the step after it is credited to (#710). */
  intent: z
    .number()
    .int()
    .min(0)
    .max(WORK_SESSION_INTENT_LIMIT - 1)
    .optional(),
  /** The notebook a write created, which joins the intent that created it. */
  createdNotebook: z.string().min(1).max(64).optional(),
});
export type WorkCallRequest = z.infer<typeof workCallRequestSchema>;

export const workFinishRequestSchema = z.object({
  result: z.enum(WORK_RESULTS).default('done'),
  summary: workTextSchema,
});
export type WorkFinishRequest = z.infer<typeof workFinishRequestSchema>;

export interface WorkStepDto {
  readonly id: string;
  readonly does: string;
  readonly done: boolean;
  /** The reads still missing, for a read step that is not done. */
  readonly missing?: readonly string[];
  /** The operations that would do it, for an operation step. */
  readonly tools?: readonly string[];
}

export interface WorkIntentDto {
  readonly kind: WorkKind;
  readonly description: string;
  readonly notebooks: readonly string[];
  /** The agent profile it works as, by the name its notebook declares (#586). */
  readonly profile: string | null;
  readonly releases: readonly string[];
  readonly steps: readonly WorkStepDto[];
  /** The operations it ran, in order, each once however often. */
  readonly ran: readonly string[];
  readonly addedAt: string;
}

export interface WorkSessionDto {
  readonly sessionId: string;
  readonly status: WorkStatus;
  readonly userId: string;
  readonly agent: { readonly clientId: string; readonly clientName: string };
  readonly intents: readonly WorkIntentDto[];
  /** Every read the session recorded. */
  readonly reads: readonly string[];
  readonly startedAt: string;
  readonly lastCallAt: string;
  /** When it ends if nothing calls it: the last call and the idle time. */
  readonly expiresAt: string;
  readonly finishedAt: string | null;
  readonly result: WorkResult | null;
  readonly summary: string | null;
  /** The steps still open, per intent, for a session that did not end done. */
  readonly pending: ReadonlyArray<{
    readonly intent: number;
    readonly kind: WorkKind;
    readonly steps: readonly WorkStepDto[];
  }>;
}

/** What the gate answers when it lets a write through: the intent that releases it. */
export interface WorkCheckDto {
  readonly sessionId: string;
  readonly intent: number;
  /** The agent profile that intent works as, which the write is recorded as (#586). */
  readonly profile: string | null;
}
