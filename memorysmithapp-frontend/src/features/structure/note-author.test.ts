import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import { authorLabel } from './note-author';

/** A `t` that answers the key and its values, so the test reads what was asked. */
const t = ((key: string, values?: Record<string, string>) =>
  values ? `${key} ${JSON.stringify(values)}` : key) as unknown as TFunction;

describe('who changed a note last (#416, #586)', () => {
  it('names the agent, and the agent profile it wrote as when it worked as one', () => {
    expect(authorLabel({ userId: 'u1', agent: 'Claude' }, 'u1', t)).toBe(
      'noteAuthor.agent {"name":"Claude"}',
    );
    expect(authorLabel({ userId: 'u1', agent: 'Claude', profile: 'Smith' }, 'u1', t)).toBe(
      'noteAuthor.agentAs {"name":"Claude","profile":"Smith"}',
    );
  });

  it('names the person otherwise, whatever a profile says', () => {
    expect(authorLabel({ userId: 'u1', agent: null, profile: null }, 'u1', t)).toBe(
      'noteAuthor.you',
    );
    expect(authorLabel({ userId: 'u2', agent: null }, 'u1', t)).toBe('noteAuthor.person');
  });
});
