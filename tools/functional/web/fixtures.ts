/**
 * What every web case starts from: a locale,
 * the words the interface says in it, a notebook of the case's own, and a page
 * already signed in as the owner of the run.
 *
 * The interface has no test identifiers, and it does not need them: a case
 * finds what a person finds, by role, by heading and by the words on the screen,
 * in the locale its project runs in. The words live here, one table per locale,
 * copied from the locale files of the interface.
 */

import { test as base, expect, type Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { apiToken } from '../support/accounts.js';
import { Api } from '../support/api.js';
import { readState, type RunState, type TestAccount } from '../support/state.js';
import { webSession } from '../support/web-session.js';

export type AppLocale = 'en_US' | 'pt_BR';

export interface Words {
  /** The heading of Home, and of the page of the notebooks (#418). */
  readonly home: string;
  readonly notebooks: string;
  /** The BCP 47 tag the case compares names in. */
  readonly locale: string;
  /** The heading of the space of the subscription on Home (#198). */
  readonly space: string;
  /** The ⋯ of a notebook card and what it holds (#199). */
  readonly moreActions: string;
  readonly exportNotebook: string;
  readonly deleteNotebook: string;
  readonly keep: string;
  readonly deleteForGood: string;
  /** The link the row of a finished import carries, which is another text. */
  readonly openImported: string;
  readonly context: string;
  /** The root of a notebook, and its way back to the note last read (#417). */
  readonly overview: string;
  readonly resume: string;
  /** The columns of the notes of a folder, and the way back to its order (#416). */
  readonly columnName: string;
  readonly columnChanged: string;
  readonly folderOrder: string;
  readonly you: string;
  /** The page of the folders, a part of the Context (#227). */
  readonly folders: string;
  readonly guidance: string;
  /** The page of the agent profiles, a part of the Context (#586). */
  readonly agentProfiles: string;
  readonly templates: string;
  readonly graph: string;
  /** The files of a notebook, above the graph (#307). */
  readonly attachments: string;
  readonly tables: string;
  readonly dashboards: string;
  readonly tableData: string;
  readonly tableSchema: string;
  readonly deleteTable: string;
  readonly openNote: string;
  readonly notesInFolder: string;
  readonly notFound: string;
  readonly version: string;
  readonly tryAgain: string;
  /** What the callback says when the provider did not authorize the sign-in (#730). */
  readonly signInDeclined: string;
  /** What the callback says when the provider could not finish the sign-in (#733). */
  readonly signInUnavailable: string;
  readonly deleteSlot: string;
  /** The delete control of a Template, which names what it deletes (#230). */
  readonly deleteTemplate: string;
  readonly deleteSlotForGood: string;
  /** The notebook a new export names, in the dialog that starts one. */
  readonly notebookField: string;
  /** What opens the picker of that notebook, and what returns the row marked (#444). */
  readonly chooseNotebook: string;
  readonly selectChosen: string;
  readonly backFromPicker: string;
  /** What takes the notice of a transfer that ended off the bell (#451). */
  readonly markRead: string;
  /** The action of the Transfers panel that opens the import dialog. */
  readonly importNotebook: string;
  readonly linkToSeveral: string;
  readonly transfers: string;
  /** The three tabs the page filters itself with (#161). */
  readonly filterAll: string;
  readonly filterExports: string;
  readonly filterImports: string;
  readonly download: string;
  readonly spaceUsed: string;
  readonly deleteUntouched: string;
  readonly chooseFile: string;
  readonly notebookName: string;
  /** The one line of the foot that says the import is refused (#161). */
  readonly nameTakenBlock: string;
  /** And the row of the tab that says the whole of it. */
  readonly nameTakenTitle: string;
  /** The tab every refusal is in, which opens only when there is one. */
  readonly tabConflicts: string;
  /** The button of the foot that opens it. */
  /** The foot of an import that refuses, which counts what refuses (#205). */
  readonly inconsistency: string;
  /** The space the kept exports take, as the page says it (#205). */
  readonly ofYourPlan: string;
  /** What Transfers is for, behind the `?` of its heading (#435): its first words. */
  readonly transfersHelp: string;
  /** What the import dialog commits with, which is the verb alone (#160). */
  readonly importAction: string;
  /** The whole notebook, or part of it: the head of the first tab (#161). */
  readonly partOfIt: string;
  /** The notes, as the scope row and the tab of the chooser name them (#161). */
  readonly tabNotes: string;
  readonly newExport: string;
  readonly startExport: string;
  /** The folders and the notes as the summary of an import counts them. */
  readonly willCreateFolders: string;
  /** The gear of the graph, and the × of its panel (#220). */
  readonly openGraphControls: string;
  readonly closeGraphControls: string;
  /** The button of the graph's bar that simulates three agents, on staging (#503). */
  readonly simulateAgents: string;
  readonly stopSimulation: string;
  /** The Tables switch of the gear's Notebook section (#505), and the help under it (#507). */
  readonly graphTables: string;
  readonly graphHelp: string;
  readonly willCreateNotes: RegExp;
  readonly pending: (target: string) => string;
  /** The entry of the user menu that reopens the welcome surface (#167). */
  readonly aboutMenu: string;
  /** The user menu, as a menu is named (#201). */
  readonly accountMenu: string;
  readonly themeDark: string;
  readonly themeLight: string;
  /** Its heading, and the section that carries the address of the connector. */
  readonly aboutHeading: string;
  readonly aboutConnector: string;
  /** The two entries of the user menu that lead to the person (#168). */
  readonly profileMenu: string;
  readonly passwordMenu: string;
  readonly membersMenu: string;
  readonly invitationsMenu: string;
  readonly receiveNoOther: string;
  readonly receivesNoOther: string;
  /** The source of a picture that is drawn here and asks nothing of anybody. */
  readonly initials: string;
  /** What the password screen says before it changes anything. */
  readonly endsOtherSessions: string;
  readonly cancel: string;
  /** Editing a note in place, on the page that draws it (#300). */
  readonly editNote: string;
  readonly readNote: string;
  /** The name of the note, the title field of the editor's frontmatter form. */
  readonly noteTitle: string;
  readonly saveAnyway: string;
  readonly renamedTitle: string;
  readonly keepAlias: string;
  readonly editSession: string;
  readonly historyHeading: string;
  /** The button of the bar that opens the history (#226). */
  readonly historyButton: string;
  /** The action of the bar of a note that opens it on paper (#258). */
  readonly printNote: string;
  /** The button of the print tab that downloads the PDF the server makes (#263). */
  readonly conflict: string;
  /** The (i) beside the order of the notes of a folder, and what it says of each order (#273). */
  readonly noteOrderHint: string;
  readonly noteOrderHintManual: string;
  readonly noteOrderHintAlphabetical: string;
  readonly folderEdit: string;
  readonly folderEditHeading: string;
  readonly folderEditName: string;
  readonly folderEditDescription: string;
  readonly folderEditSave: string;
  readonly folderEditNameTaken: string;
  /** The kind the history gives the move. */
  readonly historyMoved: string;
}

export const WORDS: Record<AppLocale, Words> = {
  en_US: {
    home: 'Home',
    notebooks: 'Notebooks',
    locale: 'en-US',
    space: 'Subscription space',
    moreActions: 'More actions',
    exportNotebook: 'Export notebook',
    deleteNotebook: 'Delete notebook…',
    keep: 'Keep',
    deleteForGood: 'Delete for good',
    openImported: 'Open notebook',
    context: 'Notebook Context',
    overview: 'Overview',
    resume: 'Continue where you left off',
    columnName: 'Name',
    columnChanged: 'Changed',
    folderOrder: 'Folder order',
    you: 'you',
    folders: 'Folders',
    guidance: 'Guidance',
    agentProfiles: 'Agent profiles',
    templates: 'Templates',
    graph: 'Notebook graph',
    attachments: 'Attachments',
    tables: 'Tables',
    dashboards: 'Dashboards',
    tableData: 'Data',
    tableSchema: 'Schema',
    deleteTable: 'Delete table',
    openNote: 'Open note',
    notesInFolder: 'Notes in this folder',
    notFound: 'Not found.',
    version: 'MemorySmith.app',
    tryAgain: 'Try again',
    signInDeclined: 'The sign-in was not authorized at the provider.',
    signInUnavailable: 'The sign-in provider could not finish the sign-in.',
    deleteSlot: 'Delete',
    deleteTemplate: 'Delete the Template',
    deleteSlotForGood: 'Delete for good',
    notebookField: 'Notebook',
    chooseNotebook: 'Choose notebook',
    selectChosen: 'Select',
    backFromPicker: 'Back',
    markRead: 'Mark as read',
    importNotebook: 'Import',
    linkToSeveral: 'This link leads to more than one note',
    transfers: 'Transfers',
    filterAll: 'All',
    filterExports: 'Exports',
    filterImports: 'Imports',
    download: 'Download',
    spaceUsed: 'Space used',
    deleteUntouched: 'is not touched',
    chooseFile: 'Choose a file',
    notebookName: 'Name',
    nameTakenBlock: 'The name is already a notebook of yours',
    nameTakenTitle: 'is already in use',
    tabConflicts: 'Conflicts',
    inconsistency: 'inconsistenc',
    ofYourPlan: 'of your plan',
    transfersHelp: 'Every export and import of your account.',
    importAction: 'Import',
    partOfIt: 'Part of it',
    tabNotes: 'Notes',
    newExport: 'Export',
    startExport: 'Export',
    willCreateFolders: 'folders',
    openGraphControls: 'Open controls',
    simulateAgents: 'Simulate agents',
    stopSimulation: 'Stop simulation',
    graphTables: 'Tables',
    graphHelp: 'What the graph shows',
    closeGraphControls: 'Close controls',
    willCreateNotes: /\d+ notes?\b/,
    pending: (target) => `No note carries the name “${target}” yet.`,
    aboutMenu: 'About',
    accountMenu: 'Account menu',
    themeDark: 'Dark',
    themeLight: 'Light',
    aboutHeading: 'About MemorySmith.app',
    aboutConnector: 'Connecting your AI assistant',
    profileMenu: 'Your profile',
    passwordMenu: 'Change your password',
    membersMenu: 'Members',
    invitationsMenu: 'Invitations',
    receiveNoOther: 'Receive no other invitation',
    receivesNoOther: 'Done. This e-mail receives no other invitation from MemorySmith.',
    initials: 'Your initials',
    endsOtherSessions: 'Changing your password ends every other session',
    cancel: 'Cancel',
    editNote: 'Edit',
    readNote: 'Read',
    noteTitle: 'Title',
    saveAnyway: 'Save anyway',
    renamedTitle: 'The note was renamed',
    keepAlias: 'Keep “{name}” as an alias',
    editSession: 'Edited',
    historyHeading: 'History of this note',
    historyButton: 'History',
    printNote: 'Generate PDF',
    conflict: 'Somebody else wrote this note',
    noteOrderHint: 'What the order of the notes does',
    noteOrderHintManual:
      'The notes keep the position they were given in this folder, by you or by an agent.',
    noteOrderHintAlphabetical:
      'The notes follow their names, numbers by value: Minutes 2 comes before Minutes 10. Each keeps its position, which comes back if the order is set to manual again.',
    folderEdit: 'Edit',
    folderEditHeading: 'Edit the folder',
    folderEditName: 'Name',
    folderEditDescription: 'Description',
    folderEditSave: 'Save',
    folderEditNameTaken: 'already exists at this level',
    historyMoved: 'Moved',
  },
  pt_BR: {
    home: 'Início',
    notebooks: 'Cadernos',
    locale: 'pt-BR',
    space: 'Espaço da assinatura',
    moreActions: 'Mais ações',
    exportNotebook: 'Exportar caderno',
    deleteNotebook: 'Apagar caderno…',
    keep: 'Manter',
    deleteForGood: 'Apagar de vez',
    openImported: 'Abrir o caderno',
    context: 'Contexto do caderno',
    overview: 'Visão geral',
    resume: 'Continuar de onde parei',
    columnName: 'Nome',
    columnChanged: 'Alterada em',
    folderOrder: 'Ordem da pasta',
    you: 'você',
    folders: 'Pastas',
    guidance: 'Orientação',
    agentProfiles: 'Perfis de agente',
    templates: 'Modelos de nota',
    graph: 'Grafo do caderno',
    attachments: 'Anexos',
    tables: 'Tabelas',
    dashboards: 'Painéis',
    tableData: 'Dados',
    tableSchema: 'Schema',
    deleteTable: 'Apagar tabela',
    openNote: 'Abrir nota',
    notesInFolder: 'Notas nesta pasta',
    notFound: 'Não encontrado.',
    version: 'MemorySmith.app',
    tryAgain: 'Tentar de novo',
    signInDeclined: 'A entrada não foi autorizada no provedor.',
    signInUnavailable: 'O provedor de entrada não conseguiu concluir a entrada.',
    deleteSlot: 'Apagar',
    deleteTemplate: 'Apagar o Modelo de nota',
    deleteSlotForGood: 'Apagar de vez',
    notebookField: 'Caderno',
    chooseNotebook: 'Escolher caderno',
    selectChosen: 'Selecionar',
    backFromPicker: 'Voltar',
    markRead: 'Marcar como lida',
    importNotebook: 'Importar',
    linkToSeveral: 'Este link leva a mais de uma nota',
    transfers: 'Transferências',
    filterAll: 'Todas',
    filterExports: 'Exportações',
    filterImports: 'Importações',
    download: 'Baixar',
    spaceUsed: 'Espaço usado',
    deleteUntouched: 'não é tocado',
    chooseFile: 'Escolher um arquivo',
    notebookName: 'Nome',
    nameTakenBlock: 'O nome já é de um caderno seu',
    nameTakenTitle: 'já está em uso',
    tabConflicts: 'Inconsistências',
    inconsistency: 'inconsistência',
    ofYourPlan: 'do seu plano',
    transfersHelp: 'Cada exportação e importação da sua conta.',
    importAction: 'Importar',
    partOfIt: 'Parte dele',
    tabNotes: 'Notas',
    newExport: 'Exportar',
    startExport: 'Exportar',
    willCreateFolders: 'pastas',
    openGraphControls: 'Abrir controles',
    simulateAgents: 'Simular agentes',
    stopSimulation: 'Parar simulação',
    graphTables: 'Tabelas',
    graphHelp: 'O que o grafo mostra',
    closeGraphControls: 'Fechar controles',
    willCreateNotes: /\d+ notas?\b/,
    pending: (target) => `Nenhuma nota se chama “${target}” ainda.`,
    aboutMenu: 'Sobre',
    accountMenu: 'Menu da conta',
    themeDark: 'Escuro',
    themeLight: 'Claro',
    aboutHeading: 'Sobre o MemorySmith.app',
    aboutConnector: 'Conectando seu assistente de IA',
    profileMenu: 'Seu perfil',
    passwordMenu: 'Trocar a senha',
    membersMenu: 'Membros',
    invitationsMenu: 'Convites',
    receiveNoOther: 'Não receber mais convites',
    receivesNoOther: 'Pronto. Este e-mail não recebe mais convites do MemorySmith.',
    initials: 'Suas iniciais',
    endsOtherSessions: 'Trocar a senha encerra todas as outras sessões',
    cancel: 'Cancelar',
    editNote: 'Editar',
    readNote: 'Ler',
    noteTitle: 'Título',
    saveAnyway: 'Salvar mesmo assim',
    renamedTitle: 'A nota foi renomeada',
    keepAlias: 'Manter “{name}” como alias',
    editSession: 'Editada',
    historyHeading: 'Histórico desta nota',
    historyButton: 'Histórico',
    printNote: 'Gerar PDF',
    conflict: 'Outra pessoa escreveu nesta nota',
    noteOrderHint: 'O que a ordem das notas faz',
    noteOrderHintManual:
      'As notas ficam na posição em que foram colocadas nesta pasta, por você ou por um agente.',
    noteOrderHintAlphabetical:
      'As notas seguem o nome, com os números pelo valor: Ata 2 vem antes de Ata 10. A posição de cada uma fica guardada e volta se a ordem voltar a ser manual.',
    folderEdit: 'Editar',
    folderEditHeading: 'Editar a pasta',
    folderEditName: 'Nome',
    folderEditDescription: 'Descrição',
    folderEditSave: 'Salvar',
    folderEditNameTaken: 'existe uma pasta chamada',
    historyMoved: 'Movida',
  },
};

export const GUIDANCE = '# Guidance\n\nWrite one finding per note, and say how it was verified.\n';
export const TEMPLATE = '## Finding\n\n## Verification\n';
/**
 * A link written INSIDE A TABLE, which is where the choice used to break: a
 * table of a note scrolls on its own, and the menu opened inside that scroll
 * box, clipped by it (#144). Two notes of the notebook carry the name it
 * addresses, in two folders, so the click has a choice to offer.
 */
export const TABLE_NOTE =
  '---\nname: Table\n---\n\n| Subject | Note |\n| --- | --- |\n| Extraction | [[Facet]] |\n';
export const CHECKLIST =
  '---\nname: Checklist\n---\n\n- [ ] first\n- [ ] second\n\nIt points at [[Nowhere yet]].\n';

export interface WebNotebook {
  readonly notebookId: string;
  readonly name: string;
  readonly folderId: string;
  readonly noteId: string;
  /** The note whose table holds a link to a name two notes carry. */
  readonly tableNoteId: string;
  /** The two notes named `Facet`, one per folder, in the order they were written. */
  readonly facetNoteIds: readonly [string, string];
  /** An address of the interface inside this notebook, with the lower-case ids it uses. */
  readonly page: (path?: string) => string;
}

export interface WebOptions {
  appLocale: AppLocale;
}

interface WebFixtures {
  state: RunState;
  owner: Api;
  words: Words;
  notebook: WebNotebook;
  app: Page;
}

type Scope = {
  location: { origin: string };
  localStorage: {
    readonly length: number;
    key(index: number): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
  };
};

/** Sets the locale of the interface before its first page loads, which is when it is read. */
export async function speak(page: Page, state: RunState, locale: AppLocale): Promise<void> {
  await page.addInitScript(
    ({ site, locale }) => {
      const scope = globalThis as unknown as Scope;
      if (scope.location.origin !== site) return;
      scope.localStorage.setItem('memorysmith.locale', locale);
      // A remembered note would turn the page of a notebook into a redirect.
      // It is kept per person, under a key of its own for each.
      for (let index = scope.localStorage.length - 1; index >= 0; index--) {
        const key = scope.localStorage.key(index);
        if (key?.startsWith('memorysmith.lastNote')) scope.localStorage.removeItem(key);
      }
    },
    { site: state.surfaces.site, locale },
  );
}

/** Signs a page in as an account, in a locale, before the first page of the site loads. */
export async function openAs(
  page: Page,
  state: RunState,
  account: TestAccount,
  locale: AppLocale,
): Promise<void> {
  const tokens = JSON.stringify(await webSession(state, account));
  await speak(page, state, locale);
  await page.addInitScript(
    ({ site, tokens }) => {
      const scope = globalThis as unknown as Scope;
      if (scope.location.origin === site) scope.localStorage.setItem('memorysmith.tokens', tokens);
    },
    { site: state.surfaces.site, tokens },
  );
}

/** A notebook with a Guidance, a folder with a Template, and a note with a checklist. */
export async function writeNotebook(owner: Api, state: RunState): Promise<WebNotebook> {
  const name = `Web ${randomBytes(4).toString('hex')}`;
  const { notebookId } = await owner.ok<{ notebookId: string }>('POST', '/knowledge/notebooks', {
    name,
    description: 'A notebook a web case reads.',
  });
  const path = `/knowledge/notebooks/${notebookId}`;
  await owner.ok('PUT', `${path}/guidance`, { content: GUIDANCE, baseRevision: null });
  const { folderId } = await owner.ok<{ folderId: string }>('POST', `${path}/folders`, {
    name: 'Findings',
    description: 'What a web case found.',
  });
  await owner.ok('PUT', `${path}/folders/${folderId}/template`, {
    content: TEMPLATE,
    baseRevision: null,
  });
  const { noteId } = await owner.ok<{ noteId: string }>('POST', `${path}/notes`, {
    folderId,
    content: CHECKLIST,
  });

  // A second folder, so that one name reaching two notes is a real case: a
  // folder holds one note of each name, and two folders may repeat it
  // (RN-KNW-042).
  const second = await owner.ok<{ folderId: string }>('POST', `${path}/folders`, {
    name: 'Concepts',
    description: 'What a web case defines.',
  });
  const facets: string[] = [];
  for (const where of [folderId, second.folderId]) {
    const facet = await owner.ok<{ noteId: string }>('POST', `${path}/notes`, {
      folderId: where,
      content: '---\nname: Facet\n---\n\nWhat a value of the frontmatter becomes.\n',
    });
    facets.push(facet.noteId);
  }
  const table = await owner.ok<{ noteId: string }>('POST', `${path}/notes`, {
    folderId,
    content: TABLE_NOTE,
  });

  return {
    notebookId,
    name,
    folderId,
    noteId,
    tableNoteId: table.noteId,
    facetNoteIds: [facets[0] ?? '', facets[1] ?? ''],
    page: (suffix = '') => `${state.surfaces.site}/notebooks/${notebookId.toLowerCase()}${suffix}`,
  };
}

export const test = base.extend<WebOptions & WebFixtures>({
  appLocale: ['en_US', { option: true }],
  // eslint-disable-next-line no-empty-pattern -- a fixture that depends on nothing
  state: async ({}, use) => {
    await use(readState());
  },
  owner: async ({ state }, use) => {
    await use(new Api(state.surfaces.api, await apiToken(state, state.accounts.owner)));
  },
  words: async ({ appLocale }, use) => {
    await use(WORDS[appLocale]);
  },
  notebook: async ({ owner, state }, use) => {
    await use(await writeNotebook(owner, state));
  },
  app: async ({ page, state, appLocale }, use) => {
    await openAs(page, state, state.accounts.owner, appLocale);
    await use(page);
  },
});

export { expect };
