/**
 * Personal tags (#601, RN-KNW-112): a person's own words on a notebook they
 * reach, their own or one shared with them, seen by nobody else. They change
 * nothing of the notebook, so they record no event and no trail: the trail is
 * what others may come to know of a notebook, and these are nobody else's.
 */

import { DomainError, err, ok, type Authorship, type Result } from '@memorysmithapp/kernel';
import type { PersonalTagStore } from '../domain/ports/index.js';

/** Whether the person asking reaches a notebook: their subscription's, or one shared with them. */
export type NotebookReach = (notebookId: string) => Promise<boolean>;

export class ListPersonalTags {
  constructor(private readonly store: PersonalTagStore) {}

  async execute(input: {
    userId: string;
  }): Promise<Result<{ notebookId: string; tags: string[] }[], DomainError>> {
    return ok(await this.store.listOf(input.userId));
  }
}

export class SetPersonalTags {
  constructor(
    private readonly store: PersonalTagStore,
    private readonly reaches: NotebookReach,
  ) {}

  /** The tags arrive read by `readTags`; the answer is them as they now are. */
  async execute(input: {
    notebookId: string;
    tags: readonly string[];
    by: Authorship;
  }): Promise<Result<readonly string[], DomainError>> {
    // A notebook out of reach is one that is not there (INV-09).
    if (!(await this.reaches(input.notebookId))) {
      return err(DomainError.notFound('Notebook not found'));
    }
    await this.store.put(
      input.by.user.value,
      input.notebookId,
      input.tags,
      input.by.at.toISOString(),
    );
    return ok(input.tags);
  }
}
