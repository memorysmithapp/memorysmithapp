/**
 * Whether the clients of a delivered pool admit the password (#705).
 *
 * memorysmith.app signs in only through Google and Microsoft. The synthesis
 * already refuses a production that admits the password, and this reads the
 * pool itself after the delivery, so that whatever reached it some other way
 * fails the release before it is tagged.
 */

export interface DeliveredClient {
  /** What the client is, as the refusal names it. */
  readonly name: string;
  readonly supportedIdentityProviders: readonly string[];
}

/** Why the pool fails the check, one line per client, or an empty list when it passes. */
export function passwordAdmissions(clients: readonly DeliveredClient[]): string[] {
  return clients.flatMap((client) => {
    if (client.supportedIdentityProviders.length === 0) {
      return [`${client.name} admits no provider at all, so nobody can sign in through it.`];
    }
    return client.supportedIdentityProviders.includes('COGNITO')
      ? [
          `${client.name} admits the password (COGNITO) beside ${client.supportedIdentityProviders.filter((each) => each !== 'COGNITO').join(', ') || 'nothing else'}.`,
        ]
      : [];
  });
}
