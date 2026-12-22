/**
 * DTOs of svc-access.
 *
 * No route takes a subscriptionId: it always comes from the token (RN-SUB-002).
 * The one endpoint that names a subscription is the explicit switch of the
 * active one, which is a session operation and not a business operation
 * (RN-SUB-013).
 */

import { z } from 'zod';
import {
  agentIdentitySchema,
  instantSchema,
  membershipRoleSchema,
  roleSchema,
  storageQuotaSchema,
  subscriptionStatusSchema,
  subscriptionTypeSchema,
  ulidSchema,
  userIdSchema,
  notebookRoleLimitSchema,
} from '../common.js';

/**
 * Where the face beside a person comes from (RN-ACC-022). A URL they type is
 * not among them: an avatar renders on every screen, for every member, without
 * anybody opening anything, so a host of their own would be disclosed to
 * everyone who ever draws it (RN-DSC-040).
 */
export const avatarSourceSchema = z.enum(['gravatar', 'initials', 'upload']);

/** The types a picture is kept as: the three every browser draws without executing anything. */
export const PICTURE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;

/**
 * The profile the person edits (RN-ACC-021). The e-mail is here to be SHOWN:
 * it is what they sign in with and the key every message goes to, and changing
 * it is another delivery with another rule.
 */
export const profileSchema = z.object({
  email: z.string().email(),
  name: z.string(),
  avatar: avatarSourceSchema,
  /** The uploaded picture as a data URL, or null when no picture was sent. */
  picture: z.string().nullable(),
});

export const editProfileRequestSchema = z.object({
  name: z.string(),
  avatar: avatarSourceSchema,
});

/**
 * The picture, inline and base64, because the interface has already drawn it
 * down to a side that fits in a request: an upload that asks the browser to
 * perform a PUT of its own is one more door for one small image.
 */
export const setPictureRequestSchema = z.object({
  mime: z.enum(PICTURE_MIME_TYPES),
  bytes: z.string().min(1),
});

/**
 * A CHANGE and not a recovery (RN-ACC-023): the current password proves the
 * person in front of the screen, where a code sent to a mailbox proves the
 * mailbox.
 */
export const changePasswordRequestSchema = z.object({
  current: z.string().min(1),
  next: z.string().min(1),
});

/**
 * The session the change hands back (#331). Ending every other session revokes
 * the refresh token of this one too, so the change signs this session in again
 * with the new password and answers its tokens, which the screen keeps: the
 * session the person changed it from stays open, as RN-ACC-023 says. Null when
 * that sign-in failed, and then this session ends at its next refresh.
 */
export const changedPasswordSchema = z.object({
  session: z
    .object({
      accessToken: z.string().min(1),
      idToken: z.string().min(1),
      refreshToken: z.string().min(1),
      expiresIn: z.number().int().positive(),
    })
    .nullable(),
});

/** One link between a user and a subscription (INV-01). */
export const subscriptionLinkSchema = z.object({
  subscriptionId: ulidSchema,
  status: subscriptionStatusSchema,
  type: subscriptionTypeSchema,
  quota: storageQuotaSchema,
  /**
   * The same ceiling as a number, so the UI never has to know whether "500MB"
   * means 500 × 1024² or 500 × 10⁶. One side owns that conversion, and it is
   * the side that owns the quota.
   */
  quotaBytes: z.number().int().positive(),
  isOwner: z.boolean(),
  isDefault: z.boolean(),
  joinedAt: instantSchema,
});

/**
 * Everything the SPA needs to render its shell in one call: who the user is,
 * which subscription the session acts for, and with which role. The UI hides
 * the member list while there is only the owner, and hides the subscription
 * switcher while there is only one link (PP8).
 */
export const sessionSchema = z.object({
  user: z.object({
    userId: userIdSchema,
    email: z.string().email(),
    name: z.string(),
    isPlatformAdmin: z.boolean(),
    /**
     * Where the face beside this person comes from, and the picture itself
     * when they uploaded one (RN-ACC-022). It rides on the session because
     * every screen draws it and none of them should have to ask.
     */
    avatar: avatarSourceSchema,
    picture: z.string().nullable(),
  }),
  activeSubscription: subscriptionLinkSchema.nullable(),
  subscriptions: z.array(subscriptionLinkSchema),
  /**
   * The role of this user in the ACTIVE subscription, already resolved: OWNER
   * for the holder, EDITOR or VIEWER for a member, NONE for a session that
   * carries no subscription at all. A per-notebook ceiling can lower it, never
   * raise it (RN-ACC-011), and that lives with the notebook.
   */
  role: roleSchema,
  /**
   * Bytes of live content the active subscription is storing (RN-SUB-021),
   * null when the session carries no subscription. Paired with the `quota` of
   * the active link, it is what lets the shell show how much room is left.
   */
  usedBytes: z.number().int().nonnegative().nullable(),
  /**
   * Whether this person has already been shown what the product is (#167).
   * The interface opens the welcome surface when it is false, and records it
   * so the next sign-in opens the dashboard instead.
   */
  welcomeSeen: z.boolean(),
  /**
   * The edition of the installation (#705): `open` signs in only through the
   * social providers and keeps a free subscription; `enterprise` signs in
   * through the organization's provider or the accounts of its tools.
   */
  edition: z.enum(['open', 'enterprise']),
  /**
   * True only on the open edition, for a person holding no link at all whom
   * the ceiling of seats of the free subscription refused (#705).
   */
  freePlacesTaken: z.boolean(),
  /**
   * Whether the storage this session acts for is a member's storage of the
   * enterprise subscription (#707): its link says `enterprise`, and the
   * interface shows the members of the organization to share with.
   */
  inEnterprise: z.boolean(),
});

/**
 * A member of the enterprise subscription, as every other member sees them
 * (#707, RN-ACC-046): who they are and their face, never their notebooks,
 * activity or usage. The name and the picture are the ones the session of
 * that member shows.
 */
export const enterpriseMemberSchema = z.object({
  userId: userIdSchema,
  email: z.string().email(),
  name: z.string().nullable(),
});

/**
 * The face of a member, asked apart from the list (#738): the picture as a
 * data URL, or null when the member has none of their own.
 */
export const enterpriseMemberFaceSchema = z.object({
  userId: userIdSchema,
  picture: z.string().nullable(),
  avatarSource: avatarSourceSchema,
});

export const enterpriseMemberFaceListSchema = z.object({
  faces: z.array(enterpriseMemberFaceSchema),
});

/** A page of the members (#738), and the cursor of the next one, or null at the end. */
export const enterpriseMemberListSchema = z.object({
  members: z.array(enterpriseMemberSchema),
  next: z.string().nullable(),
});

/** The enterprise subscription, to the platform administrator (#707). */
export const platformEnterpriseSchema = z.object({
  subscriptionId: ulidSchema,
  status: subscriptionStatusSchema,
  /** The members who signed in at least once and were not taken away. */
  members: z.number().int().nonnegative(),
});

/** One member and their storage, to the platform administrator (#707). */
export const platformEnterpriseMemberSchema = z.object({
  userId: userIdSchema,
  email: z.string(),
  name: z.string().nullable(),
  storageId: ulidSchema,
  /** The status of the member's storage, which their own suspension sets. */
  status: subscriptionStatusSchema,
  quota: storageQuotaSchema,
  joinedAt: instantSchema,
  removedAt: instantSchema.nullable(),
});

export const platformEnterpriseMemberListSchema = z.object({
  members: z.array(platformEnterpriseMemberSchema),
});

export const migrateEnterpriseRequestSchema = z.object({ apply: z.boolean() });

/**
 * What the migration of an installation's individual subscriptions does, or
 * would do with `apply: false` (#707): the storages it links, and the
 * subscriptions of platform administrators it leaves for them to cancel.
 */
export const enterpriseMigrationSchema = z.object({
  linked: z.array(z.object({ storageId: ulidSchema, ownerEmail: z.string() })),
  platformAdministrators: z.array(z.object({ subscriptionId: ulidSchema, ownerEmail: z.string() })),
});

/** Bytes and how many, for one kind of what a subscription stores (#197). */
export const usageShareSchema = z.object({
  count: z.number().int().nonnegative(),
  bytes: z.number().int().nonnegative(),
});

/**
 * What fills the space of the active subscription (#197), read from counters
 * and never from content. `byType` is about the subscription, which is what
 * the quota is about, and adds up to `usedBytes`: the current revision of each
 * note, the files, the rows of the Tables, the kept exports, the room open uploads reserve as
 * `transit`, and the Guidance and Templates together as `others`. A revision
 * that is no longer current costs nothing and is only counted, in
 * `counts.revisions`.
 *
 * `notebooks` lists only the notebooks the requester sees (a hidden one would
 * answer 404), largest first, so they may add up to less than the total: for
 * anyone but the owner, and for the owner too when an export or an upload
 * outlived its notebook. What they leave is drawn as one line that names no
 * notebook (RN-PRT-029), which is the rule, not a defect.
 */
export const subscriptionUsageSchema = z.object({
  usedBytes: z.number().int().nonnegative(),
  quotaBytes: z.number().int().positive(),
  byType: z.object({
    notes: usageShareSchema,
    files: usageShareSchema,
    /** The Tables, and the bytes of their rows (#366). */
    tables: usageShareSchema,
    exports: usageShareSchema,
    /** The room open uploads reserve, by their declared size (RN-SUB-025). */
    transit: usageShareSchema,
    others: usageShareSchema,
  }),
  counts: z.object({
    notebooks: z.number().int().nonnegative(),
    folders: z.number().int().nonnegative(),
    revisions: z.number().int().nonnegative(),
  }),
  notebooks: z.array(
    z.object({
      notebookId: ulidSchema,
      name: z.string(),
      bytes: z.number().int().nonnegative(),
      notes: z.number().int().nonnegative(),
      folders: z.number().int().nonnegative(),
      files: z.number().int().nonnegative(),
      tables: z.number().int().nonnegative(),
      exports: z.number().int().nonnegative(),
      /** Open uploads going to this notebook, whose room its bytes include (RN-SUB-025). */
      uploads: z.number().int().nonnegative(),
    }),
  ),
});

export const switchSubscriptionRequestSchema = z.object({
  subscriptionId: ulidSchema,
});

/**
 * The languages the product writes to an account in (RN-ACC-018): every message
 * it sends that account is written in the one recorded on it.
 */
export const accountLocaleSchema = z.enum(['pt_BR', 'en_US']);

/** The language the person chose in the interface, recorded on their account. */
export const chooseLanguageRequestSchema = z.object({
  locale: accountLocaleSchema,
});

/**
 * Type and quota are the commercial shape of the subscription, chosen when it
 * is asked for. Both default on the server, so a request with no body at all
 * still asks for a valid subscription.
 *
 * A subscription HAS NO NAME. What identifies it is its perpetual id, and who
 * holds it is the owner: a name would be one more thing to keep in sync with
 * nothing to keep it honest.
 */
export const requestSubscriptionRequestSchema = z.object({
  type: subscriptionTypeSchema.optional(),
  /** The smallest is given by an invitation, and never asked for (#741). */
  quota: storageQuotaSchema.exclude(['50MB']).optional(),
});

export const memberSchema = z.object({
  userId: userIdSchema,
  email: z.string().email(),
  name: z.string(),
  role: membershipRoleSchema,
  invitedBy: userIdSchema.nullable(),
  joinedAt: instantSchema,
});

export const changeMemberRoleRequestSchema = z.object({
  role: membershipRoleSchema,
});

export const transferOwnershipRequestSchema = z.object({
  toUserId: userIdSchema,
});

export const setNotebookRoleLimitRequestSchema = z.object({
  limit: notebookRoleLimitSchema,
});

/**
 * The platform queue. Metadata only: never a notebook name, never content
 * (RN-SUB-003). The projection of GSI2 is exactly this
 * list of fields, and widening it is a privacy decision.
 */
export const platformSubscriptionSchema = z.object({
  subscriptionId: ulidSchema,
  ownerEmail: z.string().email(),
  status: subscriptionStatusSchema,
  type: subscriptionTypeSchema,
  quota: storageQuotaSchema,
  requestedAt: instantSchema,
  memberCount: z.number().int().nonnegative(),
});

export const approveSubscriptionRequestSchema = z.object({
  status: z.enum(['trial', 'active']),
});

export const rejectSubscriptionRequestSchema = z.object({
  /** Mandatory, and kept with the subscription (RN-SUB-009). */
  reason: z.string().min(1).max(1000),
});

/**
 * The administrative override: it sets the status to whatever it names, with
 * no transition machine in the way. It exists for operating an environment,
 * never for the ordinary review path, which is approve / reject / suspend /
 * reactivate above (RN-SUB-018).
 */
export const setSubscriptionStatusRequestSchema = z.object({
  status: subscriptionStatusSchema,
});

/** Either half may be omitted, and then it keeps the value it already had. */
export const changeSubscriptionPlanRequestSchema = z.object({
  type: subscriptionTypeSchema.optional(),
  quota: storageQuotaSchema.optional(),
});

/**
 * What the connector proxy asks Access to record when it hands out a token
 * (ADR-009).
 *
 * No Cognito token can say which connector it was issued to: every token of the
 * proxy carries the proxy's own app client, and no trigger may change that
 * claim. The proxy is the one party that sees the connector and the token
 * together, at `/token`, so it binds the two there, and the core reads the
 * binding whenever the token writes (RN-AGT-001).
 *
 * The access token travels so that Access verifies it and takes the
 * subscription and the identifier of the token from its own claims, never from
 * this body. The refresh token never travels: only its SHA-256, which is what a
 * later refresh is matched by.
 */
const tokenHashSchema = z.string().regex(/^[a-f0-9]{64}$/);

/**
 * The addresses a connection was allowed at when they matched no assistant
 * MemorySmith knows (#708, RN-AGT-090), as the consent page showed them: the
 * host the client is published at and the one its access is sent to, each
 * with its scheme whenever it is not https.
 */
export const unexpectedAddressesSchema = z.object({
  publishedAt: z.string().min(1).max(300),
  sentTo: z.string().min(1).max(300),
});

export const connectorBindingRequestSchema = z.discriminatedUnion('grant', [
  z.object({
    grant: z.literal('authorization_code'),
    accessToken: z.string().min(1),
    connector: agentIdentitySchema,
    refreshTokenHash: tokenHashSchema.nullable(),
    /** Present when the person allowed the connector at addresses no known assistant has. */
    unexpectedAddresses: unexpectedAddressesSchema.nullable().optional(),
  }),
  z.object({
    grant: z.literal('refresh_token'),
    accessToken: z.string().min(1),
    refreshTokenHash: tokenHashSchema,
    /** Present when Cognito rotated the refresh token on this exchange. */
    rotatedRefreshTokenHash: tokenHashSchema.nullable(),
  }),
]);

/** The connector a session acts through, which is how `whoami` names it. */
export const connectorSchema = agentIdentitySchema;

/**
 * An assistant connected to the person's account (#695): one authorization of
 * one connector, from the sign-in that created it until it is disconnected.
 * Connecting the same assistant again is another connection.
 */
export const connectionSchema = z.object({
  connectionId: z.string(),
  /** The connector, by the name it registered with. */
  clientName: z.string(),
  /** The address the connector registered from, its CIMD client id. */
  clientId: z.string(),
  connectedAt: z.string(),
  /** The last time it renewed its access, which it does about every hour it is used. */
  lastUsedAt: z.string(),
  /**
   * The addresses it was allowed at, when they matched no assistant
   * MemorySmith knows (#708); null when they did, or when it connected before
   * the list existed.
   */
  unexpectedAddresses: unexpectedAddressesSchema.nullable(),
});

export const connectionListSchema = z.object({ connections: z.array(connectionSchema) });

/**
 * What the core answers a request made through a connection the person
 * disconnected: 401, so the assistant asks the person to connect again.
 */
export const CONNECTION_REVOKED = 'CONNECTION_REVOKED';

/**
 * A share of a notebook with a person who holds another subscription
 * (RN-ACC-024 to RN-ACC-030). The notebook stays under the subscription that
 * owns it; the share is the one door through that boundary, and it opens only
 * when the person it names accepts it.
 *
 * Its profile is what it grants (#347): a `reader` reads and exports; a
 * `content-editor` also writes the notes, their moves and the files; a
 * `notebook-editor` also maintains the folders, the Guidance and the
 * Templates. A `model-reader` reaches only the model of a notebook declared
 * as one, as it stands, and its history, never the notebook (#355, #431). Sharing, the profiles
 * and deleting the notebook stay with the owner.
 */
export const shareProfileSchema = z.enum([
  'model-reader',
  'reader',
  'content-editor',
  'notebook-editor',
]);

/** Where a share stands, as its owner sees it. */
export const shareStateSchema = z.enum(['pending', 'accepted', 'rejected', 'left']);

/**
 * Sharing a notebook with an e-mail. The answer is the same whether or not that
 * e-mail has an account, so the door cannot be used to find out who is a
 * customer (RN-ACC-025).
 */
export const shareNotebookRequestSchema = z.object({
  email: z.string().min(1),
  /** A reader when absent, which is what a share was before the profiles. */
  profile: shareProfileSchema.default('reader'),
  /**
   * Sharing a notebook declared as a model distributes it under CC0 1.0, which
   * its owner accepts once, on the first distribution (#355, #357).
   */
  acceptLicence: z.boolean().optional(),
  /**
   * In the open edition, invites an e-mail that has no subscription (#741).
   * Without it such an e-mail is refused with the reason `NO_SUBSCRIPTION`,
   * which the interface turns into the question.
   */
  invite: z.boolean().optional(),
  /** The language of the message, which is the one of whoever invites. */
  locale: z.string().optional(),
});

/** Why sharing or inviting was refused, in `details.reason` (#741). */
export const INVITATION_REFUSALS = [
  'NO_SUBSCRIPTION',
  'NOT_INVITABLE',
  'DAILY_EMAILS',
  'SENT_TODAY',
  'TOO_MANY_OFFERS',
] as const;
export type InvitationRefusal = (typeof INVITATION_REFUSALS)[number];

/** An e-mail a notebook is offered to, invited and not in yet (#741). */
export const notebookInvitationSchema = z.object({
  /** What names it in the routes: a digest of the address. */
  invitee: z.string(),
  email: z.string(),
  profile: shareProfileSchema,
  invitedAt: instantSchema,
  expiresAt: instantSchema,
  expired: z.boolean(),
});

/** An invitation a person made, and what became of it (#741, RN-SUB-039). */
export const memberInvitationSchema = z.object({
  invitationId: ulidSchema,
  /** Null once erased, 30 days after an invitation nobody accepted expired. */
  email: z.string().nullable(),
  notebookName: z.string(),
  invitedAt: instantSchema,
  expiresAt: instantSchema,
  outcome: z.enum(['waiting', 'joined', 'expired', 'canceled']),
  joinedAt: instantSchema.nullable(),
});

/** The public route an address asks for no other invitation on (#741). */
export const INVITATION_REFUSALS_ROUTE = '/public/invitation-refusals';

/**
 * The owner changes what a share grants. A reduction applies at once; an
 * increase of an accepted share waits for the grantee's renewed acceptance,
 * the accepted profile applying until then.
 */
export const changeShareProfileRequestSchema = z.object({
  profile: shareProfileSchema,
  acceptLicence: z.boolean().optional(),
});

/** One person a notebook is shared with, in the owner's Share dialog. */
export const outgoingShareSchema = z.object({
  notebookId: ulidSchema,
  granteeUserId: userIdSchema,
  granteeEmail: z.string(),
  profile: shareProfileSchema,
  /** An increase offered on an accepted share, waiting for the grantee. */
  pendingProfile: shareProfileSchema.nullable(),
  state: shareStateSchema,
  sharedAt: instantSchema,
  answeredAt: instantSchema.nullable(),
});

/**
 * A notebook shared with the person asking, as their Home draws it. A pending
 * one carries only its name and description (RN-ACC-026); an accepted one
 * carries what a card shows.
 */
export const incomingShareSchema = z.object({
  notebookId: ulidSchema,
  name: z.string(),
  description: z.string(),
  ownerEmail: z.string(),
  profile: shareProfileSchema,
  /** An increase the owner offered, waiting for this person's answer. */
  pendingProfile: shareProfileSchema.nullable(),
  state: z.enum(['pending', 'accepted']),
  sharedAt: instantSchema,
  noteCount: z.number().int().nonnegative().nullable(),
  updatedAt: instantSchema.nullable(),
  /** The notebook's own tags (#601): none while the share waits for an answer. */
  tags: z.array(z.string()),
});

/** Leaving a notebook shared with me, and whether its owner is told (RN-ACC-028). */
export const leaveShareRequestSchema = z.object({
  notifyOwner: z.boolean(),
});

/**
 * What the notifications button lists (RN-ACC-029): every change of a share,
 * told to the other side. `shared` and `increase` wait for an answer; the others
 * are read and dismissed.
 */
export const notificationSchema = z.object({
  kind: z.enum(['shared', 'increase', 'revoked', 'accepted', 'rejected', 'left']),
  notebookId: ulidSchema,
  /** The name of the notebook, or null when it can no longer be read. */
  notebookName: z.string().nullable(),
  /** Who did it: the owner for `shared` and `revoked`, the grantee otherwise. */
  person: z.string(),
  /** The grantee, on the notices of the owner, which is how one is dismissed. */
  granteeUserId: userIdSchema.nullable(),
  at: instantSchema,
});

export const notificationListSchema = z.object({
  notifications: z.array(notificationSchema),
});

export type SubscriptionLinkDto = z.infer<typeof subscriptionLinkSchema>;
export type SessionDto = z.infer<typeof sessionSchema>;
export type EnterpriseMemberDto = z.infer<typeof enterpriseMemberSchema>;
export type EnterpriseMemberListDto = z.infer<typeof enterpriseMemberListSchema>;
export type EnterpriseMemberFaceDto = z.infer<typeof enterpriseMemberFaceSchema>;
export type EnterpriseMemberFaceListDto = z.infer<typeof enterpriseMemberFaceListSchema>;
export type PlatformEnterpriseDto = z.infer<typeof platformEnterpriseSchema>;
export type PlatformEnterpriseMemberDto = z.infer<typeof platformEnterpriseMemberSchema>;
export type PlatformEnterpriseMemberListDto = z.infer<typeof platformEnterpriseMemberListSchema>;
export type MigrateEnterpriseRequest = z.infer<typeof migrateEnterpriseRequestSchema>;
export type EnterpriseMigrationDto = z.infer<typeof enterpriseMigrationSchema>;
export type MemberDto = z.infer<typeof memberSchema>;
export type PlatformSubscriptionDto = z.infer<typeof platformSubscriptionSchema>;
export type SwitchSubscriptionRequest = z.infer<typeof switchSubscriptionRequestSchema>;
export type AccountLocaleDto = z.infer<typeof accountLocaleSchema>;
export type AvatarSourceDto = z.infer<typeof avatarSourceSchema>;
export type ProfileDto = z.infer<typeof profileSchema>;
export type EditProfileRequest = z.infer<typeof editProfileRequestSchema>;
export type SetPictureRequest = z.infer<typeof setPictureRequestSchema>;
export type ChangePasswordRequest = z.infer<typeof changePasswordRequestSchema>;
export type ChangedPassword = z.infer<typeof changedPasswordSchema>;
export type ChooseLanguageRequest = z.infer<typeof chooseLanguageRequestSchema>;
export type RequestSubscriptionRequest = z.infer<typeof requestSubscriptionRequestSchema>;
export type ChangeMemberRoleRequest = z.infer<typeof changeMemberRoleRequestSchema>;
export type TransferOwnershipRequest = z.infer<typeof transferOwnershipRequestSchema>;
export type SetNotebookRoleLimitRequest = z.infer<typeof setNotebookRoleLimitRequestSchema>;
export type ApproveSubscriptionRequest = z.infer<typeof approveSubscriptionRequestSchema>;
export type RejectSubscriptionRequest = z.infer<typeof rejectSubscriptionRequestSchema>;
export type SetSubscriptionStatusRequest = z.infer<typeof setSubscriptionStatusRequestSchema>;
export type ChangeSubscriptionPlanRequest = z.infer<typeof changeSubscriptionPlanRequestSchema>;
export type ConnectorBindingRequest = z.infer<typeof connectorBindingRequestSchema>;
export type ConnectorDto = z.infer<typeof connectorSchema>;
export type ConnectionDto = z.infer<typeof connectionSchema>;
export type ConnectionListDto = z.infer<typeof connectionListSchema>;
export type UnexpectedAddressesDto = z.infer<typeof unexpectedAddressesSchema>;
export type UsageShareDto = z.infer<typeof usageShareSchema>;
export type SubscriptionUsageDto = z.infer<typeof subscriptionUsageSchema>;
export type ShareProfileDto = z.infer<typeof shareProfileSchema>;
export type ChangeShareProfileRequest = z.infer<typeof changeShareProfileRequestSchema>;
export type ShareStateDto = z.infer<typeof shareStateSchema>;
export type ShareNotebookRequest = z.input<typeof shareNotebookRequestSchema>;
export type OutgoingShareDto = z.infer<typeof outgoingShareSchema>;
export type NotebookInvitationDto = z.infer<typeof notebookInvitationSchema>;
export type MemberInvitationDto = z.infer<typeof memberInvitationSchema>;
export type IncomingShareDto = z.infer<typeof incomingShareSchema>;
export type LeaveShareRequest = z.infer<typeof leaveShareRequestSchema>;
export type NotificationDto = z.infer<typeof notificationSchema>;
export type NotificationListDto = z.infer<typeof notificationListSchema>;
