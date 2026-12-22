/**
 * Primitive schemas shared by the event contracts and the API DTOs.
 *
 * Zod lives on the edge and in the contracts, never inside the domain: the
 * domain validates through its own value objects, and duplicating that here
 * would create two sources of truth for the same rule.
 */

import { z } from 'zod';

/**
 * An identifier, read in either case and carried in its canonical upper-case
 * form: Crockford base32 is case-insensitive, and the web writes identifiers in
 * lower case in its addresses (#247).
 */
export const ulidSchema = z
  .string()
  .regex(/^[0-9A-HJKMNP-TV-Z]{26}$/i, 'Not a ULID')
  .transform((value) => value.toUpperCase());
export const userIdSchema = z.string().min(1).max(128);
export const slugSchema = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Not a slug');
export const positionSchema = z.string().regex(/^[a-zA-Z][0-9A-Za-z]*$/, 'Not a position');
export const instantSchema = z.string().datetime({ offset: false });
export const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

export const roleSchema = z.enum(['NONE', 'VIEWER', 'EDITOR', 'OWNER']);
export const membershipRoleSchema = z.enum(['EDITOR', 'VIEWER']);
export const notebookRoleLimitSchema = z.literal('VIEWER');

export const subscriptionStatusSchema = z.enum([
  'pending_approval',
  'trial',
  'active',
  'rejected',
  'suspended',
  'canceled',
]);

/**
 * The commercial shape of a subscription: what it is, and how much it may
 * store (RN-SUB-019). The list is an enum rather than free text so a new one
 * is a deliberate change on both ends of the contract. `free` is the one
 * subscription of the open edition that every person without one of their own
 * reads (#705): nobody asks for it and nobody is moved into it by a plan.
 * `enterprise` is the one subscription of an organization's installation, and
 * the type of every member's storage linked to it (#707): nobody asks for it
 * either, and no plan moves a subscription into or out of it.
 */
export const subscriptionTypeSchema = z.enum(['individual', 'free', 'enterprise']);

/**
 * The free subscription of an open installation (#705): one per installation,
 * at a fixed identifier, so that no table, variable or lookup has to say where
 * it is. It is a ULID like every other, and perpetual like every other (INV-11).
 */
export const FREE_SUBSCRIPTION_ID = '0000000000000000000000FREE';

/**
 * Who holds the free subscription: the platform, and no person. No account of
 * the pool is ever named so, and every write the platform makes in it carries
 * this identifier as its author (INV-07).
 */
export const PLATFORM_USER_ID = 'platform';

/**
 * The enterprise subscription of an organization's installation (#707): one
 * per installation, at a fixed identifier, held by the platform. Each member
 * writes in a storage of their own, a subscription linked to it.
 */
export const ENTERPRISE_SUBSCRIPTION_ID = '00000000000000000000000ENT';

/** The code of a request refused by the daily limit of the free subscription (#705). */
export const FREE_DAILY_LIMIT = 'FREE_DAILY_LIMIT';

/** Declared, not enforced yet: no write is refused for exceeding it. */
export const storageQuotaSchema = z.enum(['50MB', '500MB', '1GB', '2GB']);

/** The pointer that links DynamoDB to S3 (INV-04). */
export const contentRefSchema = z.object({
  contentId: ulidSchema,
  versionId: z.string().min(1),
  sha256: sha256Schema,
  bytes: z.number().int().nonnegative(),
});

export const agentIdentitySchema = z.object({
  clientId: z.string().min(1).max(512),
  clientName: z.string().min(1).max(200),
});

/** Who wrote it: the human, and the agent when there was one (RN-KNW-026). */
export const authorshipSchema = z.object({
  userId: userIdSchema,
  agent: agentIdentitySchema.nullable(),
  at: instantSchema,
  /** The Work session an agent's write was made in (#577), absent outside one. */
  workSession: z.string().min(1).max(64).optional(),
  /** The agent profile of the notebook the write was made as (#586), absent when none. */
  agentProfile: z.string().min(1).max(40).optional(),
});

export const contentRoleSchema = z.enum(['body', 'guidance', 'template']);

export const removalPolicySchema = z.enum(['CASCADE', 'REJECT_IF_NOT_EMPTY']);

export type Role = z.infer<typeof roleSchema>;
export type MembershipRole = z.infer<typeof membershipRoleSchema>;
export type SubscriptionStatusName = z.infer<typeof subscriptionStatusSchema>;
export type SubscriptionTypeName = z.infer<typeof subscriptionTypeSchema>;
export type StorageQuotaName = z.infer<typeof storageQuotaSchema>;
export type ContentRefDto = z.infer<typeof contentRefSchema>;
export type AuthorshipDto = z.infer<typeof authorshipSchema>;
export type AgentIdentityDto = z.infer<typeof agentIdentitySchema>;
export type ContentRoleName = z.infer<typeof contentRoleSchema>;
export type RemovalPolicyName = z.infer<typeof removalPolicySchema>;
