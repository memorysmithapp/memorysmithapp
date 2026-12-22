/**
 * The enterprise subscription of an organization's installation and its
 * members (#707), joined where Access meets the identity provider: the names
 * live in the pool, the faces in each member's own storage.
 */

import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { SubscriptionContext } from '@memorysmithapp/kernel';
import {
  DescribeEnterprise,
  JoinEnterprise,
  ListEnterpriseMemberFaces,
  ListEnterpriseMembers,
  ListPlatformEnterpriseMembers,
  MigrateToEnterprise,
  OpenEnterprise,
  RemoveEnterpriseMember,
  type MemberFace,
} from '@memorysmithapp/svc-access/application/enterprise';
import { pictureUrlOf } from '@memorysmithapp/svc-access/application/account';
import { DynamoEnterprise } from '@memorysmithapp/svc-access/adapters/enterprise';
import {
  DynamoAvatarRepository,
  DynamoOnboarding,
  DynamoPlatformAdmin,
  DynamoSubscriptionRepository,
} from '@memorysmithapp/svc-access/adapters/dynamodb';
import { NULL_OUTBOX_SINK } from '@memorysmithapp/svc-access/adapters/items';
import { Email } from '@memorysmithapp/svc-access/domain/values';
import type { AccessRequest, AccessUseCases } from '@memorysmithapp/svc-access/adapters/http';
import type { EnterpriseMember } from '@memorysmithapp/svc-access/domain/ports';

/** What the pool answers about the accounts the enterprise routes name. */
export interface EnterpriseDirectory {
  nameOf(account: Email): Promise<string | null>;
  platformAdministrators(): Promise<{ email: string }[]>;
}

/**
 * The face of a member as their own session shows it: the picture kept in
 * their storage (RN-ACC-046), read under the storage the member's item names
 * and never from a request (INV-01).
 */
export function faceReaderOf(
  db: DynamoDBDocumentClient,
  accessTable: string,
): (member: EnterpriseMember) => Promise<MemberFace> {
  return async (member) => {
    const storage = SubscriptionContext.fromClaims({
      sub: member.userId.value,
      subscription_id: member.storageId.value,
      subscription_status: 'active',
    });
    const avatar = storage.ok
      ? await new DynamoAvatarRepository(storage.value, db, accessTable).find(member.userId)
      : null;
    return { avatarSource: avatar?.source.name ?? 'initials', picture: pictureUrlOf(avatar) };
  };
}

/** The use cases of the enterprise subscription, for an installation of the enterprise edition. */
export function enterpriseUseCasesOf(input: {
  db: DynamoDBDocumentClient;
  accessTable: string;
  directory: EnterpriseDirectory;
}): NonNullable<AccessUseCases['enterprise']> {
  const store = new DynamoEnterprise(input.db, input.accessTable, NULL_OUTBOX_SINK);
  const platform = new DynamoPlatformAdmin(input.db, input.accessTable, NULL_OUTBOX_SINK);
  const administrators = {
    emails: async () =>
      (await input.directory.platformAdministrators()).map((account) => account.email),
  };
  const nameOf = async (email: string) => {
    const parsed = Email.create(email);
    return parsed.ok ? input.directory.nameOf(parsed.value) : null;
  };
  const storageOf = (request: AccessRequest) =>
    request.context
      ? new DynamoSubscriptionRepository(
          request.context,
          input.db,
          input.accessTable,
          NULL_OUTBOX_SINK,
        )
      : null;
  return {
    members: (request) =>
      new ListEnterpriseMembers(storageOf(request), store, administrators, (member) =>
        nameOf(member.email),
      ),
    faces: (request) =>
      new ListEnterpriseMemberFaces(
        storageOf(request),
        store,
        administrators,
        faceReaderOf(input.db, input.accessTable),
      ),
    describe: () => new DescribeEnterprise(store, true),
    open: () => new OpenEnterprise(store, true),
    platformMembers: () => new ListPlatformEnterpriseMembers(store, platform, nameOf, true),
    remove: () => new RemoveEnterpriseMember(store, true),
    migrate: () => new MigrateToEnterprise(store, platform, administrators, true),
  };
}

/** Where an account the platform onboards gets its storage, on the enterprise edition. */
export function joinEnterpriseOf(db: DynamoDBDocumentClient, accessTable: string): JoinEnterprise {
  return new JoinEnterprise(
    new DynamoEnterprise(db, accessTable, NULL_OUTBOX_SINK),
    new DynamoOnboarding(db, accessTable, NULL_OUTBOX_SINK),
  );
}
