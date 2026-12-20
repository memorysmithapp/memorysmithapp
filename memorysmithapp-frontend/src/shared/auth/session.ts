// The session, as the token tells it.
//
// With the backend live, everything here comes from the claims and from
// GET /access/session. Without it, the prototype keeps its simulated session,
// and the screens cannot tell the difference.
//
// The subscription is never chosen by the SPA: it is the claim the token
// carries (RN-SUB-002), and switching it is an explicit call that mints a new
// token (RN-SUB-013).

import { create } from 'zustand';
import type { AvatarSourceDto, SessionDto } from '@memorysmithapp/contracts';
import { claimsOf, readTokens, type AuthConfig } from './oauth';
import { freeStandingOf, type Edition } from './free';
import { ApiError } from '../api/error-mapper';
import { getSession } from '../api/backend';
import i18n from '../../i18n';
import { runtimeConfig } from '../config/runtime-config';

export type SubscriptionState =
  | 'none' // signed in, has not asked for a subscription yet
  | 'pending' // asked, waiting for a platform admin
  | 'blocked' // rejected, suspended or cancelled
  | 'active'; // trial or active: the product is usable

/** The states that keep someone out of the product, and out of a session. */
export type WithoutSubscription = Exclude<SubscriptionState, 'active'>;

/** The commercial shape of the active subscription, as the API declares it. */
export type SubscriptionType = SessionDto['subscriptions'][number]['type'];
export type StorageQuota = SessionDto['subscriptions'][number]['quota'];
export type SubscriptionStatus = SessionDto['subscriptions'][number]['status'];

export interface LiveSession {
  readonly userId: string;
  readonly email: string;
  readonly name: string;
  readonly isPlatformAdmin: boolean;
  readonly subscriptionState: SubscriptionState;
  /**
   * Type, quota and the status as it is spelled, not as it is grouped:
   * `subscriptionState` above answers "does this session reach the product",
   * and `trial` and `active` give it the same answer. The menu shows the
   * subscription the person has, and those two are not the same thing to say.
   */
  readonly subscriptionType: SubscriptionType | null;
  readonly subscriptionQuota: StorageQuota | null;
  /** The same ceiling in bytes, as the API declares it (RN-SUB-019). */
  readonly subscriptionQuotaBytes: number | null;
  /** What the subscription is storing now (RN-SUB-021). */
  readonly usedBytes: number | null;
  readonly subscriptionStatus: SubscriptionStatus | null;
  /** The role in the active subscription, already resolved by the API. */
  readonly role: SessionDto['role'];
  readonly subscriptions: SessionDto['subscriptions'];
  /**
   * Whether this person has already been shown what the product is (#167).
   * The shell opens the welcome surface once when it is false; a session that
   * could not be described answers true, because guessing wrong here means
   * throwing somebody who has been here for months at the front door.
   */
  readonly welcomeSeen: boolean;
  /** Where the face beside this person comes from (#168, RN-ACC-022). */
  readonly avatar: AvatarSourceDto;
  /** The picture they uploaded, as a data URL, when that is the source. */
  readonly picture: string | null;
  /**
   * Whether the account is held through the organization's identity provider
   * (#395), whose password is the organization's: the interface offers no
   * change of a password it does not hold.
   */
  readonly federated: boolean;
  /**
   * The edition of the installation (#705). The open one signs in only through
   * Google and Microsoft, whose name and picture are the account's: the
   * interface offers no profile, picture or password of its own there.
   */
  readonly edition: Edition;
  /** Whether the session acts for the free subscription, which keeps nothing (#705). */
  readonly inFree: boolean;
  /** Whether a subscription of their own was asked for and waits for approval. */
  readonly requested: boolean;
  /** No link at all, because the free places are taken (#705). */
  readonly freePlacesTaken: boolean;
  /**
   * Whether the session acts for a member's own storage in the enterprise
   * subscription (#707): the members of the organization are listed, and
   * offered to share a notebook with.
   */
  readonly inEnterprise: boolean;
}

interface SessionStore {
  session: LiveSession | null;
  loading: boolean;
  /**
   * Whether load() has finished at least once. It is NOT the negation of
   * `loading`: before the first call, nothing is loading and nothing is
   * loaded, and those two states are what a route guard has to tell apart.
   * Reading "no session" during that gap is how a guard bounces a perfectly
   * valid token to the sign-in screen on every page load.
   */
  loaded: boolean;
  error: string | null;
  load: () => Promise<void>;
  /** The welcome was shown; the surface never opens by itself again. */
  markWelcomeSeen: () => void;
  /**
   * What the person just saved about themselves, applied to the shell without
   * asking the API again: the header draws their face on every screen, and a
   * name that only changes on the next page load reads as an edit that did
   * not take (#168).
   */
  applyProfile: (profile: {
    name: string;
    avatar: AvatarSourceDto;
    picture: string | null;
  }) => void;
  clear: () => void;
}

function stateOf(status: string | undefined): SubscriptionState {
  if (!status) return 'none';
  if (status === 'trial' || status === 'active') return 'active';
  if (status === 'pending_approval') return 'pending';
  return 'blocked';
}

export const useLiveSession = create<SessionStore>((set) => ({
  session: null,
  loading: false,
  loaded: false,
  error: null,

  async load(): Promise<void> {
    const tokens = readTokens();
    if (!tokens) {
      set({ session: null, loading: false, loaded: true });
      return;
    }
    set({ loading: true, error: null });

    const claims = claimsOf(tokens.accessToken) ?? claimsOf(tokens.idToken);
    try {
      const dto = await getSession();
      const active =
        dto.activeSubscription ??
        dto.subscriptions.find((link) => link.subscriptionId === claims?.subscriptionId);
      const free = freeStandingOf(dto, active);
      set({
        loading: false,
        loaded: true,
        session: {
          userId: dto.user.userId,
          email: dto.user.email,
          name: dto.user.name,
          isPlatformAdmin: dto.user.isPlatformAdmin,
          // The status in the token is what governs access, and it ages with
          // the token: a suspension takes effect on the next refresh (INV-02).
          subscriptionState: stateOf(claims?.subscriptionStatus ?? active?.status),
          subscriptionType: active?.type ?? null,
          subscriptionQuota: active?.quota ?? null,
          subscriptionQuotaBytes: active?.quotaBytes ?? null,
          // `?? null` and not the value straight: an API that predates the
          // counter answers without the field, and `undefined` reaching the
          // menu would render a bar measuring nothing.
          usedBytes: dto.usedBytes ?? null,
          subscriptionStatus: active?.status ?? null,
          role: dto.role,
          subscriptions: dto.subscriptions,
          welcomeSeen: dto.welcomeSeen ?? true,
          avatar: dto.user.avatar ?? 'gravatar',
          picture: dto.user.picture ?? null,
          // Only the ID token names the linked identities; the access token does not.
          federated: claimsOf(tokens.idToken)?.federated ?? false,
          edition: free.edition,
          inFree: free.inFree,
          requested: free.requested,
          freePlacesTaken: free.placesTaken,
          // An API that predates the enterprise subscription answers without it.
          inEnterprise: dto.inEnterprise ?? false,
        },
      });
    } catch (error) {
      // A failure to AUTHENTICATE is not a degraded session, it is no session
      // (RN-SUB-022). Rebuilding one out of the claims of a token the API has
      // just refused is what let a dead session keep passing the guard: the
      // claims still parse and still say `active` long after the token stops
      // being accepted. Anything else — offline, a 500 — is a session we know
      // exists and cannot describe, and that one still degrades.
      const refused = error instanceof ApiError && error.code === 'UNAUTHENTICATED';
      set({
        loading: false,
        loaded: true,
        error: error instanceof Error ? error.message : 'unknown',
        session:
          claims && !refused
            ? {
                userId: claims.sub,
                email: claims.email ?? '',
                name: claims.name ?? claims.email ?? '',
                isPlatformAdmin: claims.groups.includes('platform-admin'),
                subscriptionState: stateOf(claims.subscriptionStatus),
                subscriptionType: null,
                subscriptionQuota: null,
                subscriptionQuotaBytes: null,
                usedBytes: null,
                subscriptionStatus: null,
                role: 'NONE',
                subscriptions: [],
                welcomeSeen: true,
                avatar: 'gravatar',
                picture: null,
                federated: claims.federated,
                edition: 'enterprise',
                inFree: false,
                requested: false,
                freePlacesTaken: false,
                inEnterprise: false,
              }
            : null,
      });
    }
  },

  applyProfile(profile): void {
    set((state) => (state.session ? { session: { ...state.session, ...profile } } : {}));
  },

  markWelcomeSeen(): void {
    set((state) => (state.session ? { session: { ...state.session, welcomeSeen: true } } : {}));
  },

  clear(): void {
    set({ session: null, error: null, loading: false, loaded: true });
  },
}));

/**
 * The locale of the product, as the identity provider spells it. Our codes are
 * the i18n ones (`en_US`, `pt_BR`); the provider wants BCP 47, and it answers
 * in English to anything it does not know, so the mapping is explicit and the
 * fallback is the canonical locale rather than a guess.
 */
function providerLang(): string {
  return i18n.language === 'pt_BR' ? 'pt-BR' : 'en';
}

export function authConfig(): AuthConfig {
  const config = runtimeConfig();
  return {
    domain: config.cognitoDomain,
    clientId: config.cognitoClientId,
    redirectUri: `${window.location.origin}/auth/callback`,
    scopes: 'openid email profile',
    lang: providerLang(),
    identityProvider: config.identityProvider,
  };
}
