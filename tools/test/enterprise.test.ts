/**
 * The enterprise subscription of an organization's installation (#707), as
 * the command `enterprise` reads its flags and what the platform answers.
 */

import { describe, expect, it } from 'vitest';
import {
  ENTERPRISE_SUBSCRIPTION_ID,
  enterpriseAction,
  enterpriseLines,
  memberChangeRequest,
  memberLines,
  memberNamed,
  migrationLines,
  signsInThroughProvider,
  type EnterpriseMember,
} from '../commands/lib/enterprise.js';
import { readText } from '../commands/lib/repository.js';

const STORAGE = '01J8X2K9QZ3M4N5P6R7S8T9V0A';

const member = (email: string, removedAt: string | null = null): EnterpriseMember => ({
  userId: `u-${email.split('@')[0]}`,
  email,
  name: email.startsWith('ana') ? 'Ana' : null,
  storageId: STORAGE,
  status: 'active',
  quota: '1GB',
  joinedAt: '2026-12-20T10:00:00.000Z',
  removedAt,
});

describe('the enterprise subscription', () => {
  it('has the identifier the product gives it, repeated because a tool imports no product', () => {
    expect(ENTERPRISE_SUBSCRIPTION_ID).toBe('00000000000000000000000ENT');
    expect(readText('memorysmithapp-backend/packages/kernel/src/enterprise.ts')).toContain(
      `'${ENTERPRISE_SUBSCRIPTION_ID}'`,
    );
    expect(readText('memorysmithapp-backend/packages/contracts/src/common.ts')).toContain(
      `'${ENTERPRISE_SUBSCRIPTION_ID}'`,
    );
  });

  it('reads one act from the flags, showing the subscription when none is named', () => {
    expect(enterpriseAction({})).toEqual({ ok: true, value: { kind: 'show' } });
    expect(enterpriseAction({ open: true })).toEqual({ ok: true, value: { kind: 'open' } });
    expect(enterpriseAction({ members: true })).toEqual({ ok: true, value: { kind: 'members' } });
    expect(enterpriseAction({ migrate: true })).toEqual({
      ok: true,
      value: { kind: 'migrate', apply: false },
    });
    expect(enterpriseAction({ migrate: true, apply: true })).toEqual({
      ok: true,
      value: { kind: 'migrate', apply: true },
    });
    expect(enterpriseAction({ suspend: true })).toEqual({ ok: true, value: { kind: 'suspend' } });
    expect(enterpriseAction({ reactivate: true })).toEqual({
      ok: true,
      value: { kind: 'reactivate' },
    });
    expect(enterpriseAction({ remove: ' Ana@Example.com ' })).toEqual({
      ok: true,
      value: { kind: 'remove', email: 'ana@example.com' },
    });
  });

  it("acts on one member's storage with --member and exactly one change", () => {
    expect(enterpriseAction({ member: 'ana@example.com', suspend: true })).toEqual({
      ok: true,
      value: { kind: 'member', email: 'ana@example.com', change: { kind: 'suspend' } },
    });
    expect(enterpriseAction({ member: 'ana@example.com', reactivate: true })).toEqual({
      ok: true,
      value: { kind: 'member', email: 'ana@example.com', change: { kind: 'reactivate' } },
    });
    expect(enterpriseAction({ member: 'ana@example.com', quota: '2gb' })).toEqual({
      ok: true,
      value: { kind: 'member', email: 'ana@example.com', change: { kind: 'quota', quota: '2GB' } },
    });
    expect(enterpriseAction({ member: 'ana@example.com' }).ok).toBe(false);
    expect(enterpriseAction({ member: 'ana@example.com', suspend: true, quota: '1GB' }).ok).toBe(
      false,
    );
    expect(enterpriseAction({ member: 'ana@example.com', quota: '5GB' }).ok).toBe(false);
  });

  it('refuses flags that only qualify another without it, and two acts at once', () => {
    for (const flags of [
      { apply: true },
      { quota: '1GB' },
      { suspend: true, reactivate: true },
      { open: true, members: true },
      { migrate: true, suspend: true },
      { member: 'ana@example.com', suspend: true, remove: 'bea@example.com' },
      { member: '  ' },
      { remove: '' },
    ]) {
      const read = enterpriseAction(flags);
      expect(read.ok, JSON.stringify(flags)).toBe(false);
    }
  });

  it("changes a member's storage through the routes of the platform, a quota with no type", () => {
    expect(memberChangeRequest(STORAGE, { kind: 'suspend' })).toEqual({
      method: 'POST',
      path: `/access/platform/subscriptions/${STORAGE}/suspend`,
    });
    expect(memberChangeRequest(STORAGE, { kind: 'reactivate' })).toEqual({
      method: 'POST',
      path: `/access/platform/subscriptions/${STORAGE}/reactivate`,
      body: { status: 'active' },
    });
    // A plan that names a type moves the storage out of enterprise, which is refused.
    expect(memberChangeRequest(STORAGE, { kind: 'quota', quota: '2GB' })).toEqual({
      method: 'PATCH',
      path: `/access/platform/subscriptions/${STORAGE}/plan`,
      body: { quota: '2GB' },
    });
  });

  it('finds a member by e-mail, case aside, preferring one still a member', () => {
    const members = [
      member('ana@example.com', '2026-12-20T12:00:00.000Z'),
      member('ana@example.com'),
    ];
    const found = memberNamed(members, 'ANA@example.com');
    expect(found.ok && found.value.removedAt).toBeNull();
    expect(memberNamed(members, 'nobody@example.com').ok).toBe(false);
  });

  it('knows an installation that signs in through the provider, where leaving is its act', () => {
    expect(signsInThroughProvider({})).toBe(false);
    expect(signsInThroughProvider({ SIGN_IN: 'password', IDP_NAME: ' ' })).toBe(false);
    expect(signsInThroughProvider({ IDP_ISSUER: 'https://sso.example.com/realms/acme' })).toBe(
      true,
    );
  });

  it('says what the subscription is, or that it is not open', () => {
    expect(enterpriseLines(null)[0]).toContain('no enterprise subscription open');
    expect(
      enterpriseLines({ subscriptionId: ENTERPRISE_SUBSCRIPTION_ID, status: 'active', members: 3 }),
    ).toEqual([
      `Enterprise subscription ${ENTERPRISE_SUBSCRIPTION_ID}`,
      '  status: active',
      '  members: 3',
    ]);
  });

  it('lists the members with their storages, those taken away last', () => {
    const lines = memberLines([
      member('zoe@example.com'),
      member('bea@example.com', '2026-12-20T12:00:00.000Z'),
      member('ana@example.com'),
    ]);
    expect(lines[0]).toBe('2 member(s), 1 taken away:');
    expect(lines[1]).toBe(
      `  ana@example.com  Ana  storage ${STORAGE}  active  1GB  joined 2026-12-20`,
    );
    expect(lines[2]).toContain('zoe@example.com  (no name)');
    expect(lines[3]).toContain('bea@example.com');
    expect(lines[3]).toContain('removed 2026-12-20');
    expect(memberLines([])).toEqual(['Nobody has joined the enterprise subscription yet.']);
  });

  it('says what the migration would link, and the subscriptions of administrators it leaves out', () => {
    const migration = {
      linked: [{ storageId: STORAGE, ownerEmail: 'ana@example.com' }],
      platformAdministrators: [{ subscriptionId: 'S1', ownerEmail: 'admin@example.com' }],
    };
    const dry = migrationLines(migration, false);
    expect(dry[0]).toContain('wrote nothing');
    expect(dry).toContain(`  ${STORAGE}  ana@example.com`);
    expect(dry).toContain('  S1  admin@example.com');
    expect(dry.at(-1)).toBe('Run it again with --apply to link them.');

    const applied = migrationLines(migration, true);
    expect(applied[0]).toBe("1 subscription(s) linked as their owner's storage:");
    expect(applied.at(-1)).toBe('  S1  admin@example.com');

    expect(migrationLines({ linked: [], platformAdministrators: [] }, false)).toEqual([
      "A dry run, which wrote nothing: 0 subscription(s) would be linked as their owner's storage:",
      '  none',
    ]);
  });
});
