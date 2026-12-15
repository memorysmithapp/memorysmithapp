import { describe, expect, it } from 'vitest';
import {
  decodeState,
  encodeState,
  flowOf,
  openConsent,
  sealCode,
  sealConsent,
  unsealCode,
  type ConsentGrant,
  type ProxyState,
  type SealedCode,
} from '../src/state.js';

const SECRET = 'test-secret';

const sample: ProxyState = {
  clientId: 'https://client.example.com/m.json',
  redirectUri: 'https://app.example.com/cb',
  clientState: 'abc123',
  issuedAt: 1_700_000_000_000,
};

describe('proxy state round-trip', () => {
  it('encodes and decodes losslessly', () => {
    const encoded = encodeState(sample, SECRET);
    expect(decodeState(encoded, SECRET, sample.issuedAt + 1000)).toEqual(sample);
  });

  it('carries the client_name of the metadata document when there is one', () => {
    const named = { ...sample, clientName: 'Example Client' };
    const encoded = encodeState(named, SECRET);
    expect(decodeState(encoded, SECRET, sample.issuedAt + 1000)?.clientName).toBe('Example Client');
  });

  it('preserves an absent clientState', () => {
    const { clientState: _omitted, ...rest } = sample;
    const encoded = encodeState(rest as ProxyState, SECRET);
    const decoded = decodeState(encoded, SECRET, sample.issuedAt + 1000);
    expect(decoded?.clientState).toBeUndefined();
  });

  it('rejects a tampered payload', () => {
    const encoded = encodeState(sample, SECRET);
    const [payload, signature] = encoded.split('.');
    const forged = Buffer.from(
      JSON.stringify({ ...sample, redirectUri: 'https://evil.example.com/cb' }),
      'utf8',
    ).toString('base64url');
    expect(decodeState(`${forged}.${signature}`, SECRET, sample.issuedAt + 1000)).toBeNull();
    expect(payload).not.toBe(forged);
  });

  it('rejects a wrong secret', () => {
    const encoded = encodeState(sample, SECRET);
    expect(decodeState(encoded, 'other-secret', sample.issuedAt + 1000)).toBeNull();
  });

  it('rejects an expired state', () => {
    const encoded = encodeState(sample, SECRET);
    expect(decodeState(encoded, SECRET, sample.issuedAt + 11 * 60 * 1000)).toBeNull();
  });

  it('rejects garbage', () => {
    expect(decodeState('garbage', SECRET)).toBeNull();
    expect(decodeState('a.b', SECRET)).toBeNull();
    expect(decodeState('', SECRET)).toBeNull();
  });
});

/**
 * The code a client redeems at /token holds the connector validated at
 * /authorize, so the connector a token is bound to is the one that was checked,
 * and not whichever client_id the token request names.
 */
describe('sealed code', () => {
  const code: SealedCode = {
    code: 'cognito-code',
    clientId: 'https://client.example.com/m.json',
    clientName: 'Example Client',
    issuedAt: 1_700_000_000_000,
  };

  it('round-trips with the connector it was validated for', () => {
    expect(unsealCode(sealCode(code, SECRET), SECRET, code.issuedAt + 1000)).toEqual(code);
  });

  it('expires with the code Cognito issued, after five minutes', () => {
    const sealed = sealCode(code, SECRET);
    expect(unsealCode(sealed, SECRET, code.issuedAt + 4 * 60 * 1000)).not.toBeNull();
    expect(unsealCode(sealed, SECRET, code.issuedAt + 6 * 60 * 1000)).toBeNull();
  });

  it('rejects a code rewritten for another client', () => {
    const [, signature] = sealCode(code, SECRET).split('.');
    const forged = Buffer.from(
      JSON.stringify({ ...code, kind: 'code', clientId: 'https://impostor.example.com/m.json' }),
      'utf8',
    ).toString('base64url');
    expect(unsealCode(`${forged}.${signature}`, SECRET, code.issuedAt + 1000)).toBeNull();
  });

  it('is never accepted as a state, nor a state as a code', () => {
    expect(decodeState(sealCode(code, SECRET), SECRET, code.issuedAt + 1000)).toBeNull();
    expect(unsealCode(encodeState(sample, SECRET), SECRET, sample.issuedAt + 1000)).toBeNull();
  });
});

/**
 * What the page asking for consent posts back holds Cognito's code and where
 * it goes, so it is signed and short-lived like the code, and names the state
 * of the flow it was issued in (RN-AGT-088).
 */
describe('consent', () => {
  const consent: ConsentGrant = {
    code: 'cognito-code',
    clientId: 'https://client.example.com/m.json',
    clientName: 'Example Client',
    redirectUri: 'https://app.example.com/cb',
    clientState: 'abc123',
    flow: flowOf(encodeState(sample, SECRET)),
    issuedAt: 1_700_000_000_000,
  };

  it('round-trips what the answer needs to finish the flow', () => {
    expect(openConsent(sealConsent(consent, SECRET), SECRET, consent.issuedAt + 1000)).toEqual(
      consent,
    );
  });

  it('names its flow by the signature of the state', () => {
    const state = encodeState(sample, SECRET);
    expect(flowOf(state)).toBe(state.split('.')[1]);
    expect(flowOf(state)).not.toBe(flowOf(encodeState({ ...sample, issuedAt: 1 }, SECRET)));
  });

  it('expires with the code Cognito issued, after five minutes', () => {
    const sealed = sealConsent(consent, SECRET);
    expect(openConsent(sealed, SECRET, consent.issuedAt + 4 * 60 * 1000)).not.toBeNull();
    expect(openConsent(sealed, SECRET, consent.issuedAt + 6 * 60 * 1000)).toBeNull();
  });

  it('rejects a consent rewritten to send the code elsewhere, or naming no flow', () => {
    const [, signature] = sealConsent(consent, SECRET).split('.');
    const forged = Buffer.from(
      JSON.stringify({ ...consent, kind: 'consent', redirectUri: 'https://evil.example.com/cb' }),
      'utf8',
    ).toString('base64url');
    expect(openConsent(`${forged}.${signature}`, SECRET, consent.issuedAt + 1000)).toBeNull();
    expect(openConsent(sealConsent(consent, 'other-secret'), SECRET)).toBeNull();
    expect(
      openConsent(sealConsent({ ...consent, flow: '' }, SECRET), SECRET, consent.issuedAt + 1000),
    ).toBeNull();
  });

  it('is never accepted as a state or a code, nor either as a consent', () => {
    const sealed = sealConsent(consent, SECRET);
    const at = consent.issuedAt + 1000;
    expect(decodeState(sealed, SECRET, at)).toBeNull();
    expect(unsealCode(sealed, SECRET, at)).toBeNull();
    expect(openConsent(encodeState(sample, SECRET), SECRET, sample.issuedAt + 1000)).toBeNull();
    expect(
      openConsent(
        sealCode(
          { code: 'cognito-code', clientId: consent.clientId, issuedAt: consent.issuedAt },
          SECRET,
        ),
        SECRET,
        at,
      ),
    ).toBeNull();
  });
});
