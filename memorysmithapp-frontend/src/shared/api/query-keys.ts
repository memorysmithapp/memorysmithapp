/**
 * Every query key this interface holds, named once (#170).
 *
 * It exists because of a defect that could not fail: a write invalidated
 * `['structure', notebookId]`, which no query in the product holds, and
 * `invalidateQueries` on an unregistered key is a **silent no-op** — nothing
 * warns, nothing throws, and the only symptom is a screen that does not
 * change. A rename landed on the note and left the folder tree, and with it
 * the whole link index, showing the old name until a reload.
 *
 * So a key is a function call here, and a key nobody holds is a compile error
 * rather than a call that quietly does nothing. The second thing it buys is
 * the list itself: what this SPA caches, and therefore what any write has to
 * consider invalidating, is readable in one place for the first time.
 *
 * Adding a query means adding it here. That is the whole convention.
 */

/** The notes of the loaded structure are what decide how a `[[…]]` paints. */
export const queryKeys = {
  /** The catalogue of the account. */
  notebooks: () => ['notebooks'] as const,
  /** The person's own tags on the notebooks they reach (#601). */
  personalTags: () => ['personal-tags'] as const,
  /** The person's own tags on the community models of others (#653). */
  communityTags: () => ['community-tags'] as const,
  auditTimeline: (query: string) => ['audit-timeline', query] as const,
  /** The assistants connected to the person's account (#695). */
  connections: () => ['connections'] as const,

  /**
   * What fills the space of the subscription (#197). Deleting a notebook, a
   * note, a file or an export moves it, so each of those invalidates it.
   */
  subscriptionUsage: () => ['subscription-usage'] as const,

  /**
   * The tree of a notebook: its folders, its notes and their names. It is also
   * the **link index** — `notesReaching` answers out of it — so anything that
   * changes the name of a note invalidates this, or every wikilink in the
   * notebook keeps painting by what the name used to be.
   */
  notebookStructure: (notebookId: string) => ['notebook-structure', notebookId] as const,
  /** The agent profiles a notebook declares, and one of them whole (#586). */
  agentProfiles: (notebookId: string) => ['agent-profiles', notebookId] as const,
  agentProfile: (notebookId: string, name: string) =>
    ['agent-profile', notebookId, name.toLowerCase()] as const,

  /** The aliases of a notebook, which resolve what no name resolves (§5.2, step 8). */
  notebookNames: (notebookId: string) => ['notebook-names', notebookId] as const,

  /** The files a notebook keeps, which a note reaches by name. */
  notebookFiles: (notebookId: string) => ['notebook-files', notebookId] as const,
  notebookTables: (notebookId: string) => ['notebook-tables', notebookId] as const,
  /** The orphans and pending links of a notebook (#417). */
  notebookHealth: (notebookId: string) => ['notebook-health', notebookId] as const,
  /** The graph of a notebook, which its overview counts the links of (#429). */
  notebookGraph: (notebookId: string) => ['notebook-graph', notebookId] as const,
  /** The facets of a notebook, and what each of its notes declares (#416). */
  notebookFacets: (notebookId: string) => ['notebook-facets', notebookId] as const,
  noteFacets: (notebookId: string) => ['note-facets', notebookId] as const,
  tableUses: (notebookId: string) => ['table-uses', notebookId] as const,
  notebookDashboards: (notebookId: string) => ['notebook-dashboards', notebookId] as const,
  dashboardData: (notebookId: string, dashboard: string, query: unknown) =>
    ['dashboard-data', notebookId, dashboard, query] as const,
  tableRows: (notebookId: string, table: string, query: unknown) =>
    ['table-rows', notebookId, table, query] as const,

  /** Which notes show each file, read from Discovery (#307). */
  notebookAttachments: (notebookId: string) => ['notebook-attachments', notebookId] as const,

  notebookSearch: (notebookId: string, query: string) =>
    ['notebook-search', notebookId, query] as const,

  /**
   * One note. `noteId` is nullable because a transclusion builds the key from
   * a target it has not resolved yet, and holds the query disabled until it
   * has: the key is honest about that rather than inventing an empty string.
   */
  note: (notebookId: string, noteId: string | null) => ['note', notebookId, noteId] as const,

  noteHistory: (notebookId: string, noteId: string) =>
    ['note-history', notebookId, noteId] as const,

  /** The Template of one folder. `undefined` while the folder is not resolved. */
  template: (notebookId: string, folderId: string | undefined) =>
    ['template', notebookId, folderId] as const,

  /** What one wikilink target reaches, when the page had to ask the server. */
  linkTarget: (notebookId: string | undefined, target: string | undefined) =>
    ['link-target', notebookId, target] as const,

  /** The short-lived URL of one file of a notebook. */
  fileLink: (notebookId: string, fileId: string | undefined) =>
    ['file-link', notebookId, fileId] as const,

  /** Everything on its way in or out, which is one list for the whole account. */
  transfers: () => ['transfers'] as const,
  /** Every share the owner made, which marks the owner's cards (#256). */
  ownShares: () => ['own-shares'] as const,
  /** The people one notebook is shared with, in its Share dialog. */
  notebookShares: (notebookId: string) => ['notebook-shares', notebookId] as const,
  /** Whom the notebook is offered to by an invitation, and whom the person invited (#741). */
  notebookInvitations: (notebookId: string) => ['notebook-invitations', notebookId] as const,
  ownInvitations: () => ['own-invitations'] as const,
  // Notebook models (#353), read as they stand, with their history (#431).
  models: () => ['models'] as const,
  model: (notebookId: string) => ['model', notebookId] as const,
  modelContents: (notebookId: string) => ['model-contents', notebookId] as const,
  modelHistory: (notebookId: string) => ['model-history', notebookId] as const,
  /** The history of a notebook, on its overview (#446). */
  notebookHistory: (notebookId: string) => ['notebook-history', notebookId] as const,
  notebookWorkSessions: (notebookId: string) => ['notebook-work-sessions', notebookId] as const,
  /** The community catalog (#360): a search, a published model, what it holds and its history. */
  catalog: (text: string, language: string | null) => ['catalog', text, language] as const,
  catalogModel: (publicId: string) => ['catalog-model', publicId] as const,
  catalogContents: (publicId: string) => ['catalog-contents', publicId] as const,
  catalogHistory: (publicId: string) => ['catalog-history', publicId] as const,
  /** The notebooks shared with the person, pending and accepted. */
  incomingShares: () => ['incoming-shares'] as const,
  /** The members of the enterprise subscription, to a member of it (#707). */
  enterpriseMembers: (asked: string) => ['enterprise-members', asked] as const,
  enterpriseMemberFaces: (ids: string) => ['enterprise-member-faces', ids] as const,
  /** What the notifications button lists (RN-ACC-029). */
  notifications: () => ['notifications'] as const,
} as const;

type KeyFactory = (typeof queryKeys)[keyof typeof queryKeys];

/**
 * A key this interface actually holds.
 *
 * It is what every `invalidates` prop takes, so a component cannot be handed a
 * key nobody registered — which is exactly the shape the defect had.
 */
export type InterfaceQueryKey = ReturnType<KeyFactory>;
