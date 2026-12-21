/**
 * What the Audit context hands over when an export was asked to carry the
 * history of a notebook (RN-PRT-022).
 *
 * It lives HERE, in the composition root, for the same reason the export
 * source does: the trail belongs to Audit, and having Portability query it
 * directly would invert the one-way arrow between the contexts.
 *
 * It answers the entries and the revisions they name. Each revision is fetched
 * by the exact pair its entry carries — the content and the version — and
 * never by listing the versions of an object: listing them belongs to the
 * purge and to nothing else (INV-08). A revision that cannot be fetched is
 * left out rather than failing the export: the entry stays, saying that
 * something was written, and the export of a notebook is not lost over one
 * body whose bytes are already gone.
 *
 * **What the archive does not carry is filtered out before a revision is
 * read** (#161). The archive of a selection carries the history of what is in
 * it, and asking the object store for the body of a revision named by an entry
 * that will be dropped is a read paid for nothing — and a body that would have
 * travelled in the `revisions` of an archive that left the thing itself out.
 */

import type { AuditEvent, AuditTrail, RevisionReader } from '@memorysmithapp/svc-audit/domain';
import type { HistorySource } from '@memorysmithapp/svc-portability/application';
import {
  carriesEntry,
  type CarriedSubjects,
  type LazyHistory,
} from '@memorysmithapp/svc-portability/domain';

export class AuditHistorySource implements HistorySource {
  constructor(
    private readonly trail: AuditTrail,
    private readonly revisions: RevisionReader,
  ) {}

  /**
   * The entries, and each revision they name with a way to read it: the
   * export reads a revision when its line of the document is written, a few
   * at a time, so the bodies of the past are never held together (#728).
   */
  async of(notebookId: string, carried: CarriedSubjects | null): Promise<LazyHistory> {
    const entries = await this.trail.activityOf(notebookId, null, null);
    // Oldest first: a history is read forwards, and an import replays it.
    const ordered = [...entries]
      .filter((entry) => carriesEntry(entry, carried))
      .sort((left, right) => left.occurredAt.epochMillis - right.occurredAt.epochMillis);

    const wanted = new Map<string, AuditEvent>();
    for (const entry of ordered) {
      if (entry.contentRef) {
        wanted.set(
          keyOf({
            contentId: entry.contentRef.contentId.value,
            versionId: entry.contentRef.versionId,
          }),
          entry,
        );
      }
    }

    return {
      entries: ordered.map((entry) => ({
        eventId: entry.eventId,
        type: entry.type,
        subject: entry.subject,
        subjectId: entry.subjectId,
        occurredAt: entry.occurredAt.toISOString(),
        authorship: entry.authorship.toJSON(),
        contentRef: entry.contentRef ? entry.contentRef.toJSON() : null,
        payload: entry.payload,
      })),
      revisionsToRead: [...wanted].map(([key, entry]) => ({
        key,
        read: async () => {
          if (!entry.contentRef) return null;
          try {
            return await this.revisions.read(entry.contentRef);
          } catch {
            // Already destroyed, or never reachable. The entry stays.
            return null;
          }
        },
      })),
    };
  }
}

/** The pair an entry carries, which is how a revision is addressed. */
export const keyOf = (ref: { contentId: string; versionId: string }): string =>
  `${ref.contentId}#${ref.versionId}`;
