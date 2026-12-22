/**
 * The routes of the community catalog that no subscription is behind (#360).
 *
 * The public ones answer anybody, an account or none, and are served by a
 * handler of their own whose permissions reach the catalog entries and what a
 * model notebook is read with, and nothing written (#356, #431): every read
 * starts from an entry, the one way a public request reaches a subscription
 * (INV-02). Their answers may be kept at the edge for a minute; a withdrawal
 * empties it.

 */

import { Hono, type Context } from 'hono';
import {
  operatorWithdrawalRequestSchema,
  readTagFilter,
  tagsMatchAll,
  WITHDRAWAL_REASON_MAX,
} from '@memorysmithapp/contracts';
import { Authorship, DomainError, httpStatusFor, type UserId } from '@memorysmithapp/kernel';
import type {
  CatalogOperator,
  ReadCatalogContents,
  ReadCatalogHistory,
  ReadCatalogModel,
  SearchCatalog,
  WithdrawByOperator,
} from '../application/Catalog.js';
import { documentToDto } from './http.js';

/** How long the edge keeps a public answer (#356): short, so a change of the model shows soon. */
export const PUBLIC_MAX_AGE_SECONDS = 60;

/**
 * How long past that the edge still answers what it holds while it asks for a
 * fresh one (#420), so the person who arrives after the minute does not wait
 * for a function nobody called in a while. Publishing and withdrawing empty
 * the edge, so nothing withdrawn is answered from it.
 */
export const PUBLIC_STALE_SECONDS = 300;

/** The most models one page of the search answers (#432). */
export const MAX_PAGE = 50;

export interface PublicCatalogUseCases {
  readonly search: () => SearchCatalog;
  readonly readModel: () => ReadCatalogModel;
  readonly readContents: () => ReadCatalogContents;
  readonly readHistory: () => ReadCatalogHistory;
}

function fail(c: Context, error: DomainError): Response {
  return c.json({ code: error.code, message: error.message }, httpStatusFor(error) as 400);
}

function cached(c: Context, body: object): Response {
  c.header(
    'cache-control',
    `public, max-age=${PUBLIC_MAX_AGE_SECONDS}, stale-while-revalidate=${PUBLIC_STALE_SECONDS}`,
  );
  return c.json(body, 200);
}

export function createPublicCatalogRoutes(useCases: PublicCatalogUseCases): Hono {
  const app = new Hono();

  app.get('/', async (c) => {
    const language = c.req.query('language')?.trim() || null;
    const asked = c.req.query('limit');
    const limit = asked === undefined ? undefined : Number(asked);
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE)) {
      return fail(c, DomainError.validation(`A page holds from 1 to ${MAX_PAGE} models`));
    }
    // Every tag asked, `tag=` once each (#651): a model answers every one, and
    // a key and a colon alone answers every value of the key.
    const filters: string[] = [];
    for (const written of c.req.queries('tag') ?? []) {
      const filter = readTagFilter(written);
      if (filter === null) {
        return fail(
          c,
          DomainError.validation(
            `"${written}" is no tag: a tag is a word or key:value, or a key and a colon alone`,
          ),
        );
      }
      filters.push(filter);
    }
    const found = await useCases.search().execute({
      text: c.req.query('q') ?? '',
      language,
      tagged: filters.length > 0 ? (tags) => tagsMatchAll(filters, tags) : undefined,
      limit,
      cursor: c.req.query('cursor') ?? null,
    });
    return cached(c, found);
  });

  app.get('/:p', async (c) => {
    const read = await useCases.readModel().execute(c.req.param('p'));
    return read.ok ? cached(c, read.value) : fail(c, read.error);
  });

  /** The model notebook as it stands, read whole (#431). */
  app.get('/:p/contents', async (c) => {
    const read = await useCases.readContents().execute(c.req.param('p'));
    if (!read.ok) return fail(c, read.error);
    const { model, document, references } = read.value;
    return cached(c, {
      model,
      objective: model.objective,
      description: model.description,
      audience: model.audience,
      parameters: model.parameters,
      basedOn: model.basedOn,
      ...documentToDto(document),
      references,
    });
  });

  /** What changed in it, the newest first: when and what, never who (#431). */
  app.get('/:p/history', async (c) => {
    const read = await useCases.readHistory().execute(c.req.param('p'));
    return read.ok ? cached(c, read.value) : fail(c, read.error);
  });

  return app;
}

/** Who calls a route of the platform: a person, and whether they are its administrator. */
export interface PlatformCaller extends CatalogOperator {
  readonly userId: UserId;
}

export interface PlatformCatalogUseCases {
  readonly withdraw: (operator: CatalogOperator) => WithdrawByOperator;
}

/**
 * The route of the platform over the community catalog (RN-PRT-100): its
 * administrator withdraws a published model by the public identifier the
 * catalog shows, saying why. Its session carries no subscription (INV-12): the
 * entry names the one the withdrawal writes in, and no note is read. Anybody
 * else meets a 404, as on every route of the platform.
 */
export function createPlatformCatalogRoutes(
  useCases: PlatformCatalogUseCases,
): Hono<{ Variables: { platformCaller: PlatformCaller } }> {
  const app = new Hono<{ Variables: { platformCaller: PlatformCaller } }>();

  app.post('/:p/withdraw', async (c) => {
    const caller = c.get('platformCaller');
    if (!caller.isPlatformAdmin) return fail(c, DomainError.forbidden('Not found'));
    const body = operatorWithdrawalRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) {
      return fail(
        c,
        DomainError.validation(
          `A withdrawal says why, in 1 to ${WITHDRAWAL_REASON_MAX} characters: the owner reads it`,
        ),
      );
    }
    const withdrawn = await useCases.withdraw(caller).execute({
      publicId: c.req.param('p'),
      reason: body.data.reason,
      by: Authorship.byHuman(caller.userId),
    });
    return withdrawn.ok ? c.body(null, 204) : fail(c, withdrawn.error);
  });

  return app;
}
