import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import { profileDraftProblem, profileSkeleton } from './profile-draft';

const draft = { name: 'Smith', description: 'An auditor', content: '## Role' };

describe('a draft of an agent profile (#586)', () => {
  it('is saved with a one-word name and a description', () => {
    expect(profileDraftProblem(draft, ['Alfred'])).toBeNull();
  });

  it('refuses a name that is not one word, or one already declared whatever its case', () => {
    expect(profileDraftProblem({ ...draft, name: 'Mr Smith' }, [])).toEqual({
      key: 'agentProfiles.invalidName',
    });
    expect(profileDraftProblem({ ...draft, name: '9lives' }, [])?.key).toBe(
      'agentProfiles.invalidName',
    );
    expect(profileDraftProblem({ ...draft, name: 'smith' }, ['Smith'])).toEqual({
      key: 'agentProfiles.taken',
      values: { name: 'Smith' },
    });
  });

  it('refuses an empty description', () => {
    expect(profileDraftProblem({ ...draft, description: '  ' }, [])?.key).toBe('errors.validation');
  });

  it('starts from the four parts, in the language of the interface', () => {
    const t = ((key: string) => key.split('.').pop()) as unknown as TFunction;
    expect(profileSkeleton(t)).toBe('## role\n\n## knowledge\n\n## behavior\n\n## limits\n');
  });
});
