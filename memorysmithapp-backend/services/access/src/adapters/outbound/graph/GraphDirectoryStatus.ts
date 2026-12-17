/**
 * Whether Microsoft Entra ID still holds a person, asked of Microsoft Graph
 * with the app's own credential on every refresh of a federated token.
 *
 * The person is found by the address MemorySmith holds, which the provider
 * sent from `mail` or, with `IDP_EMAIL_CLAIM=preferred_username`, from the
 * user principal name: Graph is asked for either. Reading `accountEnabled`
 * takes the application permission `User.Read.All` with admin consent; until
 * the organization grants it, Graph refuses or leaves the field out, and the
 * answer is unknown. Every failure is unknown, and it never throws, within a
 * budget well inside the five seconds the pool gives the trigger.
 */

import type { DirectoryStanding, DirectoryStatus } from '../../../application/directory-status.js';
import type { Email } from '../../../domain/values.js';
import { graphTokenOf, type GraphApp } from './graph-app.js';

export class GraphDirectoryStatus implements DirectoryStatus {
  constructor(
    private readonly app: GraphApp,
    private readonly budgetMs = 2000,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async standingOf(email: Email): Promise<DirectoryStanding> {
    try {
      const signal = AbortSignal.timeout(this.budgetMs);
      const token = await graphTokenOf(this.app, signal, this.fetchFn);
      if (!token) return 'unknown';
      // A quote of OData is written twice inside a literal.
      const address = email.value.replaceAll("'", "''");
      const query = new URLSearchParams({
        $filter: `userPrincipalName eq '${address}' or mail eq '${address}'`,
        $select: 'accountEnabled',
      });
      const response = await this.fetchFn(
        `https://graph.microsoft.com/v1.0/users?${query.toString()}`,
        { signal, headers: { authorization: `Bearer ${token}` } },
      );
      if (!response.ok) return 'unknown';
      const body = (await response.json()) as { value?: unknown };
      if (!Array.isArray(body.value)) return 'unknown';
      if (body.value.length === 0) return 'gone';
      const enabled = body.value.map(
        (user) => (user as { accountEnabled?: unknown }).accountEnabled,
      );
      if (enabled.includes(true)) return 'enabled';
      if (enabled.every((each) => each === false)) return 'disabled';
      return 'unknown';
    } catch {
      return 'unknown';
    }
  }
}
