/**
 * The community catalog, joined where its parts meet (#360): its entries in
 * the portability table, whether the subscription an entry names grants
 * access, and the edge cache of the public route. Shared by the API, the
 * public handler and the in-memory wiring of the tests. An author withdraws a
 * model, and so does the operator of the installation, saying why
 * (RN-PRT-100); nobody reports one (#439).
 */

import { CloudFrontClient, CreateInvalidationCommand } from '@aws-sdk/client-cloudfront';
import { GetCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { ulid } from '@memorysmithapp/kernel';
import type {
  PlatformCatalogUseCases,
  PublicCatalogUseCases,
} from '@memorysmithapp/svc-portability/adapters/catalog-http';
import {
  ReadCatalogContents,
  ReadCatalogHistory,
  ReadCatalogModel,
  SearchCatalog,
  WithdrawByOperator,
  type OperatorWithdrawalDependencies,
  type CatalogCache,
  type CatalogReading,
  type ReadingOf,
  type SubscriptionAccess,
} from '@memorysmithapp/svc-portability/application/catalog';
import type { CatalogStore } from '@memorysmithapp/svc-portability/domain/catalog';
import type { ModelStore } from '@memorysmithapp/svc-portability/domain/model';

/** Only trial and active grant access to anybody (RN-SUB-007). */
const GRANTING = new Set(['trial', 'active']);

/**
 * Whether a subscription grants access, read as its status and nothing else:
 * the public handler is granted that one attribute of the access table.
 */
export class DynamoSubscriptionAccess implements SubscriptionAccess {
  constructor(
    private readonly db: DynamoDBDocumentClient,
    private readonly accessTable: string,
  ) {}

  async grants(subscriptionId: string): Promise<boolean> {
    const found = await this.db.send(
      new GetCommand({
        TableName: this.accessTable,
        Key: { PK: `S#${subscriptionId}`, SK: 'META' },
        ProjectionExpression: '#status',
        ExpressionAttributeNames: { '#status': 'status' },
      }),
    );
    return GRANTING.has(String(found.Item?.['status'] ?? ''));
  }
}

/** The edge cache of the public route, emptied whole of the catalog on a withdrawal. */
export class CloudFrontCatalogCache implements CatalogCache {
  constructor(
    private readonly distributionId: string,
    private readonly cloudfront: CloudFrontClient = new CloudFrontClient({}),
  ) {}

  async invalidate(): Promise<void> {
    await this.cloudfront.send(
      new CreateInvalidationCommand({
        DistributionId: this.distributionId,
        InvalidationBatch: {
          CallerReference: ulid(),
          // The search lists every model, so a withdrawal reaches past its own page.
          Paths: { Quantity: 1, Items: ['/public/catalog*'] },
        },
      }),
    );
  }
}

/**
 * Whether this installation keeps a community catalog. An installation turns
 * it off with `COMMUNITY=off`, which its delivery writes; absent, it is on, as
 * it was before an installation could choose.
 */
export function communityOf(variables: Readonly<Record<string, string | undefined>>): boolean {
  return variables['COMMUNITY'] !== 'off';
}

/**
 * The paths of the community, refused with a 404 where it is off: what anybody
 * reads of the catalog, publishing and withdrawing, the operator's withdrawal
 * included, creating a notebook from a published model, and a person's tags on
 * published models.
 */
const COMMUNITY_PATH =
  /^\/(?:public\/catalog(?:\/|$)|portability\/catalog\/|portability\/models\/[^/]+\/publication\/?$|access\/platform\/catalog\/|knowledge\/community-tags(?:\/|$))/;

export function isCommunityPath(path: string): boolean {
  return COMMUNITY_PATH.test(path);
}

/**
 * The catalog as an installation with its community off holds it: what was
 * published stays stored and unreachable, so a model reads as unpublished and
 * nothing is found, and it comes back as it was if the community is turned on
 * again. Removing still reaches the store, so deleting a model notebook takes
 * its entry with it (INV-08); writing a new entry is refused.
 */
export function closedCatalog(store: CatalogStore): CatalogStore {
  return {
    get: async () => null,
    list: async () => [],
    put: async () => {
      throw new Error('The community is off in this installation: nothing is published');
    },
    remove: (publicId) => store.remove(publicId),
  };
}

/** Where there is no edge, as on a workstation and in the tests. */
export const NO_EDGE_CACHE: CatalogCache = { invalidate: async () => undefined };

/** What reads the catalog for anybody, over the same use cases everywhere. */
export function publicCatalogUseCasesOf(
  reading: CatalogReading,
  readingOf: ReadingOf,
): PublicCatalogUseCases {
  return {
    search: () => new SearchCatalog(reading),
    readModel: () => new ReadCatalogModel(reading),
    readContents: () => new ReadCatalogContents({ ...reading, readingOf }),
    readHistory: () => new ReadCatalogHistory({ ...reading, readingOf }),
  };
}

/**
 * What the platform administrator does to the catalog (RN-PRT-100), over the
 * same use case everywhere: the entry, the edge, and the model and the outbox
 * of the subscription the entry names.
 */
export function platformCatalogUseCasesOf(
  deps: OperatorWithdrawalDependencies,
): PlatformCatalogUseCases {
  return { withdraw: (operator) => new WithdrawByOperator(deps, operator) };
}

/**
 * A model notebook was deleted (#360): its catalog entry goes first, so the
 * public route stops answering before the model is forgotten.
 */
export async function forgetPublication(
  deps: {
    readonly models: ModelStore;
    readonly catalog: CatalogStore;
    readonly cache: CatalogCache;
  },
  notebookId: string,
): Promise<void> {
  const model = await deps.models.get(notebookId);
  if (!model?.publicId) return;
  await deps.catalog.remove(model.publicId);
  await deps.cache.invalidate(model.publicId);
}
