/**
 * The HTTP surface of the agent profiles of a notebook (#586, RN-KNW-105):
 * whoever reads the notebook lists and reads them, whoever administers it
 * declares, rewrites and deletes them. A profile is named in the path by its
 * name, whatever its case.
 */

import type { Context, Hono } from 'hono';
import {
  type AgentProfileDto,
  type AgentProfileSummaryDto,
  putAgentProfileRequestSchema,
} from '@memorysmithapp/contracts';
import { type Authorship, DomainError, NotebookId, type Result } from '@memorysmithapp/kernel';
import type { RequestContext } from '../../../domain/access/AuthorizationPolicy.js';
import type {
  AgentProfileView,
  DeleteAgentProfile,
  GetAgentProfile,
  ListAgentProfiles,
  PutAgentProfile,
} from '../../../application/agent-profiles.js';

export interface AgentProfileRequest {
  readonly ctx: RequestContext;
  readonly authorship: Result<Authorship, DomainError>;
}

export interface AgentProfileUseCases<R extends AgentProfileRequest = AgentProfileRequest> {
  readonly listAgentProfiles: (request: R) => ListAgentProfiles;
  readonly getAgentProfile: (request: R) => GetAgentProfile;
  readonly putAgentProfile: (request: R) => PutAgentProfile;
  readonly deleteAgentProfile: (request: R) => DeleteAgentProfile;
}

type Fail = (c: Context, error: DomainError) => Response;

export function agentProfileSummaryToDto(view: AgentProfileView): AgentProfileSummaryDto {
  return {
    name: view.name,
    description: view.description,
    revision: view.revision.versionId,
    updatedAt: view.updatedAt,
  };
}

export function registerAgentProfileRoutes<R extends AgentProfileRequest>(
  app: Hono<{ Variables: { knowledge: R } }>,
  useCases: AgentProfileUseCases<R>,
  fail: Fail,
): void {
  const notebookOf = (c: Context) => NotebookId.create(c.req.param('v') ?? '');
  // The router already decoded the path: decoding it again reads a name holding
  // % as another one, or throws (#617).
  const nameOf = (c: Context) => c.req.param('p') ?? '';

  app.get('/notebooks/:v/agent-profiles', async (c) => {
    const request = c.get('knowledge');
    const notebookId = notebookOf(c);
    if (!notebookId.ok) return fail(c, notebookId.error);
    const listed = await useCases
      .listAgentProfiles(request)
      .execute({ ctx: request.ctx, notebookId: notebookId.value });
    return listed.ok
      ? c.json({ profiles: listed.value.map(agentProfileSummaryToDto) })
      : fail(c, listed.error);
  });

  app.get('/notebooks/:v/agent-profiles/:p', async (c) => {
    const request = c.get('knowledge');
    const notebookId = notebookOf(c);
    if (!notebookId.ok) return fail(c, notebookId.error);
    const found = await useCases
      .getAgentProfile(request)
      .execute({ ctx: request.ctx, notebookId: notebookId.value, name: nameOf(c) });
    if (!found.ok) return fail(c, found.error);
    const dto: AgentProfileDto = {
      ...agentProfileSummaryToDto(found.value),
      content: found.value.content,
    };
    return c.json(dto);
  });

  app.put('/notebooks/:v/agent-profiles/:p', async (c) => {
    const request = c.get('knowledge');
    if (!request.authorship.ok) return fail(c, request.authorship.error);
    const notebookId = notebookOf(c);
    if (!notebookId.ok) return fail(c, notebookId.error);
    const parsed = putAgentProfileRequestSchema.safeParse(
      (await c.req.json().catch(() => undefined)) ?? {},
    );
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const where = issue?.path.length ? `${issue.path.map(String).join('.')}: ` : '';
      return fail(c, DomainError.validation(`${where}${issue?.message ?? 'Unreadable request'}`));
    }
    const written = await useCases.putAgentProfile(request).execute({
      ctx: request.ctx,
      notebookId: notebookId.value,
      name: nameOf(c),
      description: parsed.data.description,
      content: parsed.data.content,
      baseRevision: parsed.data.baseRevision,
      by: request.authorship.value,
    });
    return written.ok ? c.json(agentProfileSummaryToDto(written.value)) : fail(c, written.error);
  });

  app.delete('/notebooks/:v/agent-profiles/:p', async (c) => {
    const request = c.get('knowledge');
    if (!request.authorship.ok) return fail(c, request.authorship.error);
    const notebookId = notebookOf(c);
    if (!notebookId.ok) return fail(c, notebookId.error);
    const deleted = await useCases.deleteAgentProfile(request).execute({
      ctx: request.ctx,
      notebookId: notebookId.value,
      name: nameOf(c),
      by: request.authorship.value,
    });
    return deleted.ok ? c.body(null, 204) : fail(c, deleted.error);
  });
}
