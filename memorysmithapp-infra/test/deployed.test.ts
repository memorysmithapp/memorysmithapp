/**
 * A delivery that would take away what an installation has — its identity
 * provider, its relay, its community — is refused unless its variables say
 * the removal is meant. A delivery that keeps or changes them goes through.
 */

import { describe, expect, it } from 'vitest';
import { lookupRoleArn, removalsOf, type DeployedState } from '../commands/lib/deployed.js';
import type { EnvironmentConfig } from '../config/environments.js';

const ENTRA = { name: 'Entra', issuer: 'https://login.microsoftonline.com/acme/v2.0' };
const HAS_ALL: DeployedState = { identityProvider: ENTRA, relay: true, community: true };
const NONE: Pick<EnvironmentConfig, 'identityProvider' | 'relay' | 'community'> = {
  community: false,
};

function provider(
  name: string,
  issuer: string,
): NonNullable<EnvironmentConfig['identityProvider']> {
  return {
    name,
    issuer,
    clientId: 'memorysmith',
    emailClaim: 'email',
    trustEmail: false,
    signIn: 'idp+password',
    firstSignIn: 'request',
    quota: null,
    secretVersion: null,
  } as NonNullable<EnvironmentConfig['identityProvider']>;
}

describe('what a delivery takes away from an installation', () => {
  it('refuses to remove a provider, a relay and a catalog nobody said to remove', () => {
    const { refusals } = removalsOf(HAS_ALL, NONE, {});
    expect(refusals).toHaveLength(3);
    expect(refusals[0]).toContain('identity provider Entra');
    expect(refusals[0]).toContain('SIGN_IN=password');
    expect(refusals[1]).toContain('MAIL=ses');
    expect(refusals[2]).toContain('COMMUNITY=off');
  });

  it('removes each one when the variables say so', () => {
    const { refusals } = removalsOf(HAS_ALL, NONE, {
      SIGN_IN: 'password',
      MAIL: 'ses',
      COMMUNITY: 'off',
    });
    expect(refusals).toEqual([]);
  });

  it('lets a provider be replaced by another, and warns when it keeps the name and changes issuer', () => {
    const google = { ...NONE, identityProvider: provider('Google', 'https://accounts.google.com') };
    expect(removalsOf({ ...HAS_ALL, relay: false, community: false }, google, {})).toEqual({
      refusals: [],
      warnings: [],
    });
    const sameName = {
      ...NONE,
      identityProvider: provider('Entra', 'https://accounts.google.com'),
    };
    const { refusals, warnings } = removalsOf(
      { ...HAS_ALL, relay: false, community: false },
      sameName,
      {},
    );
    expect(refusals).toEqual([]);
    expect(warnings[0]).toContain('keeps the name Entra');
    expect(warnings[0]).toContain('A new IDP_NAME');
  });

  it('says nothing to an installation that had none of them', () => {
    expect(
      removalsOf({ identityProvider: null, relay: false, community: false }, NONE, {}),
    ).toEqual({ refusals: [], warnings: [] });
  });

  it('reads through the lookup role cdk bootstrap creates', () => {
    expect(lookupRoleArn('222222222222', 'eu-west-1')).toBe(
      'arn:aws:iam::222222222222:role/cdk-hnb659fds-lookup-role-222222222222-eu-west-1',
    );
  });
});
