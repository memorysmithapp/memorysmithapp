import { describe, expect, it } from 'vitest';
import { parseEvent, eventEnvelopeSchema } from '../src/events.js';
import { notebookDetailSchema } from '../src/api/knowledge.js';
import { DEFAULT_NOTEBOOK_STYLE } from '../src/notebook-style.js';
import { sessionSchema } from '../src/api/access.js';

const SUBSCRIPTION = '01JBQ2X0000000000000000000';
const NOTEBOOK = '01JBQ2X0000000000000000001';
const NOTE = '01JBQ2X0000000000000000002';
const FOLDER = '01JBQ2X0000000000000000003';
const CONTENT = '01JBQ2X0000000000000000004';
const EVENT = '01JBQ2X0000000000000000005';
const WORKSPACE = '01JBQ2X0000000000000000006';

const authorship = {
  userId: 'user-1',
  agent: { clientId: 'https://claude.ai/mcp', clientName: 'Claude' },
  at: '2026-03-12T10:15:00.000Z',
};

const noteCreated = {
  eventId: EVENT,
  type: 'NoteCreated' as const,
  occurredAt: '2026-03-12T10:15:00.000Z',
  subscriptionId: SUBSCRIPTION,
  subject: 'NOTE' as const,
  subjectId: NOTE,
  authorship,
  contentRef: {
    contentId: CONTENT,
    versionId: 'sBcD3',
    sha256: 'b'.repeat(64),
    bytes: 512,
  },
  payload: {
    notebookId: NOTEBOOK,
    noteId: NOTE,
    folderId: FOLDER,
    name: 'Lei 14.133, art. 75',
    slug: 'lei-14133-art-75',
    position: 'a0',
  },
};

describe('event contracts', () => {
  it('parses an envelope written before the correlation id existed, and one carrying it', () => {
    // The trail is append-only: an event already written has to stay readable,
    // and the id is carried on when it is there.
    expect(parseEvent(noteCreated).correlationId).toBeUndefined();
    expect(parseEvent({ ...noteCreated, correlationId: 'Ab1cDEfGhIJKlmN=' }).correlationId).toBe(
      'Ab1cDEfGhIJKlmN=',
    );
  });

  it('refuses a correlation id that is empty', () => {
    expect(() => parseEvent({ ...noteCreated, correlationId: '' })).toThrow();
  });

  it('accepts a well-formed content event with its complete ContentRef', () => {
    const parsed = parseEvent(noteCreated);
    expect(parsed.type).toBe('NoteCreated');
    expect(parsed.contentRef?.sha256).toHaveLength(64);
  });

  it('rejects a content event whose ContentRef carries only the versionId', () => {
    // Without the full ref the audit trail records "the note changed" without
    // being able to show what it changed to (INV-04).
    const truncated = { ...noteCreated, contentRef: { versionId: 'sBcD3' } };
    expect(() => parseEvent(truncated)).toThrow();
  });

  it('rejects a payload that does not match its own event type', () => {
    const mismatched = { ...noteCreated, payload: { notebookId: NOTEBOOK } };
    expect(() => parseEvent(mismatched)).toThrow();
  });

  it('rejects an envelope with no subscription', () => {
    const { subscriptionId: _dropped, ...withoutSubscription } = noteCreated;
    expect(() => eventEnvelopeSchema.parse(withoutSubscription)).toThrow();
  });

  it('accepts a UI write, which carries no agent', () => {
    const fromUi = {
      ...noteCreated,
      authorship: { ...authorship, agent: null },
    };
    expect(parseEvent(fromUi).authorship.agent).toBeNull();
  });

  it('accepts a cross-notebook move carrying both sides', () => {
    const moved = {
      ...noteCreated,
      type: 'NoteMoved' as const,
      contentRef: null,
      payload: {
        noteId: NOTE,
        fromNotebookId: NOTEBOOK,
        fromFolderId: FOLDER,
        toNotebookId: '01JBQ2X0000000000000000007',
        toFolderId: '01JBQ2X0000000000000000008',
        slug: 'lei-14133-art-75',
        position: 'a1',
      },
    };
    expect(parseEvent(moved).type).toBe('NoteMoved');
  });
});

describe('API DTOs', () => {
  it('describes a notebook with its annotated tree', () => {
    const detail = notebookDetailSchema.parse({
      notebookId: NOTEBOOK,
      workspaceId: WORKSPACE,
      name: 'Normas e Legislacao',
      slug: 'normas-e-legislacao',
      description: 'Texto normativo por artigo',
      noteCount: 48,
      hasGuidance: true,
      updatedAt: '2026-03-12T10:15:00.000Z',
      effectiveRole: 'EDITOR',
      tags: ['environment:production'],
      folders: [
        {
          folderId: FOLDER,
          parentFolderId: null,
          name: 'Normas',
          slug: 'normas',
          description: 'Texto normativo por artigo. Uma norma por nota.',
          position: 'a0',
          noteOrder: 'alphabetical',
          hasTemplate: true,
          noteCount: 48,
        },
      ],
      guidance: null,
      structureRevision: '3',
      permissions: { writeContent: true, maintain: true, administer: false },
      style: DEFAULT_NOTEBOOK_STYLE,
    });
    expect(detail.folders[0]?.hasTemplate).toBe(true);
    expect(detail.folders[0]?.noteOrder).toBe('alphabetical');
  });

  it('refuses a folder with an empty description', () => {
    // The description is what steers where the agent writes (RN-KNW-006).
    expect(() =>
      notebookDetailSchema.parse({
        notebookId: NOTEBOOK,
        workspaceId: WORKSPACE,
        name: 'V',
        slug: 'v',
        description: '',
        noteCount: 0,
        hasGuidance: false,
        updatedAt: '2026-03-12T10:15:00.000Z',
        effectiveRole: 'VIEWER',
        folders: [
          {
            folderId: FOLDER,
            parentFolderId: null,
            name: 'Sem descricao',
            slug: 'sem-descricao',
            description: '',
            position: 'a0',
            hasTemplate: false,
            noteCount: 0,
          },
        ],
        guidance: null,
      }),
    ).toThrow();
  });

  it('describes a session with no active subscription yet', () => {
    const session = sessionSchema.parse({
      user: {
        userId: 'user-1',
        email: 'owner@example.com',
        name: 'Owner',
        isPlatformAdmin: false,
        // Nobody chose a source, so the face is the one the product has always
        // drawn, and there is no picture of their own behind it (#168).
        avatar: 'gravatar',
        picture: null,
      },
      activeSubscription: null,
      subscriptions: [],
      // No subscription means no role in one: NONE is the honest answer, and
      // the schema requires it rather than letting it be forgotten.
      role: 'NONE',
      // No subscription also means nothing stored under one, and null says
      // that, where a zero would claim an empty subscription exists.
      usedBytes: null,
      // Somebody who has never been shown what the product is, which is every
      // brand new account: the interface opens the welcome surface once.
      welcomeSeen: false,
      // An installation of the open edition, whose free subscription still has
      // room: the interface says how to ask for one, not that places ran out.
      edition: 'open',
      freePlacesTaken: false,
      // No storage, so none of the enterprise subscription either (#707).
      inEnterprise: false,
    });
    expect(session.activeSubscription).toBeNull();
    expect(session.role).toBe('NONE');
    expect(session.usedBytes).toBeNull();
    expect(session.welcomeSeen).toBe(false);
  });

  it("describes a member's session of the enterprise subscription, in a storage of their own (#707)", () => {
    const storage = {
      subscriptionId: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
      status: 'active',
      type: 'enterprise',
      quota: '1GB',
      quotaBytes: 1024 * 1024 * 1024,
      isOwner: true,
      isDefault: true,
      joinedAt: '2026-12-20T10:00:00.000Z',
    };
    const session = sessionSchema.parse({
      user: {
        userId: 'user-1',
        email: 'member@example.com',
        name: 'Member',
        isPlatformAdmin: false,
        avatar: 'upload',
        picture: null,
      },
      activeSubscription: storage,
      subscriptions: [storage],
      role: 'OWNER',
      usedBytes: 0,
      welcomeSeen: true,
      edition: 'enterprise',
      freePlacesTaken: false,
      inEnterprise: true,
    });
    expect(session.activeSubscription?.type).toBe('enterprise');
    expect(session.inEnterprise).toBe(true);
  });
});
