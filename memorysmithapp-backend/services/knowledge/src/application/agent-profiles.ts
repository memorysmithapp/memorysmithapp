/**
 * The agent profiles of a notebook (#586): declared, rewritten and deleted by
 * whoever administers it, read by whoever reads it (RN-KNW-105).
 *
 * A profile is a Content Slot like the Guidance: its body goes to the store
 * first and the pointer second (ADR-008), a write states the revision it read
 * (RN-KNW-034), and identical bytes with the same description are not a write
 * (RN-KNW-028).
 */

import {
  type Authorship,
  type ContentRef,
  DomainError,
  err,
  type NotebookId,
  ok,
  type Result,
} from '@memorysmithapp/kernel';
import type { RequestContext } from '../domain/access/AuthorizationPolicy.js';
import {
  AgentProfile,
  agentProfileDescription,
  agentProfileName,
} from '../domain/content-slot/AgentProfile.js';
import { admitWrite } from '../domain/services/StorageQuota.js';
import { guardRevision, loadAuthorized, type NotebookDependencies } from './notebooks.js';

/** The profiles one notebook may declare; the published language holds the same number. */
export const AGENT_PROFILES_PER_NOTEBOOK = 20;

const NOT_FOUND = 'This notebook has no such agent profile';

export interface AgentProfileView {
  readonly name: string;
  readonly description: string;
  readonly revision: ContentRef;
  readonly updatedAt: string;
}

function viewOf(profile: AgentProfile): AgentProfileView {
  return {
    name: profile.name,
    description: profile.description,
    revision: profile.ref,
    updatedAt: profile.updatedBy.at.toISOString(),
  };
}

/** The profiles of a notebook, by name and description: no body. */
export class ListAgentProfiles {
  constructor(private readonly deps: NotebookDependencies) {}

  async execute(input: {
    ctx: RequestContext;
    notebookId: NotebookId;
  }): Promise<Result<AgentProfileView[], DomainError>> {
    const notebook = await loadAuthorized(this.deps, input.ctx, input.notebookId, 'read');
    if (!notebook.ok) return notebook;
    const profiles = await this.deps.slots.listAgentProfiles(input.notebookId);
    return ok(profiles.map(viewOf));
  }
}

/** One profile whole: its body and the revision the next write of it states. */
export class GetAgentProfile {
  constructor(private readonly deps: NotebookDependencies) {}

  async execute(input: {
    ctx: RequestContext;
    notebookId: NotebookId;
    name: string;
  }): Promise<Result<AgentProfileView & { content: string }, DomainError>> {
    const notebook = await loadAuthorized(this.deps, input.ctx, input.notebookId, 'read');
    if (!notebook.ok) return notebook;
    const profile = await this.deps.slots.findAgentProfile(input.notebookId, input.name);
    if (!profile) return err(DomainError.notFound(NOT_FOUND));
    return ok({ ...viewOf(profile), content: await this.deps.content.read(profile.ref) });
  }
}

/**
 * Declaring a profile, or rewriting one. The name of a profile that exists is
 * the one it keeps, whatever case the write named it in: renaming is deleting
 * and declaring another, since an intent recorded the name it worked as.
 */
export class PutAgentProfile {
  constructor(private readonly deps: NotebookDependencies) {}

  async execute(input: {
    ctx: RequestContext;
    notebookId: NotebookId;
    name: string;
    description: string;
    content: string;
    baseRevision: string | null;
    by: Authorship;
    /**
     * Written by the import or the model that is creating this notebook for
     * the person (#586): the profiles travel with the notebook, so whoever may
     * write its Guidance writes them there, as the rest of what it carries.
     */
    creating?: boolean;
  }): Promise<Result<AgentProfileView, DomainError>> {
    const notebook = await loadAuthorized(
      this.deps,
      input.ctx,
      input.notebookId,
      input.creating ? 'maintain' : 'administer',
    );
    if (!notebook.ok) return notebook;
    const name = agentProfileName(input.name);
    if (!name.ok) return name;
    const description = agentProfileDescription(input.description);
    if (!description.ok) return description;

    const existing = await this.deps.slots.findAgentProfile(input.notebookId, name.value);
    const current = existing?.ref ?? null;
    const fresh = await guardRevision(
      (ref) => this.deps.content.read(ref),
      current,
      input.baseRevision,
    );
    if (!fresh.ok) return fresh;

    if (!existing) {
      const declared = await this.deps.slots.listAgentProfiles(input.notebookId);
      if (declared.length >= AGENT_PROFILES_PER_NOTEBOOK) {
        return err(
          DomainError.limitExceeded(
            `A notebook declares at most ${AGENT_PROFILES_PER_NOTEBOOK} agent profiles. Delete one before declaring another.`,
          ),
        );
      }
    }

    const sameBody = current?.matchesContent(input.content) ?? false;
    if (existing && sameBody && existing.description === description.value) {
      return ok(viewOf(existing));
    }

    // Checked before the content is written: a refused write leaves nothing
    // in the store, and a rewrite costs the difference.
    if (!sameBody) {
      const admitted = admitWrite(
        await this.deps.storage.current(),
        Buffer.byteLength(input.content, 'utf8') - (current?.bytes ?? 0),
      );
      if (!admitted.ok) return admitted;
    }

    const ref =
      current && sameBody
        ? current
        : current
          ? await this.deps.content.overwrite(current.contentId, input.content)
          : await this.deps.content.create(input.content);

    let slot: AgentProfile;
    if (existing) {
      const rewritten = existing.rewrite(ref, description.value, input.by);
      if (!rewritten.ok) return rewritten;
      slot = existing;
    } else {
      const created = AgentProfile.create({
        subscriptionId: notebook.value.subscriptionId,
        notebookId: input.notebookId,
        name: name.value,
        description: description.value,
        ref,
        by: input.by,
      });
      if (!created.ok) return created;
      slot = created.value;
    }
    if (!slot.hasChanges) return ok(viewOf(slot));

    const saved = await this.deps.slots.save(slot);
    return saved.ok ? ok(viewOf(slot)) : err(saved.error);
  }
}

/** Deleting a profile; the notebook stays, and an intent already recorded keeps its name. */
export class DeleteAgentProfile {
  constructor(private readonly deps: NotebookDependencies) {}

  async execute(input: {
    ctx: RequestContext;
    notebookId: NotebookId;
    name: string;
    by: Authorship;
  }): Promise<Result<void, DomainError>> {
    const notebook = await loadAuthorized(this.deps, input.ctx, input.notebookId, 'administer');
    if (!notebook.ok) return notebook;
    const profile = await this.deps.slots.findAgentProfile(input.notebookId, input.name);
    if (!profile) return err(DomainError.notFound(NOT_FOUND));
    const deleted = profile.delete(input.by);
    if (!deleted.ok) return deleted;
    const saved = await this.deps.slots.save(profile);
    return saved.ok ? ok() : err(saved.error);
  }
}
