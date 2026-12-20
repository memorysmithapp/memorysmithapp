/**
 * The options of `deliver`, each from its flag, or else from the variable of
 * the same name. The variables are read after the installation file is
 * loaded, so what `.env.<environment>` says counts as much as what the
 * environment of the process says, and a flag given still wins (#692).
 */

export interface DeliverFlags {
  readonly alarms?: boolean | undefined;
  readonly dashboards?: boolean | undefined;
  readonly tracing?: boolean | undefined;
  readonly waf?: boolean | undefined;
  readonly 'without-community'?: boolean | undefined;
  readonly acknowledge?: string | undefined;
}

export interface DeliverOptions {
  readonly alarms: boolean;
  readonly dashboards: boolean;
  readonly tracing: boolean;
  /** AWS WAF in front of the site, the API and the connector (#709): `--waf` or `WAF`. */
  readonly waf: boolean;
  /** The requests per address and five minutes, from `WAF_RATE_LIMIT`; the default when empty. */
  readonly wafRateLimit: string | undefined;
  /** `free` or `none`, from `WAF_PLAN`; `none` when empty. */
  readonly wafPlan: string | undefined;
  readonly 'without-community': boolean;
  readonly acknowledge: string | undefined;
}

type Variables = Readonly<Record<string, string | undefined>>;

export function deliverOptionsOf(flags: DeliverFlags, variables: Variables): DeliverOptions {
  const on = (name: string): boolean => variables[name]?.trim() === 'true';
  return {
    alarms: flags.alarms ?? on('ALARMS'),
    dashboards: flags.dashboards ?? on('DASHBOARDS'),
    tracing: flags.tracing ?? on('TRACING'),
    waf: flags.waf ?? on('WAF'),
    wafRateLimit: variables['WAF_RATE_LIMIT']?.trim() || undefined,
    wafPlan: variables['WAF_PLAN']?.trim() || undefined,
    'without-community': flags['without-community'] ?? on('WITHOUT_COMMUNITY'),
    acknowledge: flags.acknowledge ?? (variables['ACKNOWLEDGE']?.trim() || undefined),
  };
}
