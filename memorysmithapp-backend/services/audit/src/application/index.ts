/**
 * Use cases of the Audit context.
 *
 * The service consumes EVERY event of the bus, from every service, and the
 * only thing it ever does with them is append (RN-AUD-001).
 */

import { DomainError, err, Instant, ok, type Result } from '@memorysmithapp/kernel';
import {
  type AuditEvent,
  type ClosedTrails,
  type NotebookChange,
  notebookHistoryOf,
  notebookOf,
  revisionAt,
  survivesTheNotebook,
  type AuditTrail,
  type RevisionReader,
} from '../domain/index.js';

/**
 * Appends what the consumer handed over. Validating the envelope against its
 * contract is the job of the inbound adapter: Zod lives on the edge, never in
 * a use case.
 *
 * What it does NOT append is an entry that belongs inside a notebook whose
 * trail the purge closed (RN-AUD-011). This is not a second way of removing an
 * entry — nothing here removes anything — it is the trail declining to open a
 * chapter that was closed: the events of a purge reach the consumer after the
 * purge that wrote them has ended, so without this the erase would be followed
 * by the very entries it was meant to take.
 *
 * The life of the notebook still goes in, purge included: what it says is that
 * the notebook existed and was destroyed, which is what the subscription keeps.
 */
export class RecordEvents {
  constructor(
    private readonly trail: AuditTrail,
    private readonly closed: ClosedTrails,
  ) {}

  async execute(events: AuditEvent[]): Promise<Result<{ appended: number }, DomainError>> {
    if (events.length === 0) return ok({ appended: 0 });

    const wanted: AuditEvent[] = [];
    // One question per notebook of the batch, and none at all for a batch that
    // touches no notebook: this runs on every event of the bus.
    const answered = new Map<string, boolean>();
    for (const event of events) {
      const notebookId = notebookOf(event);
      if (!notebookId || survivesTheNotebook(event.type)) {
        wanted.push(event);
        continue;
      }
      const key = `${event.subscriptionId.value}#${notebookId}`;
      let closed = answered.get(key);
      if (closed === undefined) {
        closed = await this.closed.isClosed(event.subscriptionId, notebookId);
        answered.set(key, closed);
      }
      if (!closed) wanted.push(event);
    }

    if (wanted.length === 0) return ok({ appended: 0 });
    await this.trail.append(wanted);
    return ok({ appended: wanted.length });
  }
}

/**
 * The trail never forgets, and the product still stops answering about what
 * somebody deleted (RN-AUD-010). A purged note has a `NotePurged` in its
 * timeline, and from that event on there is nothing to read: the revisions it
 * points at were destroyed, so a history that still listed them would be an
 * index of content nobody can fetch.
 *
 * The entries stay where they are, appended and immutable (INV-06). What this
 * refuses is serving them, with the 404 of a note nobody can see.
 *
 * An EMPTY timeline is not a refusal. The trail is fed by events and follows a
 * write within seconds, so a note written a moment ago has no entry yet, and a
 * reader waiting for its history has to be told "nothing yet" rather than
 * "this note does not exist".
 */
function wasPurged(timeline: readonly AuditEvent[]): boolean {
  return timeline.some((event) => event.type.endsWith('Purged'));
}

export class GetNoteHistory {
  constructor(private readonly trail: AuditTrail) {}

  /** Indexed by NoteId, so it survives the note changing notebook (RN-AUD-004). */
  async execute(noteId: string): Promise<Result<AuditEvent[], DomainError>> {
    const timeline = await this.trail.timelineOf('NOTE', noteId);
    if (wasPurged(timeline)) {
      return err(DomainError.notFound('Note not found'));
    }
    return ok(timeline);
  }
}

export class GetNotebookActivity {
  constructor(private readonly trail: AuditTrail) {}

  async execute(input: {
    notebookId: string;
    from?: string | undefined;
    to?: string | undefined;
  }): Promise<Result<AuditEvent[], DomainError>> {
    const from = input.from ? Instant.fromISO(input.from) : null;
    if (from && !from.ok) return from;
    const to = input.to ? Instant.fromISO(input.to) : null;
    if (to && !to.ok) return to;

    return ok(
      await this.trail.activityOf(
        input.notebookId,
        from?.ok ? from.value : null,
        to?.ok ? to.value : null,
      ),
    );
  }
}

/**
 * The history of a notebook (#446): its trail summarized as a model's is, from
 * its creation — and the model it came from — to its last change, saying which
 * changes the person asking made. Only a notebook the person reads answers;
 * any other is not found, never forbidden (INV-09).
 */
export class GetNotebookHistory {
  constructor(
    private readonly trail: AuditTrail,
    private readonly asking: string,
    private readonly canRead: (notebookId: string) => Promise<boolean>,
  ) {}

  async execute(
    notebookId: string,
  ): Promise<Result<{ changes: NotebookChange[]; truncated: boolean }, DomainError>> {
    if (!(await this.canRead(notebookId))) return err(DomainError.notFound('Notebook not found'));
    const events = await this.trail.activityOf(notebookId, null, null);
    return ok(
      notebookHistoryOf(
        events.map((event) => ({
          occurredAt: event.occurredAt.toISOString(),
          type: event.type,
          subject: event.subject,
          subjectId: event.subjectId,
          payload: event.payload,
          agent: event.authorship.agent?.clientName ?? null,
          agentProfile: event.authorship.agentProfile,
          at: event.authorship.at.toISOString(),
          you: event.authorship.user.value === this.asking,
        })),
      ),
    );
  }
}

/**
 * read_note(asOf): what the note said on a date, rebuilt from the trail. It is
 * what lets a piece of work be redone by reading the base as it stood on the
 * date it was issued (RN-AUD-005).
 */
export class ReadRevision {
  constructor(
    private readonly trail: AuditTrail,
    private readonly content: RevisionReader,
  ) {}

  async execute(input: {
    noteId: string;
    asOf?: string | undefined;
    versionId?: string | undefined;
  }): Promise<Result<{ event: AuditEvent; content: string }, DomainError>> {
    const timeline = await this.trail.timelineOf('NOTE', input.noteId);
    if (wasPurged(timeline)) {
      return err(DomainError.notFound('Note not found'));
    }

    const chosen = input.versionId
      ? (timeline.find((event) => event.contentRef?.versionId === input.versionId) ?? null)
      : await this.atDate(timeline, input.asOf);
    if (!chosen) {
      return err(DomainError.notFound('No revision of this note exists for that moment'));
    }
    if (!chosen.contentRef) {
      return err(DomainError.notFound('That event carries no content revision'));
    }

    return ok({ event: chosen, content: await this.content.read(chosen.contentRef) });
  }

  private async atDate(
    timeline: AuditEvent[],
    asOf: string | undefined,
  ): Promise<AuditEvent | null> {
    if (!asOf) {
      const withContent = timeline.filter((event) => event.changedContent);
      return withContent[withContent.length - 1] ?? null;
    }
    const instant = Instant.fromISO(asOf);
    if (!instant.ok) return null;
    return revisionAt(timeline, instant.value);
  }
}
