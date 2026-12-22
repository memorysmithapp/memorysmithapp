/**
 * The community catalog as the platform administrator acts on it (RN-PRT-100):
 * what `pnpm tools catalog` takes, checked before anything reaches an
 * environment. Nothing here reaches one: the command does.
 */

/** The longest reason the core takes for a withdrawal, as `@memorysmithapp/contracts` says it. */
export const WITHDRAWAL_REASON_MAX = 500;

/** The public identifier of a published model: the ULID the catalog shows in its address. */
const PUBLIC_ID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** The subcommands of `catalog`, each with what the help says of it. */
export const CATALOG_SUBCOMMANDS = {
  withdraw: 'Takes a published model out of the community, saying why; its owner reads the reason',
} as const;

export type CatalogSubcommand = keyof typeof CATALOG_SUBCOMMANDS;

export interface Withdrawal {
  readonly publicId: string;
  readonly reason: string;
}

/**
 * What a withdrawal takes, as typed: the subcommand, the public identifier of
 * the model, in any case, and a reason of 1 to 500 characters once trimmed.
 */
export function withdrawalOf(input: {
  readonly subcommand: string | undefined;
  readonly model: string | undefined;
  readonly reason: string | undefined;
}): { ok: true; value: Withdrawal } | { ok: false; error: string } {
  if (input.subcommand !== 'withdraw') {
    return {
      ok: false,
      error: `catalog takes a subcommand: ${Object.keys(CATALOG_SUBCOMMANDS).join(', ')}.`,
    };
  }
  const publicId = input.model?.trim().toUpperCase() ?? '';
  if (!PUBLIC_ID.test(publicId)) {
    return {
      ok: false,
      error:
        '--model takes the public identifier of a published model, the 26 characters at the end of its address in the community.',
    };
  }
  const reason = input.reason?.trim() ?? '';
  if (!reason || reason.length > WITHDRAWAL_REASON_MAX) {
    return {
      ok: false,
      error: `--reason says why, in 1 to ${WITHDRAWAL_REASON_MAX} characters: the owner of the model reads it.`,
    };
  }
  return { ok: true, value: { publicId, reason } };
}

/** The path of the route of the platform that withdraws a published model. */
export function withdrawalPath(publicId: string): string {
  return `/access/platform/catalog/${encodeURIComponent(publicId)}/withdraw`;
}

/** What the command says once the core answered. */
export function withdrawnLines(withdrawal: Withdrawal): string[] {
  return [
    `Withdrew ${withdrawal.publicId} from the community.`,
    'Its owner reads, on the model and in the trail of its notebook, that the operator of this',
    `installation withdrew it, and why: "${withdrawal.reason}".`,
    'Nothing created from it was touched, and its owner may publish it again, as a new publication.',
  ];
}
