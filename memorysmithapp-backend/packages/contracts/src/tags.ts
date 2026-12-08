/**
 * Tags of a notebook (#601), as cloud resources are tagged: a word
 * (`school`) or a key and a value (`environment:production`).
 *
 * Two kinds carry the same form. The notebook's own tags are written by
 * whoever administers it and seen by everybody who reaches it; a personal tag
 * is one person's, on any notebook they reach or any model of the community
 * (#653), and seen by them alone (RN-KNW-111, RN-KNW-112). This module is the
 * one place both kinds are read, compared and filtered, by the services, the
 * connector and the interface.
 */

import { z } from 'zod';
import { ulidSchema } from './common.js';

/** The longest tag, key and value together. */
export const TAG_MAX_LENGTH = 64;
/** The tags of one kind a notebook carries: its own, or one person's on it. */
export const TAG_LIMIT = 20;

/** Why a tag is refused, said to the person or the agent that wrote it. */
export type TagRefusal = 'empty' | 'too-long' | 'colons' | 'no-key' | 'no-value' | 'character';

/**
 * Whether a text holds a character a person sees: a zero-width space or
 * another invisible format character alone is no tag, nor key, nor value
 * (#621).
 */
function visible(text: string): boolean {
  return text.replace(/[\p{Cf}\p{Z}\s]/gu, '') !== '';
}

/**
 * A tag as it is kept: trimmed, and its key and value trimmed around the
 * colon (`project : college` is `project:college`), its case as written.
 * Refused when empty, longer than {@link TAG_MAX_LENGTH}, with more than one
 * colon, with a colon and no key or no value, or with a comma or a control
 * character: a comma is how a person separates tags as they type them.
 */
export function readTag(
  written: string,
): { ok: true; tag: string } | { ok: false; why: TagRefusal } {
  const trimmed = written.normalize('NFC').trim();
  if (!visible(trimmed)) return { ok: false, why: 'empty' };
  // eslint-disable-next-line no-control-regex
  if (/[,\u0000-\u001f\u007f]/.test(trimmed)) return { ok: false, why: 'character' };
  const parts = trimmed.split(':');
  if (parts.length > 2) return { ok: false, why: 'colons' };
  const tag =
    parts.length === 2 ? `${parts[0]!.trim()}:${parts[1]!.trim()}` : trimmed.replace(/\s+/g, ' ');
  if (parts.length === 2 && !visible(parts[0]!)) return { ok: false, why: 'no-key' };
  if (parts.length === 2 && !visible(parts[1]!)) return { ok: false, why: 'no-value' };
  if (tag.length > TAG_MAX_LENGTH) return { ok: false, why: 'too-long' };
  return { ok: true, tag };
}

/** What two tags are compared by: one tag whatever its case (`Env:Prod` is `env:prod`). */
export function tagKey(tag: string): string {
  return tag.normalize('NFC').trim().toLowerCase();
}

/**
 * A list of tags as it is kept: each read by {@link readTag}, a tag written
 * twice kept once (the first spelling), in the order written. The first tag
 * refused refuses the list, and so does a list longer than {@link TAG_LIMIT}.
 */
export function readTags(
  written: readonly string[],
): { ok: true; tags: string[] } | { ok: false; why: TagRefusal | 'too-many'; tag?: string } {
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const each of written) {
    const read = readTag(each);
    if (!read.ok) return { ok: false, why: read.why, tag: each };
    const key = tagKey(read.tag);
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(read.tag);
  }
  if (tags.length > TAG_LIMIT) return { ok: false, why: 'too-many' };
  return { ok: true, tags };
}

/**
 * Whether a tag answers a filter. A filter is a tag, matched whatever its
 * case, or a key and a colon alone (`environment:`), which every value of
 * that key answers: `environment:production` and `environment:staging`.
 */
export function tagMatches(filter: string, tag: string): boolean {
  const wanted = tagKey(filter);
  const carried = tagKey(tag);
  if (wanted.endsWith(':')) return carried.startsWith(wanted) && carried.length > wanted.length;
  return carried === wanted;
}

/** Whether tags answer every filter: each filter narrows the list further. */
export function tagsMatchAll(filters: readonly string[], tags: readonly string[]): boolean {
  return filters.every((filter) => tags.some((tag) => tagMatches(filter, tag)));
}

/** A filter as a person or an agent writes it: a tag, or a key and a colon alone. */
export function readTagFilter(written: string): string | null {
  const trimmed = written.normalize('NFC').trim();
  if (/^[^:,]+:$/.test(trimmed)) return `${trimmed.slice(0, -1).trim()}:`;
  const read = readTag(trimmed);
  return read.ok ? read.tag : null;
}

/** The tags of a request, refused with the reason the first refused tag gives. */
export const tagsSchema = z.array(z.string()).transform((written, context) => {
  const read = readTags(written);
  if (read.ok) return read.tags;
  context.addIssue({
    code: 'custom',
    message:
      read.why === 'too-many'
        ? `A notebook carries at most ${TAG_LIMIT} tags of each kind`
        : `"${read.tag ?? ''}" is no tag: a tag is a word or key:value, with one colon, no comma, up to ${TAG_MAX_LENGTH} characters`,
  });
  return z.NEVER;
});

export const putTagsRequestSchema = z.object({ tags: tagsSchema });
export type PutTagsRequest = z.infer<typeof putTagsRequestSchema>;

/** One person's tags on one notebook, as the listing of their personal tags answers it. */
export const personalTagsSchema = z.object({
  notebookId: z.string(),
  tags: z.array(z.string()),
});
export type PersonalTagsDto = z.infer<typeof personalTagsSchema>;

/**
 * One person's tags on one model of the community (#653, RN-KNW-112), by its
 * public identifier, as the listing of their tags on community models answers
 * it: seen by them alone, and never by the catalog.
 */
export const communityPersonalTagsSchema = z.object({
  publicId: ulidSchema,
  tags: z.array(z.string()),
});
export type CommunityPersonalTagsDto = z.infer<typeof communityPersonalTagsSchema>;
