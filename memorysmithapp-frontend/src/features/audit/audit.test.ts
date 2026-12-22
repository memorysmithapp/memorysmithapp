/**
 * The filters of the Audit page as its address writes them, and where a line
 * leads (#602).
 */

import { describe, expect, it } from 'vitest';
import type { TimelineLineDto } from '@memorysmithapp/contracts';
import en from '../../i18n/locales/en_US.json';
import pt from '../../i18n/locales/pt_BR.json';
import {
  deletedSubjects,
  filtersOf,
  KIND_GROUPS,
  paramsOf,
  serverQueryOf,
  subjectAddress,
} from './audit';

const line = (extra: Partial<TimelineLineDto>): TimelineLineDto => ({
  id: 'e1',
  at: '2026-12-03T10:00:00.000Z',
  kind: 'NoteCreated',
  notebookId: '01J8X2K9QZ3M4N5P6R7S8T9V0A',
  subject: 'NOTE',
  subjectId: '01J8X2K9QZ3M4N5P6R7S8T9V0B',
  userId: 'user-a',
  you: true,
  agent: null,
  profile: null,
  session: null,
  detail: {},
  ...extra,
});

describe('the filters of the Audit page', () => {
  it('round-trip through the address, a kind as the group a person picked', () => {
    const params = new URLSearchParams(
      'from=2026-12-01&notebook=A&notebook=B&kind=notes-created&kind=searches&who=agent:Claude&profile=Smith&session=S1&kind=bogus',
    );
    const filters = filtersOf(params);
    expect(filters.groups).toEqual(['notes-created', 'searches']);
    expect(paramsOf(filters).toString()).toBe(
      'from=2026-12-01&notebook=A&notebook=B&kind=notes-created&kind=searches&who=agent%3AClaude&profile=Smith&session=S1',
    );
  });

  it('ask the server for the kinds of each group', () => {
    const query = new URLSearchParams(
      serverQueryOf(filtersOf(new URLSearchParams('kind=notes-changed&kind=reads'))),
    );
    expect(query.getAll('kind')).toEqual([
      'NoteUpdated',
      'NoteReordered',
      'NoteRestored',
      'NoteArchived',
      'NoteUnarchived',
      'AgentRead',
    ]);
  });

  it('lead to what a line is about only while it exists', () => {
    const created = line({});
    expect(subjectAddress(created, { notebook: false, deleted: new Set() })).toContain('/notes/');
    expect(subjectAddress(created, { notebook: true, deleted: new Set() })).toBeNull();
    const gone = deletedSubjects([line({ id: 'e2', kind: 'NoteDeleted' }), created]);
    expect(subjectAddress(created, { notebook: false, deleted: gone })).toBeNull();
    expect(
      subjectAddress(line({ subject: 'WORK_SESSION' }), { notebook: false, deleted: new Set() }),
    ).toBeNull();
  });
});

describe('the kinds of the Audit page', () => {
  it('name every kind a filter gathers, in both languages', () => {
    const kinds = Object.values(KIND_GROUPS).flat();
    type Labels = {
      audit: { kind: Record<string, string | undefined> };
      model: { change: Record<string, string | undefined> };
    };
    for (const locale of [en, pt] as unknown as Labels[]) {
      const unnamed = kinds.filter(
        (kind) => !locale.audit.kind[kind] && !locale.model.change[kind],
      );
      expect(unnamed).toEqual([]);
    }
  });

  it('gather what the purge destroyed with its deletion', () => {
    expect(KIND_GROUPS['notes-deleted']).toContain('NotePurged');
    expect(KIND_GROUPS.guidance).toEqual(
      expect.arrayContaining(['GuidancePurged', 'TemplatePurged']),
    );
    expect(KIND_GROUPS.profiles).toContain('AgentProfilePurged');
  });
});
