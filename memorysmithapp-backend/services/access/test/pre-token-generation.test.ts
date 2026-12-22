/**
 * The pre-token-generation trigger, with the table answered in memory. What
 * it proves is INV-12: a member of `platform-admin` never carries a
 * subscription claim, even when a link to one exists.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider';

type Handler = (event: {
  triggerSource?: string;
  userPoolId?: string;
  userName?: string;
  request: {
    userAttributes: Record<string, string>;
    groupConfiguration?: { groupsToOverride?: string[] };
  };
  response?: unknown;
}) => Promise<{ response?: unknown }>;

let handler: Handler;

beforeAll(async () => {
  process.env['ACCESS_TABLE'] = 'mv-access-test';
  ({ handler } = (await import('../src/adapters/inbound/pre-token-generation.js')) as {
    handler: Handler;
  });
});

afterEach(() => vi.restoreAllMocks());

/** One user linked to one active subscription. */
function linkedToOne() {
  return vi
    .spyOn(DynamoDBDocumentClient.prototype, 'send')
    .mockImplementation(async (command: unknown) => {
      const name = (command as { constructor: { name: string } }).constructor.name;
      if (name === 'QueryCommand') {
        return { Items: [{ subscriptionId: '01ARZ3NDEKTSV4RRFFQ69G5FAV', isDefault: true }] };
      }
      return { Item: { status: 'active' } };
    });
}

const claimsOf = (result: { response?: unknown }) =>
  (
    result.response as {
      claimsAndScopeOverrideDetails: {
        accessTokenGeneration: { claimsToAddOrOverride: Record<string, string> };
      };
    }
  ).claimsAndScopeOverrideDetails.accessTokenGeneration.claimsToAddOrOverride;

const attributes = { sub: 'a1b2c3d4-5678-90ab-cdef-EXAMPLE11111', email: 'ana@example.com' };

describe('pre-token generation', () => {
  it('gives a linked user the subscription it chose', async () => {
    linkedToOne();
    const claims = claimsOf(await handler({ request: { userAttributes: attributes } }));
    expect(claims['subscription_id']).toBe('01ARZ3NDEKTSV4RRFFQ69G5FAV');
    expect(claims['subscription_status']).toBe('active');
  });

  it('gives a platform admin no subscription, even with a link, and never reads one', async () => {
    const send = linkedToOne();
    const claims = claimsOf(
      await handler({
        request: {
          userAttributes: attributes,
          groupConfiguration: { groupsToOverride: ['platform-admin'] },
        },
      }),
    );
    expect(claims['subscription_id']).toBeUndefined();
    expect(claims['subscription_status']).toBeUndefined();
    expect(claims['email']).toBe('ana@example.com');
    expect(send).not.toHaveBeenCalled();
  });
});

describe('the face of a federated person, on every sign-in (RN-ACC-046, #561)', () => {
  const federated = {
    ...attributes,
    identities: JSON.stringify([{ providerName: 'Acme', userId: 'f3b1c2d4' }]),
  };
  const putsOf = (send: ReturnType<typeof linkedToOne>) =>
    send.mock.calls
      .map(
        ([command]) =>
          command as { constructor: { name: string }; input: { Item?: Record<string, unknown> } },
      )
      .filter((command) => command.constructor.name === 'PutCommand')
      .map((command) => command.input.Item);

  afterEach(() => {
    delete process.env['FACES'];
  });

  it('gives a federated person their initials on a sign-in, where no directory is named', async () => {
    process.env['FACES'] = 'on';
    const send = linkedToOne();

    const claims = claimsOf(
      await handler({
        triggerSource: 'TokenGeneration_HostedAuth',
        request: { userAttributes: federated },
      }),
    );

    expect(claims['subscription_id']).toBe('01ARZ3NDEKTSV4RRFFQ69G5FAV');
    expect(putsOf(send)).toEqual([
      expect.objectContaining({
        PK: 'S#01ARZ3NDEKTSV4RRFFQ69G5FAV',
        SK: `AVATAR#${attributes.sub}`,
        source: 'initials',
      }),
    ]);
  });

  it('never on a refresh of the token, for no account with a password, and not unless the installation says so', async () => {
    process.env['FACES'] = 'on';
    const refresh = linkedToOne();
    await handler({
      triggerSource: 'TokenGeneration_RefreshTokens',
      request: { userAttributes: federated },
    });
    expect(putsOf(refresh)).toEqual([]);
    vi.restoreAllMocks();

    const password = linkedToOne();
    await handler({
      triggerSource: 'TokenGeneration_HostedAuth',
      request: { userAttributes: attributes },
    });
    expect(putsOf(password)).toEqual([]);
    vi.restoreAllMocks();

    delete process.env['FACES'];
    const off = linkedToOne();
    await handler({
      triggerSource: 'TokenGeneration_HostedAuth',
      request: { userAttributes: federated },
    });
    expect(putsOf(off)).toEqual([]);
  });

  it('draws the initials on a sign-in through Microsoft, never the photo Google gave before (#705)', async () => {
    process.env['FACES'] = 'on';
    const send = vi
      .spyOn(DynamoDBDocumentClient.prototype, 'send')
      .mockImplementation(async (command: unknown) => {
        const name = (command as { constructor: { name: string } }).constructor.name;
        if (name === 'QueryCommand') {
          return { Items: [{ subscriptionId: '01ARZ3NDEKTSV4RRFFQ69G5FAV', isDefault: true }] };
        }
        const sk = (command as { input: { Key?: { SK?: string } } }).input.Key?.SK ?? '';
        if (sk.startsWith('AVATAR#')) {
          // What the last sign-in through Google kept.
          return {
            Item: {
              source: 'upload',
              mime: 'image/jpeg',
              picture: new Uint8Array([0xff, 0xd8, 0xff]),
            },
          };
        }
        return { Item: { status: 'active' } };
      });

    await handler({
      triggerSource: 'TokenGeneration_HostedAuth',
      request: {
        userAttributes: {
          ...federated,
          // The pool maps Microsoft's claim over the address Google left.
          picture: 'https://graph.microsoft.com/v1.0/me/photo/$value',
        },
      },
    });

    expect(putsOf(send)).toEqual([
      expect.objectContaining({ SK: `AVATAR#${attributes.sub}`, source: 'initials' }),
    ]);
  });

  it('keeps the name of a member of the enterprise subscription on their item, only when it changed (#738)', async () => {
    process.env['FACES'] = 'on';
    const send = vi
      .spyOn(DynamoDBDocumentClient.prototype, 'send')
      .mockImplementation(async (command: unknown) => {
        const name = (command as { constructor: { name: string } }).constructor.name;
        if (name === 'QueryCommand') {
          return { Items: [{ subscriptionId: '01ARZ3NDEKTSV4RRFFQ69G5FAV', isDefault: true }] };
        }
        const sk = (command as { input: { Key?: { SK?: string } } }).input.Key?.SK ?? '';
        if (sk === 'META') {
          return { Item: { status: 'active', enterpriseId: '00000000000000000000000ENT' } };
        }
        return {};
      });

    await handler({
      triggerSource: 'TokenGeneration_HostedAuth',
      request: { userAttributes: { ...federated, name: ' Ana Lima ' } },
    });

    const renamed = send.mock.calls
      .map(
        ([command]) =>
          command as unknown as { constructor: { name: string }; input: Record<string, unknown> },
      )
      .filter((command) => command.constructor.name === 'UpdateCommand')
      .map((command) => command.input);
    expect(renamed).toEqual([
      expect.objectContaining({
        Key: { PK: 'S#00000000000000000000000ENT', SK: `PERSON#${attributes.sub}` },
        ExpressionAttributeValues: { ':name': 'Ana Lima' },
        ConditionExpression: expect.stringContaining('#name <> :name'),
      }),
    ]);
  });

  it('issues the token as it would have when keeping the face fails', async () => {
    process.env['FACES'] = 'on';
    vi.spyOn(DynamoDBDocumentClient.prototype, 'send').mockImplementation(
      async (command: unknown) => {
        const name = (command as { constructor: { name: string } }).constructor.name;
        if (name === 'QueryCommand') {
          return { Items: [{ subscriptionId: '01ARZ3NDEKTSV4RRFFQ69G5FAV', isDefault: true }] };
        }
        if (name === 'PutCommand') throw new Error('throttled');
        if ((command as { input: { Key?: { SK?: string } } }).input.Key?.SK === 'META') {
          return { Item: { status: 'active' } };
        }
        return {};
      },
    );

    const claims = claimsOf(
      await handler({
        triggerSource: 'TokenGeneration_HostedAuth',
        request: { userAttributes: federated },
      }),
    );

    expect(claims['subscription_status']).toBe('active');
  });
});

describe('a person the directory of the organization dropped, on a refresh (RN-ACC-047)', () => {
  const federated = {
    ...attributes,
    identities: JSON.stringify([{ providerName: 'Acme', userId: 'f3b1c2d4' }]),
  };

  /** Entra ID answering the token of the app, then the users of that address. */
  function directoryAnswering(users: number | Array<{ accountEnabled?: boolean }>) {
    vi.spyOn(SecretsManagerClient.prototype, 'send').mockImplementation(async () => ({
      SecretString: 'the-secret',
    }));
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes('/oauth2/v2.0/token')) {
        return new Response(JSON.stringify({ access_token: 'app-token', expires_in: 3599 }));
      }
      return typeof users === 'number'
        ? new Response('{}', { status: users })
        : new Response(JSON.stringify({ value: users }));
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  const refresh = (userAttributes: Record<string, string>) =>
    handler({ triggerSource: 'TokenGeneration_RefreshTokens', request: { userAttributes } });

  beforeAll(() => {
    process.env['DIRECTORY'] = 'entra';
    process.env['PICTURES_TENANT'] = 'acme-tenant';
    process.env['PICTURES_CLIENT_ID'] = 'acme-client';
    process.env['PICTURES_SECRET_ID'] = 'acme-secret';
  });
  afterAll(() => {
    delete process.env['DIRECTORY'];
    delete process.env['PICTURES_TENANT'];
    delete process.env['PICTURES_CLIENT_ID'];
    delete process.env['PICTURES_SECRET_ID'];
  });
  afterEach(() => vi.unstubAllGlobals());

  it('refuses the refresh of a person the directory disabled, asked by the address', async () => {
    linkedToOne();
    const fetchMock = directoryAnswering([{ accountEnabled: false }]);
    await expect(refresh(federated)).rejects.toThrow('disabled');
    const asked = new URL(String(fetchMock.mock.calls[1]?.[0]));
    expect(asked.searchParams.get('$filter')).toBe(
      "userPrincipalName eq 'ana@example.com' or mail eq 'ana@example.com'",
    );
  });

  it('ends every session of the account before refusing, so the next try reads a revoked token (#739)', async () => {
    linkedToOne();
    directoryAnswering([{ accountEnabled: false }]);
    const signOut = vi
      .spyOn(CognitoIdentityProviderClient.prototype, 'send')
      .mockImplementation(async () => ({}));
    await expect(
      handler({
        triggerSource: 'TokenGeneration_RefreshTokens',
        userPoolId: 'us-east-1_pool',
        userName: 'acme_f3b1c2d4',
        request: { userAttributes: federated },
      }),
    ).rejects.toThrow('disabled');
    const command = signOut.mock.calls[0]?.[0] as unknown as {
      constructor: { name: string };
      input: unknown;
    };
    expect(command.constructor.name).toBe('AdminUserGlobalSignOutCommand');
    expect(command.input).toEqual({ UserPoolId: 'us-east-1_pool', Username: 'acme_f3b1c2d4' });
  });

  it('refuses all the same when the sessions could not be ended, and ends none of a person still there', async () => {
    linkedToOne();
    directoryAnswering([]);
    const signOut = vi
      .spyOn(CognitoIdentityProviderClient.prototype, 'send')
      .mockRejectedValue(new Error('AccessDenied'));
    const event = {
      triggerSource: 'TokenGeneration_RefreshTokens',
      userPoolId: 'us-east-1_pool',
      userName: 'acme_f3b1c2d4',
      request: { userAttributes: federated },
    };
    await expect(handler(event)).rejects.toThrow('no longer holds');
    expect(signOut).toHaveBeenCalledTimes(1);

    signOut.mockClear();
    directoryAnswering([{ accountEnabled: true }]);
    await handler(event);
    expect(signOut).not.toHaveBeenCalled();
  });

  it('refuses the refresh of a person the directory no longer holds', async () => {
    linkedToOne();
    directoryAnswering([]);
    await expect(refresh(federated)).rejects.toThrow('no longer holds');
  });

  it('issues the token when the person is enabled, or the directory cannot say', async () => {
    for (const answer of [[{ accountEnabled: true }], [{}], 403, 500]) {
      linkedToOne();
      directoryAnswering(answer);
      expect(claimsOf(await refresh(federated))['subscription_id']).toBe(
        '01ARZ3NDEKTSV4RRFFQ69G5FAV',
      );
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });

  it('never asks on a sign-in, for an account with a password, or without a directory', async () => {
    linkedToOne();
    const fetchMock = directoryAnswering([]);
    await handler({
      triggerSource: 'TokenGeneration_HostedAuth',
      request: { userAttributes: federated },
    });
    await refresh(attributes);
    expect(fetchMock).not.toHaveBeenCalled();

    delete process.env['PICTURES_TENANT'];
    await refresh(federated);
    expect(fetchMock).not.toHaveBeenCalled();
    process.env['PICTURES_TENANT'] = 'acme-tenant';
  });

  it('asks nobody where the installation declares no directory, even with an Entra tenant (IDP_DIRECTORY)', async () => {
    delete process.env['DIRECTORY'];
    try {
      linkedToOne();
      const fetchMock = directoryAnswering([]);
      expect(claimsOf(await refresh(federated))['subscription_id']).toBe(
        '01ARZ3NDEKTSV4RRFFQ69G5FAV',
      );
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      process.env['DIRECTORY'] = 'entra';
    }
  });
});

describe("a member's storage carries the status of the enterprise subscription too (#707, RN-SUB-033)", () => {
  const STORAGE = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
  const ENTERPRISE = '00000000000000000000000ENT';

  /** A member linked to their storage, with each META's status as given. */
  function member(storage: string, enterprise: string | null) {
    return vi
      .spyOn(DynamoDBDocumentClient.prototype, 'send')
      .mockImplementation(async (command: unknown) => {
        const name = (command as { constructor: { name: string } }).constructor.name;
        if (name === 'QueryCommand')
          return { Items: [{ subscriptionId: STORAGE, isDefault: true }] };
        const pk = (command as { input: { Key?: { PK?: string } } }).input.Key?.PK ?? '';
        if (pk === `S#${ENTERPRISE}`) return enterprise ? { Item: { status: enterprise } } : {};
        return { Item: { status: storage, enterpriseId: ENTERPRISE } };
      });
  }

  it("carries the storage's own status while the enterprise subscription grants access", async () => {
    member('active', 'active');
    const claims = claimsOf(await handler({ request: { userAttributes: attributes } }));
    expect(claims['subscription_id']).toBe(STORAGE);
    expect(claims['subscription_status']).toBe('active');

    vi.restoreAllMocks();
    member('suspended', 'trial');
    expect(
      claimsOf(await handler({ request: { userAttributes: attributes } }))['subscription_status'],
    ).toBe('suspended');
  });

  it('carries the status of the enterprise subscription while it grants no access', async () => {
    member('active', 'suspended');
    const claims = claimsOf(await handler({ request: { userAttributes: attributes } }));
    expect(claims['subscription_id']).toBe(STORAGE);
    expect(claims['subscription_status']).toBe('suspended');
  });

  it('keeps the storage status when the enterprise subscription cannot be found', async () => {
    member('active', null);
    expect(
      claimsOf(await handler({ request: { userAttributes: attributes } }))['subscription_status'],
    ).toBe('active');
  });

  it('reads no enterprise subscription for a storage that belongs to none', async () => {
    const send = linkedToOne();
    await handler({ request: { userAttributes: attributes } });
    const keys = send.mock.calls.map(
      ([command]) => (command as { input: { Key?: { PK?: string } } }).input.Key?.PK,
    );
    expect(keys).not.toContain(`S#${ENTERPRISE}`);
  });
});

describe('the invitation an address has open, on a sign-in of the open edition (#741, RN-SUB-038)', () => {
  const PLACE = {
    subscriptionId: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
    isOwner: true,
    isDefault: true,
  };
  const asked = (send: ReturnType<typeof linkedToOne>) =>
    send.mock.calls.some(([command]) =>
      String((command as { input: { Key?: { SK?: string } } }).input.Key?.SK ?? '').startsWith(
        'INVITEE#',
      ),
    );
  /** The table with a subscription of the person's own, and the invitation read failing. */
  function invitationFails() {
    return vi
      .spyOn(DynamoDBDocumentClient.prototype, 'send')
      .mockImplementation(async (command: unknown) => {
        const { constructor, input } = command as {
          constructor: { name: string };
          input: { Key?: { SK?: string } };
        };
        if (constructor.name === 'QueryCommand') return { Items: [PLACE] };
        if (input.Key?.SK?.startsWith('INVITEE#')) throw new Error('the table is away');
        return { Item: { status: 'active' } };
      });
  }

  beforeAll(() => {
    process.env['FREE'] = 'on';
  });
  afterAll(() => {
    delete process.env['FREE'];
  });

  it('is looked up for a person of a provider, whose sign-in stands when that fails', async () => {
    const send = invitationFails();
    const claims = claimsOf(
      await handler({
        triggerSource: 'TokenGeneration_HostedAuth',
        request: {
          userAttributes: {
            ...attributes,
            identities: JSON.stringify([{ providerName: 'Google', userId: '1' }]),
          },
        },
      }),
    );
    expect(asked(send)).toBe(true);
    expect(claims['subscription_id']).toBe(PLACE.subscriptionId);
  });

  it('is never looked up for an account with a password, whose address nobody proved', async () => {
    const send = invitationFails();
    await handler({
      triggerSource: 'TokenGeneration_HostedAuth',
      request: { userAttributes: attributes },
    });
    expect(asked(send)).toBe(false);
  });
});
