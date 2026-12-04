/**
 * AgentProfile: a role a notebook declares for the assistant that works in it
 * (#586), and a Content Slot like its Guidance (RN-KNW-105).
 *
 * The assistant is the client, Claude or ChatGPT; a profile is the role it
 * takes there: a name a person calls it by, a description, and a body in four
 * parts — role, knowledge context, behavioural constraints and limits — that
 * an intent of a Work session reads before it works as it (RN-KNW-106). The
 * body is Markdown the server never interprets (INV-05), and what it limits
 * is taught, never enforced.
 *
 * A notebook holds zero or more, each on an item of its own keyed by its name
 * whatever its case, so two profiles never share one; the aggregate carries a
 * pointer to its body and never the Markdown (PP4).
 */

import {
  type Authorship,
  type ContentRef,
  DomainError,
  type DomainEventType,
  err,
  type EventSubject,
  type FolderId,
  ok,
  type Result,
  type SubscriptionId,
  type NotebookId,
} from '@memorysmithapp/kernel';
import { ContentSlot, type ContentSlotRole, slotNotFound } from './ContentSlot.js';

/** One word, a letter first; the published language holds the same rule. */
const NAME = /^[A-Za-z][A-Za-z0-9-]{0,39}$/;
const DESCRIPTION_MAX = 300;

/** A profile's name, checked: one word, as a person calls the agent. */
export function agentProfileName(raw: string): Result<string, DomainError> {
  const name = raw.trim();
  return NAME.test(name)
    ? ok(name)
    : err(
        DomainError.validation(
          'An agent profile is named by one word: a letter, then letters, digits or hyphens, at most 40',
        ),
      );
}

/** A profile's description, checked: one line a list shows. */
export function agentProfileDescription(raw: string): Result<string, DomainError> {
  const description = raw.trim().replace(/\s+/g, ' ');
  if (!description) return err(DomainError.validation('An agent profile says what it is for'));
  if (description.length > DESCRIPTION_MAX) {
    return err(
      DomainError.validation(
        `The description of an agent profile holds at most ${DESCRIPTION_MAX} characters`,
      ),
    );
  }
  return ok(description);
}

export class AgentProfile extends ContentSlot {
  private constructor(
    subscriptionId: SubscriptionId,
    notebookId: NotebookId,
    /** The name as it was declared; its key is the same name in lower case. */
    readonly name: string,
    private _description: string,
    ref: ContentRef,
    createdBy: Authorship,
    updatedBy: Authorship,
    version: number,
  ) {
    super(subscriptionId, notebookId, ref, createdBy, updatedBy, version);
  }

  /** A profile the notebook did not declare yet: all of its bytes are new (RN-SUB-021). */
  static create(input: {
    subscriptionId: SubscriptionId;
    notebookId: NotebookId;
    name: string;
    description: string;
    ref: ContentRef;
    by: Authorship;
  }): Result<AgentProfile, DomainError> {
    const name = agentProfileName(input.name);
    if (!name.ok) return name;
    const description = agentProfileDescription(input.description);
    if (!description.ok) return description;
    const profile = new AgentProfile(
      input.subscriptionId,
      input.notebookId,
      name.value,
      description.value,
      input.ref,
      input.by,
      input.by,
      0,
    );
    profile.record('AgentProfileUpdated', input.by, input.ref, input.ref.bytes, {
      created: true,
    });
    return ok(profile);
  }

  static rehydrate(input: {
    subscriptionId: SubscriptionId;
    notebookId: NotebookId;
    name: string;
    description: string;
    ref: ContentRef;
    createdBy: Authorship;
    updatedBy: Authorship;
    version: number;
  }): AgentProfile {
    return new AgentProfile(
      input.subscriptionId,
      input.notebookId,
      input.name,
      input.description,
      input.ref,
      input.createdBy,
      input.updatedBy,
      input.version,
    );
  }

  /** The key it is found by: its name, whatever its case. */
  get key(): string {
    return this.name.toLowerCase();
  }

  get description(): string {
    return this._description;
  }

  /**
   * A new body, a new description, or both, in one revision. The body is
   * ALREADY written (ADR-008); identical bytes and the same description are
   * not a write (RN-KNW-028).
   */
  rewrite(ref: ContentRef, description: string, by: Authorship): Result<boolean, DomainError> {
    if (this.isDeleted) return err(slotNotFound(this.role));
    const described = agentProfileDescription(description);
    if (!described.ok) return described;
    if (described.value === this._description) return this.replace(ref, by);
    this._description = described.value;
    // Only a new body is a new revision of its content: a new description
    // alone wrote nothing to the store, and says so to whoever counts them.
    const revised = !this.ref.hasSameContentAs(ref);
    const delta = ref.bytes - this.ref.bytes;
    this._ref = ref;
    this._updatedBy = by;
    this.record(this.writtenEvent, by, ref, delta, revised ? {} : { revised: false });
    return ok(true);
  }

  get role(): ContentSlotRole {
    return 'PROFILE';
  }

  get folderId(): FolderId | null {
    return null;
  }

  protected get writtenEvent(): DomainEventType {
    return 'AgentProfileUpdated';
  }

  protected get deletedEvent(): DomainEventType {
    return 'AgentProfileDeleted';
  }

  /** Filed under its notebook, like the Guidance. */
  protected get subject(): EventSubject {
    return 'NOTEBOOK';
  }

  protected get subjectId(): string {
    return this.notebookId.value;
  }

  protected get payload(): Record<string, unknown> {
    return { notebookId: this.notebookId.value, profile: this.name };
  }
}
