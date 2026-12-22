/**
 * The community catalog (#360): a model its owner publishes, which a stranger
 * finds, reads with no account and creates a notebook from once signed in, and
 * which its owner withdraws at any time, with nothing created from it touched.
 * Nobody reports one (#439); the operator of the installation withdraws one,
 * saying why, which its owner reads (RN-PRT-100).
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { UserId } from '@memorysmithapp/kernel';
import { Email, PersonName } from '@memorysmithapp/svc-access/domain/values';
import { buildTestApp } from './wiring.js';

type App = ReturnType<typeof buildTestApp>;

let harness: App;
let ownerSubscription: string;
let notebookId: string;

const OWNER = { token: 'token-owner', sub: 'user-owner', email: 'owner@example.com' };
const STRANGER = { token: 'token-stranger', sub: 'user-stranger', email: 'stranger@example.com' };
const OPERATOR = 'platform-token';

async function call(
  token: string | null,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<Response> {
  return harness.app.request(path, {
    method: init.method ?? 'GET',
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      'content-type': 'application/json',
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
}

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

async function onboard(input: { token: string; sub: string; email: string }): Promise<string> {
  harness.verifier.issue(input.token, { sub: input.sub, email: input.email });
  const created = await call(input.token, '/access/subscriptions', { method: 'POST', body: {} });
  const { subscriptionId } = await json<{ subscriptionId: string }>(created);
  await call(OPERATOR, `/access/platform/subscriptions/${subscriptionId}/approve`, {
    method: 'POST',
    body: { status: 'active' },
  });
  harness.verifier.issue(input.token, {
    sub: input.sub,
    email: input.email,
    subscription_id: subscriptionId,
    subscription_status: 'active',
  });
  const email = Email.create(input.email);
  const user = UserId.create(input.sub);
  if (email.ok && user.ok) harness.accounts.register(email.value, user.value);
  return subscriptionId;
}

/** Hands what the writes published to the trail, as the bus would. */
async function drainTrail(): Promise<void> {
  await harness.auditConsumer.consume(
    harness.events.published.map((event) => ({
      eventId: event.eventId,
      type: event.type,
      occurredAt: event.occurredAt.toISOString(),
      subscriptionId: event.subscriptionId.value,
      subject: event.subject,
      subjectId: event.subjectId,
      authorship: event.authorship.toJSON(),
      contentRef: event.contentRef ? event.contentRef.toJSON() : null,
      payload: event.payload,
    })),
  );
  harness.events.published.length = 0;
}

/** Lets the clock move on, so what comes next happens at a later instant. */
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

async function named(email: string, name: string): Promise<void> {
  const account = Email.create(email);
  const person = PersonName.create(name);
  if (account.ok && person.ok) await harness.accountDirectory.setName(account.value, person.value);
}

/** A model with a parameter, in the subscription of a token. */
async function modelOf(token: string, name: string): Promise<string> {
  const { notebookId: id } = await json<{ notebookId: string }>(
    await call(token, '/knowledge/notebooks', {
      method: 'POST',
      body: { name, description: 'Licitações de {{orgao}}' },
    }),
  );
  const { folderId } = await json<{ folderId: string }>(
    await call(token, `/knowledge/notebooks/${id}/folders`, {
      method: 'POST',
      body: { name: 'Editais', description: 'Um edital por nota.' },
    }),
  );
  await call(token, `/knowledge/notebooks/${id}/notes`, {
    method: 'POST',
    body: { folderId, content: '---\nname: Edital de exemplo\n---\n\nPublicado por {{orgao}}.\n' },
  });
  await call(token, `/portability/models/${id}`, {
    method: 'PUT',
    body: {
      objective: 'Follow the public procurement of one public body',
      description: 'Notices, bids and contracts',
      audience: 'Procurement analysts',
      parameters: [{ name: 'orgao', description: 'The public body', type: 'text', required: true }],
    },
  });
  return id;
}

function publish(token: string, id: string, acceptLicence = true): Promise<Response> {
  return call(token, `/portability/models/${id}/publication`, {
    method: 'PUT',
    body: { language: 'pt-BR', acceptLicence },
  });
}

beforeEach(async () => {
  harness = buildTestApp();
  harness.verifier.issue(OPERATOR, {
    sub: 'platform-admin',
    email: 'admin@memorysmith.app',
    groups: ['platform-admin'],
  });
  ownerSubscription = await onboard(OWNER);
  await onboard(STRANGER);
  await named(OWNER.email, 'Ana Pereira');
  notebookId = await modelOf(OWNER.token, 'Licitações {{orgao}}');
});

describe('publishing a model to the community (#360)', () => {
  it('leaves in the trail of the notebook who published and who withdrew it (INV-07)', async () => {
    const { publicId } = await json<{ publicId: string }>(await publish(OWNER.token, notebookId));
    const withdrawn = await call(OWNER.token, `/portability/models/${notebookId}/publication`, {
      method: 'DELETE',
    });
    expect(withdrawn.status).toBe(204);

    const told = harness.events.published.filter((event) => event.type.startsWith('Model'));
    expect(told.map((event) => [event.type, event.subject, event.subjectId])).toEqual([
      ['ModelPublished', 'NOTEBOOK', notebookId],
      ['ModelWithdrawn', 'NOTEBOOK', notebookId],
    ]);
    expect(told.map((event) => event.authorship.user.value)).toEqual([OWNER.sub, OWNER.sub]);
    expect(told.map((event) => event.payload)).toEqual([
      { notebookId, publicId, language: 'pt-BR' },
      { notebookId, publicId },
    ]);

    // The trail takes them as it takes any event of the bus.
    await harness.auditConsumer.consume(
      told.map((event) => ({
        eventId: event.eventId,
        type: event.type,
        occurredAt: event.occurredAt.toISOString(),
        subscriptionId: event.subscriptionId.value,
        subject: event.subject,
        subjectId: event.subjectId,
        authorship: event.authorship.toJSON(),
        contentRef: null,
        payload: event.payload,
      })),
    );
    const trail = await harness.auditTrail.timelineOf('NOTEBOOK', notebookId);
    expect(trail.map((entry) => entry.type)).toEqual(
      expect.arrayContaining(['ModelPublished', 'ModelWithdrawn']),
    );
  });

  it('asks for a name to show, never the e-mail, and for CC0 1.0', async () => {
    // A name that is the e-mail is no name: the catalog never shows an e-mail.
    await named(OWNER.email, OWNER.email);
    const unnamed = await publish(OWNER.token, notebookId);
    expect(unnamed.status).toBe(400);
    expect((await json<{ details?: { reason?: string } }>(unnamed)).details?.reason).toBe(
      'AUTHOR_NAME',
    );

    await named(OWNER.email, 'Ana Pereira');
    const unlicensed = await publish(OWNER.token, notebookId, false);
    expect(unlicensed.status).toBe(409);
    expect((await json<{ details?: { reason?: string } }>(unlicensed)).details?.reason).toBe(
      'LICENCE',
    );

    const published = await publish(OWNER.token, notebookId);
    expect(published.status).toBe(200);
    const model = await json<Record<string, unknown>>(published);
    expect(model).toMatchObject({ author: 'Ana Pereira', licence: 'CC0-1.0', language: 'pt-BR' });
    // What anybody sees names no subscription, no owner and no e-mail.
    expect(JSON.stringify(model)).not.toContain(OWNER.email);
    expect(JSON.stringify(model)).not.toContain(ownerSubscription);

    // The list of the owner's models says it is published, and as which
    // entry, which is how its cards know it for the owner's own (#418).
    const listed = await json<{
      models: Array<{ notebookId: string; publication: { publicId: string } | null }>;
    }>(await call(OWNER.token, '/portability/models'));
    expect(listed.models.find((each) => each.notebookId === notebookId)?.publication).toMatchObject(
      { publicId: model['publicId'] },
    );
  });

  it('refuses a stranger, and a notebook that is no model', async () => {
    const bare = await json<{ notebookId: string }>(
      await call(OWNER.token, '/knowledge/notebooks', {
        method: 'POST',
        body: { name: 'Sem modelo', description: '' },
      }),
    );
    expect((await publish(OWNER.token, bare.notebookId)).status).toBe(404);
    expect((await publish(STRANGER.token, notebookId)).status).toBe(404);
  });

  it('is found, read and created from by a stranger, and stays the author’s', async () => {
    const { publicId } = await json<{ publicId: string }>(await publish(OWNER.token, notebookId));

    // No account: the search, the model as it stands and its history, and nothing else.
    const found = await json<{ models: Array<{ publicId: string }> }>(
      await call(null, '/public/catalog?q=procurement&language=pt'),
    );
    expect(found.models.map((each) => each.publicId)).toEqual([publicId]);
    expect(
      (await json<{ models: unknown[] }>(await call(null, '/public/catalog?q=hospital'))).models,
    ).toEqual([]);
    const read = await call(null, `/public/catalog/${publicId}`);
    expect(read.status).toBe(200);
    expect(read.headers.get('cache-control')).toContain('max-age=');
    // The edge answers what it holds while it asks for a fresh one (#420).
    expect(read.headers.get('cache-control')).toContain('stale-while-revalidate=');
    const contents = await json<{ notes: Array<{ body: string }> }>(
      await call(null, `/public/catalog/${publicId}/contents`),
    );
    expect(contents.notes[0]?.body).toContain('{{orgao}}');
    const history = await json<{ changes: Array<Record<string, unknown>> }>(
      await call(null, `/public/catalog/${publicId}/history`),
    );
    // When and what, never who: no connector, no person (#431).
    for (const change of history.changes) expect(change).not.toHaveProperty('agent');
    expect((await call(null, `/knowledge/notebooks/${notebookId}`)).status).toBe(404);
    expect((await call(STRANGER.token, `/knowledge/notebooks/${notebookId}`)).status).toBe(404);
    expect((await call(STRANGER.token, `/portability/models/${notebookId}`)).status).toBe(404);

    // Signed in, a notebook of their own, filled in, in their own subscription.
    expect(
      (
        await call(null, `/portability/catalog/${publicId}/notebooks`, {
          method: 'POST',
          body: { values: { orgao: 'Prefeitura' } },
        })
      ).status,
      // Without a session nothing is written, and the answer is the one of a refusal.
    ).toBe(404);
    const created = await call(STRANGER.token, `/portability/catalog/${publicId}/notebooks`, {
      method: 'POST',
      body: { values: { orgao: 'Prefeitura' } },
    });
    expect(created.status).toBe(202);
    const mine = await json<Array<{ notebookId: string; name: string }>>(
      await call(STRANGER.token, '/knowledge/notebooks'),
    );
    expect(mine.map((each) => each.name)).toEqual(['Licitações Prefeitura']);

    // A model derived from it is published without crediting the original,
    // which stays as it was.
    const derivedId = mine[0]?.notebookId ?? '';
    await named(STRANGER.email, 'Bruno Costa');
    await call(STRANGER.token, `/portability/models/${derivedId}`, {
      method: 'PUT',
      body: { objective: 'Follow the procurement of a city hall', basedOn: null },
    });
    expect((await publish(STRANGER.token, derivedId)).status).toBe(200);
    const both = await json<{ models: Array<{ author: string }> }>(
      await call(null, '/public/catalog'),
    );
    expect(both.models.map((each) => each.author).sort()).toEqual(['Ana Pereira', 'Bruno Costa']);
    // A page at a time, the newest published first (#432).
    const page = await json<{
      models: Array<{ author: string }>;
      next: string | null;
      total: number;
    }>(await call(null, '/public/catalog?limit=1'));
    expect(page.models.map((each) => each.author)).toEqual(['Bruno Costa']);
    expect(page.total).toBe(2);
    const rest = await json<{ models: Array<{ author: string }>; next: string | null }>(
      await call(null, `/public/catalog?limit=1&cursor=${page.next ?? ''}`),
    );
    expect(rest.models.map((each) => each.author)).toEqual(['Ana Pereira']);
    expect(rest.next).toBeNull();
    expect((await call(null, '/public/catalog?limit=500')).status).toBe(400);
    expect((await call(null, `/public/catalog/${publicId}`)).status).toBe(200);

    // Withdrawn by its owner: gone from the catalog, the stranger's notebook untouched.
    expect(
      (
        await call(OWNER.token, `/portability/models/${notebookId}/publication`, {
          method: 'DELETE',
        })
      ).status,
    ).toBe(204);
    expect((await call(null, `/public/catalog/${publicId}`)).status).toBe(404);
    expect((await call(null, `/public/catalog/${publicId}/contents`)).status).toBe(404);
    expect((await call(null, `/public/catalog/${publicId}/history`)).status).toBe(404);
    const still = await json<Array<{ name: string }>>(
      await call(STRANGER.token, '/knowledge/notebooks'),
    );
    expect(still.map((each) => each.name)).toContain('Licitações Prefeitura');
  });

  it('shows in its history only what changed since it was published (RN-PRT-068)', async () => {
    const { folderId } = await json<{ folderId: string }>(
      await call(OWNER.token, `/knowledge/notebooks/${notebookId}/folders`, {
        method: 'POST',
        body: { name: 'Rascunhos', description: 'Antes de publicar.' },
      }),
    );
    const { noteId } = await json<{ noteId: string }>(
      await call(OWNER.token, `/knowledge/notebooks/${notebookId}/notes`, {
        method: 'POST',
        body: { folderId, content: '---\nname: Rascunho interno\n---\n\nNão publicar.\n' },
      }),
    );
    await call(OWNER.token, `/knowledge/notebooks/${notebookId}/notes/${noteId}`, {
      method: 'DELETE',
    });
    await drainTrail();
    await tick();

    const { publicId } = await json<{ publicId: string }>(await publish(OWNER.token, notebookId));
    type History = { changes: Array<{ type: string; name: string | null }>; truncated: boolean };
    const read = async () => json<History>(await call(null, `/public/catalog/${publicId}/history`));
    // Just published, nothing changed yet.
    expect((await read()).changes).toEqual([]);

    await tick();
    await call(OWNER.token, `/knowledge/notebooks/${notebookId}/notes`, {
      method: 'POST',
      body: { folderId, content: '---\nname: Contrato publicado\n---\n\nDepois.\n' },
    });
    await drainTrail();
    const after = await read();
    expect(after.changes.map((change) => [change.type, change.name])).toEqual([
      ['NoteCreated', 'Contrato publicado'],
    ]);
    expect(after.truncated).toBe(false);
    expect(JSON.stringify(after)).not.toContain('Rascunho');

    // The owner still reads the whole history of the notebook.
    const own = await json<History>(
      await call(OWNER.token, `/portability/models/${notebookId}/history`),
    );
    expect(own.changes.map((change) => change.name)).toEqual(
      expect.arrayContaining(['Rascunho interno', 'Contrato publicado']),
    );

    // Published again while published, the history still starts at the first publication.
    await tick();
    await publish(OWNER.token, notebookId);
    expect((await read()).changes).toHaveLength(1);

    // Withdrawn and published again: a new entry, whose history starts then.
    await call(OWNER.token, `/portability/models/${notebookId}/publication`, { method: 'DELETE' });
    await tick();
    const again = await json<{ publicId: string }>(await publish(OWNER.token, notebookId));
    expect(again.publicId).not.toBe(publicId);
    expect(
      (await json<History>(await call(null, `/public/catalog/${again.publicId}/history`))).changes,
    ).toEqual([]);
  });

  it('reaches the catalog with every change its owner makes, with nothing published again (#431)', async () => {
    const { publicId } = await json<{ publicId: string }>(await publish(OWNER.token, notebookId));
    const { folderId } = (
      await json<{ folders: Array<{ folderId: string }> }>(
        await call(null, `/public/catalog/${publicId}/contents`),
      )
    ).folders[0]!;
    await call(OWNER.token, `/knowledge/notebooks/${notebookId}/notes`, {
      method: 'POST',
      body: { folderId, content: '---\nname: Contrato de exemplo\n---\n\nAssinado.\n' },
    });
    await call(OWNER.token, `/portability/models/${notebookId}`, {
      method: 'PUT',
      body: {
        objective: 'Follow the procurement and the contracts of one public body',
        parameters: [
          { name: 'orgao', description: 'The public body', type: 'text', required: true },
        ],
      },
    });

    const contents = await json<{ notes: unknown[]; objective: string }>(
      await call(null, `/public/catalog/${publicId}/contents`),
    );
    expect(contents.notes).toHaveLength(2);
    expect(contents.objective).toBe('Follow the procurement and the contracts of one public body');
    const model = await json<{ objective: string }>(
      await call(null, `/public/catalog/${publicId}`),
    );
    expect(model.objective).toBe('Follow the procurement and the contracts of one public body');
  });

  it("carries its notebook's own tags, never a person's, and is found by them (#651)", async () => {
    await call(OWNER.token, `/knowledge/notebooks/${notebookId}/tags`, {
      method: 'PUT',
      body: { tags: ['area:procurement'] },
    });
    const { publicId, tags } = await json<{ publicId: string; tags: string[] }>(
      await publish(OWNER.token, notebookId),
    );
    expect(tags).toEqual(['area:procurement']);

    // Its tags changed, and its name: the entry says them again.
    await call(OWNER.token, `/knowledge/notebooks/${notebookId}/tags`, {
      method: 'PUT',
      body: { tags: ['area:public-sector', 'school'] },
    });
    await call(OWNER.token, `/knowledge/notebooks/${notebookId}`, {
      method: 'PATCH',
      body: { name: 'Licitações públicas {{orgao}}' },
    });
    // A personal tag is the person's own, and reaches no catalog.
    const personal = await call(OWNER.token, `/knowledge/personal-tags/${notebookId}`, {
      method: 'PUT',
      body: { tags: ['mine'] },
    });
    expect(personal.status).toBe(200);
    const read = await json<{ name: string; tags: string[] }>(
      await call(null, `/public/catalog/${publicId}`),
    );
    expect(read).toMatchObject({
      name: 'Licitações públicas {{orgao}}',
      tags: ['area:public-sector', 'school'],
    });

    const found = async (query: string) =>
      (
        await json<{ models: Array<{ publicId: string }> }>(
          await call(null, `/public/catalog?${query}`),
        )
      ).models.map((model) => model.publicId);
    expect(await found('tag=area:&tag=School')).toEqual([publicId]);
    expect(await found('q=public-sector')).toEqual([publicId]);
    expect(await found('tag=area:procurement')).toEqual([]);
    expect(await found('tag=mine')).toEqual([]);
  });

  it('hides the models of a subscription that grants no access', async () => {
    const { publicId } = await json<{ publicId: string }>(await publish(OWNER.token, notebookId));
    await call(OPERATOR, `/access/platform/subscriptions/${ownerSubscription}/suspend`, {
      method: 'POST',
      body: {},
    });
    expect((await call(null, `/public/catalog/${publicId}`)).status).toBe(404);
    expect((await json<{ models: unknown[] }>(await call(null, '/public/catalog'))).models).toEqual(
      [],
    );
  });

  it('takes no report (#439)', async () => {
    const { publicId } = await json<{ publicId: string }>(await publish(OWNER.token, notebookId));
    expect(
      (
        await call(STRANGER.token, `/portability/catalog/${publicId}/reports`, {
          method: 'POST',
          body: { reason: 'Copied from somebody else' },
        })
      ).status,
    ).toBe(404);
    expect((await call(OPERATOR, '/platform/catalog/reports')).status).toBe(404);
    expect(
      (
        await call(OPERATOR, `/platform/catalog/models/${publicId}/withdraw`, {
          method: 'POST',
          body: { reason: 'Moderation' },
        })
      ).status,
    ).toBe(404);
    // No path of old withdraws it: the operator's is a route of the platform (RN-PRT-100).
    expect((await call(null, `/public/catalog/${publicId}`)).status).toBe(200);
  });
});

describe('the operator of the installation withdraws a published model (RN-PRT-100)', () => {
  const REASON = 'Exposes the personal data of a third party';

  function withdraw(token: string, publicId: string, body: unknown = { reason: REASON }) {
    return call(token, `/access/platform/catalog/${publicId}/withdraw`, { method: 'POST', body });
  }

  it('takes it out of the catalog, says so to its owner with the reason, and leaves it in the trail', async () => {
    const { publicId } = await json<{ publicId: string }>(await publish(OWNER.token, notebookId));
    harness.events.published.length = 0;

    expect((await withdraw(OPERATOR, publicId)).status).toBe(204);

    // Gone from the catalog, for anybody.
    expect((await call(null, `/public/catalog/${publicId}`)).status).toBe(404);
    expect(
      (await json<{ models: unknown[] }>(await call(null, '/public/catalog?q=procurement'))).models,
    ).toEqual([]);
    expect(await harness.catalog.list()).toEqual([]);

    // Told in the outbox of the model notebook, under the operator's authorship (INV-07).
    const told = harness.events.ofType('ModelWithdrawnByOperator');
    expect(told).toHaveLength(1);
    expect(told[0]?.subscriptionId.value).toBe(ownerSubscription);
    expect([told[0]?.subject, told[0]?.subjectId]).toEqual(['NOTEBOOK', notebookId]);
    expect(told[0]?.authorship.user.value).toBe('platform-admin');
    expect(told[0]?.authorship.agent).toBeNull();
    expect(told[0]?.payload).toEqual({ notebookId, publicId, reason: REASON });

    // The owner reads it on the model, and among their models.
    const model = await json<Record<string, unknown>>(
      await call(OWNER.token, `/portability/models/${notebookId}`),
    );
    expect(model['publication']).toBeNull();
    expect(model['withdrawal']).toMatchObject({ by: 'operator', reason: REASON });
    const listed = await json<{ models: Array<Record<string, unknown>> }>(
      await call(OWNER.token, '/portability/models'),
    );
    expect(listed.models.find((each) => each['notebookId'] === notebookId)).toMatchObject({
      publication: null,
      withdrawal: { by: 'operator', reason: REASON },
    });

    // And in the trail of the notebook: the activity and the Audit page, with the reason.
    await drainTrail();
    const activity = await json<{
      entries: Array<{ type: string; payload: Record<string, unknown> }>;
    }>(await call(OWNER.token, `/audit/notebooks/${notebookId}/activity`));
    expect(
      activity.entries.find((entry) => entry.type === 'ModelWithdrawnByOperator')?.payload,
    ).toMatchObject({ reason: REASON });
    const timeline = await json<{
      lines: Array<{ kind: string; you: boolean; detail: Record<string, unknown> }>;
    }>(
      await call(
        OWNER.token,
        `/audit/timeline?from=${encodeURIComponent('2000-01-01T00:00:00.000Z')}`,
      ),
    );
    expect(timeline.lines.find((line) => line.kind === 'ModelWithdrawnByOperator')).toMatchObject({
      you: false,
      detail: { reason: REASON },
    });
  });

  it('lets its owner publish it again, as a new publication that forgets the withdrawal', async () => {
    const { publicId } = await json<{ publicId: string }>(await publish(OWNER.token, notebookId));
    expect((await withdraw(OPERATOR, publicId)).status).toBe(204);

    const again = await publish(OWNER.token, notebookId);
    expect(again.status).toBe(200);
    const republished = await json<{ publicId: string }>(again);
    expect(republished.publicId).not.toBe(publicId);
    expect((await call(null, `/public/catalog/${republished.publicId}`)).status).toBe(200);
    expect((await call(null, `/public/catalog/${publicId}`)).status).toBe(404);
    const model = await json<Record<string, unknown>>(
      await call(OWNER.token, `/portability/models/${notebookId}`),
    );
    expect(model['withdrawal']).toBeNull();
    expect(model['publication']).toMatchObject({ publicId: republished.publicId });

    // What was withdrawn stays withdrawn.
    expect((await withdraw(OPERATOR, publicId)).status).toBe(404);
  });

  it('answers 404 to anybody who is not the operator, and touches nothing', async () => {
    const { publicId } = await json<{ publicId: string }>(await publish(OWNER.token, notebookId));
    harness.events.published.length = 0;

    expect((await withdraw(STRANGER.token, publicId)).status).toBe(404);
    expect((await withdraw(OWNER.token, publicId)).status).toBe(404);
    expect(
      (
        await call(null, `/access/platform/catalog/${publicId}/withdraw`, {
          method: 'POST',
          body: { reason: REASON },
        })
      ).status,
    ).not.toBe(204);

    expect((await call(null, `/public/catalog/${publicId}`)).status).toBe(200);
    expect(harness.events.ofType('ModelWithdrawnByOperator')).toEqual([]);
  });

  it('says why, and finds only a model that is published', async () => {
    const { publicId } = await json<{ publicId: string }>(await publish(OWNER.token, notebookId));
    expect((await withdraw(OPERATOR, publicId, {})).status).toBe(400);
    expect((await withdraw(OPERATOR, publicId, { reason: '   ' })).status).toBe(400);
    expect((await withdraw(OPERATOR, publicId, { reason: 'x'.repeat(501) })).status).toBe(400);
    expect((await withdraw(OPERATOR, '01JBQ2X0000000000000000000')).status).toBe(404);
    expect((await call(null, `/public/catalog/${publicId}`)).status).toBe(200);
  });

  it('withdraws a model of a subscription that grants no access too', async () => {
    const { publicId } = await json<{ publicId: string }>(await publish(OWNER.token, notebookId));
    await call(OPERATOR, `/access/platform/subscriptions/${ownerSubscription}/suspend`, {
      method: 'POST',
      body: {},
    });
    expect((await withdraw(OPERATOR, publicId)).status).toBe(204);
    expect(await harness.catalog.list()).toEqual([]);
  });
});

describe("a person's own tags on a model of the community (#653, RN-KNW-112)", () => {
  const tagOn = (token: string, publicId: string, tags: unknown): Promise<Response> =>
    call(token, `/knowledge/community-tags/${publicId}`, { method: 'PUT', body: { tags } });

  it('are kept by the public identifier, seen by nobody else, and never reach the catalog', async () => {
    await call(OWNER.token, `/knowledge/notebooks/${notebookId}/tags`, {
      method: 'PUT',
      body: { tags: ['area:procurement'] },
    });
    const { publicId } = await json<{ publicId: string }>(await publish(OWNER.token, notebookId));

    // Read in either case, as the web writes identifiers in its addresses.
    const set = await tagOn(STRANGER.token, publicId.toLowerCase(), [
      ' Study : Later ',
      'study:later',
    ]);
    expect(set.status).toBe(200);
    expect(await json(set)).toEqual({ tags: ['Study:Later'] });
    expect(await json(await call(STRANGER.token, '/knowledge/community-tags'))).toEqual([
      { publicId, tags: ['Study:Later'] },
    ]);
    // Apart from the person's tags on notebooks, and nobody else's.
    expect(await json(await call(STRANGER.token, '/knowledge/personal-tags'))).toEqual([]);
    expect(await json(await call(OWNER.token, '/knowledge/community-tags'))).toEqual([]);
    const read = await json<{ tags: string[] }>(await call(null, `/public/catalog/${publicId}`));
    expect(read.tags).toEqual(['area:procurement']);
    const found = await json<{ models: unknown[] }>(
      await call(null, '/public/catalog?tag=study:later'),
    );
    expect(found.models).toEqual([]);

    // Its owner may keep their own on it too, apart from the model's.
    expect((await tagOn(OWNER.token, publicId, ['mine'])).status).toBe(200);
    expect(await json(await call(OWNER.token, '/knowledge/community-tags'))).toEqual([
      { publicId, tags: ['mine'] },
    ]);

    // None forgets the model.
    const cleared = await tagOn(STRANGER.token, publicId, []);
    expect(cleared.status).toBe(200);
    expect(await json(cleared)).toEqual({ tags: [] });
    expect(await json(await call(STRANGER.token, '/knowledge/community-tags'))).toEqual([]);
  });

  it('refuse what is no tag, and what is no identifier', async () => {
    const { publicId } = await json<{ publicId: string }>(await publish(OWNER.token, notebookId));
    expect((await tagOn(STRANGER.token, publicId, ['a:b:c'])).status).toBe(400);
    expect((await tagOn(STRANGER.token, 'not-a-model', ['college'])).status).toBe(400);
  });

  it('answer a model that is not there, or withdrawn, as if it never were (INV-09)', async () => {
    const unknown = await tagOn(STRANGER.token, '01JZZZZZZZZZZZZZZZZZZZZZZZ', ['college']);
    expect(unknown.status).toBe(404);
    const { publicId } = await json<{ publicId: string }>(await publish(OWNER.token, notebookId));
    expect((await tagOn(STRANGER.token, publicId, ['college'])).status).toBe(200);
    await call(OWNER.token, `/portability/models/${notebookId}/publication`, { method: 'DELETE' });
    expect((await tagOn(STRANGER.token, publicId, ['college'])).status).toBe(404);
  });

  it('answer a model of a subscription that grants no access as if it were not there', async () => {
    const { publicId } = await json<{ publicId: string }>(await publish(OWNER.token, notebookId));
    await call(OPERATOR, `/access/platform/subscriptions/${ownerSubscription}/suspend`, {
      method: 'POST',
      body: {},
    });
    expect((await tagOn(STRANGER.token, publicId, ['college'])).status).toBe(404);
  });
});

describe('an installation with its community off', () => {
  beforeEach(async () => {
    harness = buildTestApp(undefined, { community: false });
    harness.verifier.issue(OPERATOR, {
      sub: 'platform-admin',
      email: 'admin@memorysmith.app',
      groups: ['platform-admin'],
    });
    ownerSubscription = await onboard(OWNER);
    await onboard(STRANGER);
    await named(OWNER.email, 'Ana Pereira');
    notebookId = await modelOf(OWNER.token, 'Licitações {{orgao}}');
  });

  it('answers every path of the community as if it were not there, whoever asks', async () => {
    expect((await publish(OWNER.token, notebookId)).status).toBe(404);
    expect(
      (
        await call(OWNER.token, `/portability/models/${notebookId}/publication`, {
          method: 'DELETE',
        })
      ).status,
    ).toBe(404);
    expect((await call(null, '/public/catalog')).status).toBe(404);
    expect((await call(null, '/public/catalog?q=procurement')).status).toBe(404);
    expect((await call(null, '/public/catalog/01JBQ2X0000000000000000000')).status).toBe(404);
    expect(
      (
        await call(STRANGER.token, '/portability/catalog/01JBQ2X0000000000000000000/notebooks', {
          method: 'POST',
          body: { name: 'Mine', values: { orgao: 'Prefeitura' } },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await call(OPERATOR, '/access/platform/catalog/01JBQ2X0000000000000000000/withdraw', {
          method: 'POST',
          body: { reason: 'Moderation' },
        })
      ).status,
    ).toBe(404);
    expect((await call(STRANGER.token, '/knowledge/community-tags')).status).toBe(404);
    expect(
      (
        await call(STRANGER.token, '/knowledge/community-tags/01JBQ2X0000000000000000000', {
          method: 'PUT',
          body: { tags: ['saude'] },
        })
      ).status,
    ).toBe(404);
    expect(await harness.catalog.list()).toEqual([]);
  });

  it('keeps the model itself, which is no part of the community', async () => {
    const model = await call(OWNER.token, `/portability/models/${notebookId}`);
    expect(model.status).toBe(200);
    expect(await json<Record<string, unknown>>(model)).toMatchObject({ notebookId });
  });
});
