/**
 * The two identifiers of the open edition's free subscription (#705, ADR-038):
 * where it lives and who holds it. `@memorysmithapp/contracts` carries the same
 * two values for the clients, and a test of Access keeps them equal.
 */

/** The perpetual identifier of the free subscription, a ULID like any other (INV-11). */
export const FREE_SUBSCRIPTION_ID = '0000000000000000000000FREE';

/** Who holds the free subscription and authors what the platform imports into it (INV-07). */
export const PLATFORM_USER_ID = 'platform';
