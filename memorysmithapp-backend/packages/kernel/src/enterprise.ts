/**
 * The identifier of the enterprise subscription (#707, ADR-039): the one
 * subscription of an organization's installation, held by the platform, whose
 * members each write in a storage of their own. `@memorysmithapp/contracts`
 * carries the same value for the clients, and a test of Access keeps them equal.
 */

/** The perpetual identifier of the enterprise subscription, a ULID like any other (INV-11). */
export const ENTERPRISE_SUBSCRIPTION_ID = '00000000000000000000000ENT';
