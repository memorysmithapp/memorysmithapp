/**
 * The form of a tag, how two are compared and how a filter answers (#601).
 */

import { describe, expect, it } from 'vitest';
import {
  readTag,
  readTagFilter,
  readTags,
  TAG_LIMIT,
  tagMatches,
  tagsMatchAll,
  tagsSchema,
} from '../src/tags.js';

describe('a tag', () => {
  it('is a word or key:value, trimmed around the colon, its case kept', () => {
    expect(readTag(' school ')).toEqual({ ok: true, tag: 'school' });
    expect(readTag('Project : College')).toEqual({ ok: true, tag: 'Project:College' });
    expect(readTag('team   blue')).toEqual({ ok: true, tag: 'team blue' });
  });

  it('is refused empty, with two colons, a missing side, a comma or too long', () => {
    expect(readTag('  ')).toEqual({ ok: false, why: 'empty' });
    expect(readTag('a:b:c')).toEqual({ ok: false, why: 'colons' });
    expect(readTag(':prod')).toEqual({ ok: false, why: 'no-key' });
    expect(readTag('environment:')).toEqual({ ok: false, why: 'no-value' });
    expect(readTag('a,b')).toEqual({ ok: false, why: 'character' });
    expect(readTag('x'.repeat(65))).toEqual({ ok: false, why: 'too-long' });
  });

  it('is refused with no character a person sees, and kept with an emoji joined by one (#621)', () => {
    expect(readTag('\u200b')).toEqual({ ok: false, why: 'empty' });
    expect(readTag('\u2060\u00a0\ufeff')).toEqual({ ok: false, why: 'empty' });
    expect(readTag('\u200b:prod')).toEqual({ ok: false, why: 'no-key' });
    expect(readTag('env:\u200b')).toEqual({ ok: false, why: 'no-value' });
    expect(readTag('fam\u00edlia:\u{1F468}\u200d\u{1F469}')).toEqual({
      ok: true,
      tag: 'fam\u00edlia:\u{1F468}\u200d\u{1F469}',
    });
  });

  it('is one tag whatever its case, kept as first written', () => {
    expect(readTags(['Environment:Production', 'environment:production', 'school'])).toEqual({
      ok: true,
      tags: ['Environment:Production', 'school'],
    });
  });

  it('refuses more than the limit', () => {
    const many = Array.from({ length: TAG_LIMIT + 1 }, (_, index) => `t${index}`);
    expect(readTags(many)).toEqual({ ok: false, why: 'too-many' });
    expect(tagsSchema.safeParse(many).success).toBe(false);
    expect(tagsSchema.parse(['a', 'A'])).toEqual(['a']);
  });
});

describe('a filter', () => {
  it('matches a tag whatever its case', () => {
    expect(tagMatches('environment:production', 'Environment:Production')).toBe(true);
    expect(tagMatches('college', 'College')).toBe(true);
    expect(tagMatches('environment:production', 'environment:staging')).toBe(false);
  });

  it('as a key and a colon matches every value of the key, and nothing else', () => {
    expect(tagMatches('environment:', 'environment:production')).toBe(true);
    expect(tagMatches('environment:', 'Environment:staging')).toBe(true);
    expect(tagMatches('environment:', 'environment')).toBe(false);
    expect(tagMatches('env:', 'environment:production')).toBe(false);
  });

  it('narrows with every filter added', () => {
    const tags = ['environment:production', 'college'];
    expect(tagsMatchAll(['environment:', 'college'], tags)).toBe(true);
    expect(tagsMatchAll(['environment:', 'school'], tags)).toBe(false);
    expect(tagsMatchAll([], tags)).toBe(true);
  });

  it('is read as a tag or a key and a colon alone', () => {
    expect(readTagFilter(' environment : ')).toBe('environment:');
    expect(readTagFilter('environment:')).toBe('environment:');
    expect(readTagFilter('Environment :')).toBe('Environment:');
    expect(readTagFilter('a:b:c')).toBeNull();
    expect(readTagFilter('college')).toBe('college');
  });
});
