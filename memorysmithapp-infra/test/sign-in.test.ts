/**
 * How a person signs in to the open edition (#705): through Google and
 * Microsoft, never with a password of MemorySmith, but on the project's own
 * staging, for the accounts the functional suite creates for itself.
 */

import { Match, Template } from 'aws-cdk-lib/assertions';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { passwordAdmissions } from '../commands/lib/sign-in-check.js';
import { environmentOf, type EnvironmentConfig } from '../config/environments.js';
import { MICROSOFT_CONSUMERS_ISSUER, suitePasswordsAdmitted } from '../installation/index.js';
import { appFor, stacksOf } from './stacks.js';

/** The environments as cdk.json declares them, not a fixture: the guard reads what delivers. */
const declared = (
  JSON.parse(readFileSync(new URL('../cdk.json', import.meta.url), 'utf8')) as {
    context: { environments: Record<string, unknown> };
  }
).context.environments;

type Client = {
  Properties: { SupportedIdentityProviders?: unknown; ExplicitAuthFlows?: string[] };
};

function identityOf(name: 'production' | 'staging', overrides: Partial<EnvironmentConfig> = {}) {
  const app = appFor(name, { environments: declared, alarmEmail: 'ops@example.com' });
  const { identity } = stacksOf(app, overrides);
  const template = Template.fromStack(identity);
  const clients = Object.values(template.findResources('AWS::Cognito::UserPoolClient')) as Client[];
  return { template, clients };
}

describe('memorysmith.app in production', () => {
  const { template, clients } = identityOf('production');

  it('admits Google and Microsoft in both clients, and never the password', () => {
    expect(clients).toHaveLength(2);
    for (const client of clients) {
      expect(client.Properties.SupportedIdentityProviders).toEqual(['Google', 'Microsoft']);
      expect(JSON.stringify(client.Properties.ExplicitAuthFlows ?? [])).not.toContain('SRP');
    }
  });

  it('fails the synthesis of a client that admits the password', () => {
    expect(
      passwordAdmissions(
        clients.map((client, index) => ({
          name: `client ${index}`,
          supportedIdentityProviders: client.Properties.SupportedIdentityProviders as string[],
        })),
      ),
    ).toEqual([]);
  });

  it('trusts Microsoft only through the consumers tenant, personal accounts alone', () => {
    template.hasResourceProperties('AWS::Cognito::UserPoolIdentityProvider', {
      ProviderName: 'Microsoft',
      ProviderType: 'OIDC',
      ProviderDetails: Match.objectLike({ oidc_issuer: MICROSOFT_CONSUMERS_ISSUER }),
    });
  });

  it("maps Google's word that the address is verified, which the link requires", () => {
    template.hasResourceProperties('AWS::Cognito::UserPoolIdentityProvider', {
      ProviderName: 'Google',
      ProviderType: 'Google',
      AttributeMapping: Match.objectLike({
        email: 'email',
        email_verified: 'email_verified',
        picture: 'picture',
      }),
    });
  });

  it('takes each client secret from Secrets Manager, never from the template', () => {
    const providers = JSON.stringify(
      template.findResources('AWS::Cognito::UserPoolIdentityProvider'),
    );
    expect(providers).toContain('memorysmith-google-client-secret-production');
    expect(providers).toContain('memorysmith-microsoft-client-secret-production');
  });

  it('links each identity under the rules of the social providers', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      Environment: { Variables: Match.objectLike({ SOCIAL: 'on', FIRST_SIGN_IN: 'request' }) },
    });
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: Match.arrayWith([
              'cognito-idp:AdminListGroupsForUser',
              'cognito-idp:AdminSetUserPassword',
            ]),
          }),
        ]),
      },
    });
  });
});

describe("the project's own staging", () => {
  it('also admits the password, for the accounts of the functional suite', () => {
    const { clients } = identityOf('staging');
    for (const client of clients) {
      expect(client.Properties.SupportedIdentityProviders).toEqual([
        'Google',
        'Microsoft',
        'COGNITO',
      ]);
    }
  });

  it('is the only environment that does: no variable asks for it', () => {
    expect(suitePasswordsAdmitted({ name: 'staging', installation: null })).toBe(true);
    expect(suitePasswordsAdmitted({ name: 'production', installation: null })).toBe(false);
    expect(suitePasswordsAdmitted({ name: 'staging', installation: 'acme' })).toBe(false);
  });
});

describe('the check after a delivery of production', () => {
  it('passes a pool whose clients admit only the social providers', () => {
    expect(
      passwordAdmissions([
        { name: 'web', supportedIdentityProviders: ['Google', 'Microsoft'] },
        { name: 'connector', supportedIdentityProviders: ['Google', 'Microsoft'] },
      ]),
    ).toEqual([]);
  });

  it('fails a client that admits the password, or no provider at all', () => {
    const refusals = passwordAdmissions([
      { name: 'web', supportedIdentityProviders: ['Google', 'COGNITO'] },
      { name: 'connector', supportedIdentityProviders: [] },
    ]);
    expect(refusals).toHaveLength(2);
    expect(refusals[0]).toContain('COGNITO');
    expect(refusals[1]).toContain('no provider');
  });
});

describe('the edition of an installation', () => {
  const base = {
    INSTALLATION: 'acme',
    AWS_ACCOUNT_ID: '222222222222',
    AWS_REGION: 'eu-west-1',
    DOMAIN_NAME: 'notes.acme.example',
    HOSTED_ZONE_ID: 'ZACME',
  };
  const reader = {
    tryGetContext: (key: string) => (key === 'environment' ? 'staging' : undefined),
  };
  const of = (variables: Record<string, string>) =>
    environmentOf(reader, { ...base, ...variables });
  const google = { GOOGLE_CLIENT_ID: '99-acme.apps.googleusercontent.com' };

  it('is enterprise unless it says otherwise, with no social provider', () => {
    expect(of({}).socialProviders).toBeUndefined();
    expect(() => of({ SOCIAL_PROVIDERS: 'google', ...google })).toThrow('EDITION is not open');
  });

  it('declares one provider or both, each with its client', () => {
    expect(of({ EDITION: 'open', SOCIAL_PROVIDERS: 'google', ...google }).socialProviders).toEqual({
      google: { clientId: google.GOOGLE_CLIENT_ID, secretVersion: null },
    });
    const both = of({
      EDITION: 'open',
      SOCIAL_PROVIDERS: 'google,microsoft',
      ...google,
      MICROSOFT_CLIENT_ID: '00000000-0000-4000-8000-000000000002',
    });
    expect(Object.keys(both.socialProviders ?? {})).toEqual(['google', 'microsoft']);
  });

  it('refuses none, one outside the list, or one without its client', () => {
    expect(() => of({ EDITION: 'open' })).toThrow('no social provider');
    expect(() => of({ EDITION: 'open', SOCIAL_PROVIDERS: 'apple' })).toThrow(
      'only google and microsoft',
    );
    expect(() => of({ EDITION: 'open', SOCIAL_PROVIDERS: 'microsoft' })).toThrow(
      'MICROSOFT_CLIENT_ID is not set',
    );
    expect(() =>
      of({ EDITION: 'open', SOCIAL_PROVIDERS: 'google', GOOGLE_CLIENT_ID: 'GOCSPX-secret' }),
    ).toThrow('which is not one');
  });

  it("refuses an organization's provider or a choice of password with the open edition", () => {
    expect(() =>
      of({
        EDITION: 'open',
        SOCIAL_PROVIDERS: 'google',
        ...google,
        IDP_NAME: 'Acme',
        IDP_ISSUER: 'https://sso.acme.example/realms/acme',
        IDP_CLIENT_ID: 'memorysmith',
      }),
    ).toThrow("organization's identity provider");
    expect(() =>
      of({ EDITION: 'open', SOCIAL_PROVIDERS: 'google', ...google, SIGN_IN: 'password' }),
    ).toThrow('SIGN_IN is set');
  });

  it('never admits the password on an open installation, not even on its staging', () => {
    const { clients } = (() => {
      const app = appFor('staging');
      const { identity } = stacksOf(
        app,
        of({ EDITION: 'open', SOCIAL_PROVIDERS: 'google', ...google }),
      );
      return {
        clients: Object.values(
          Template.fromStack(identity).findResources('AWS::Cognito::UserPoolClient'),
        ) as Client[],
      };
    })();
    for (const client of clients) {
      expect(client.Properties.SupportedIdentityProviders).toEqual(['Google']);
    }
  });
});

describe('the free subscription and the messages of the open edition (#705)', () => {
  type Fn = { Properties: { Environment?: { Variables?: Record<string, unknown> } } };
  const variablesOf = (template: Template, description: string): Record<string, unknown> => {
    const found = Object.values(template.findResources('AWS::Lambda::Function')) as Array<
      Fn & { Properties: { Description?: string } }
    >;
    const fn = found.find((each) => each.Properties.Description === description);
    return fn?.Properties.Environment?.Variables ?? {};
  };
  const TOKEN = 'Injects subscription_id and subscription_status into every token.';
  const CORE = 'MemorySmith core API: access, knowledge, discovery and audit reads.';

  function synth(platformAdminEmail?: string) {
    const app = appFor('production', {
      environments: declared,
      alarmEmail: 'ops@example.com',
      ...(platformAdminEmail ? { platformAdminEmail } : {}),
    });
    const { identity, api } = stacksOf(app);
    return { identity: Template.fromStack(identity), api: Template.fromStack(api) };
  }

  it('seats a person of a provider in the free subscription, and declares the edition to the core', () => {
    const { identity, api } = synth();
    expect(variablesOf(identity, TOKEN)['FREE']).toBe('on');
    expect(variablesOf(api, CORE)['EDITION']).toBe('open');
    // No address of the administrator: no message of the product's own.
    expect(variablesOf(api, CORE)['PLATFORM_ADMIN_EMAIL']).toBeUndefined();
  });

  it('sends through SES from the sender of the pool, to the address the delivery gave', () => {
    const { identity, api } = synth('admin@example.com');
    for (const variables of [variablesOf(identity, TOKEN), variablesOf(api, CORE)]) {
      expect(variables['PLATFORM_ADMIN_EMAIL']).toBe('admin@example.com');
      expect(variables['SENDER_ADDRESS']).toEqual(expect.stringContaining('@'));
    }
    api.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: Match.objectLike({
        Statement: Match.arrayWith([
          Match.objectLike({ Action: 'ses:SendEmail', Effect: 'Allow' }),
        ]),
      }),
    });
  });

  it('refuses an address that is no e-mail', () => {
    expect(() => synth('not-an-address')).toThrow(/not an e-mail address/);
  });
});
