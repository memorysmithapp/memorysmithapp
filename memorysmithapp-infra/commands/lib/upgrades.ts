/**
 * What an installation has to do when a delivery crosses a version (#668).
 *
 * `memorysmithapp-infra/upgrades.json` declares, per version, the steps a
 * delivery that crosses it needs, and the oldest version it may be delivered
 * over. A delivery reads the version the installation serves off the
 * `app:version` tag of its stacks, and every version after that one, up to the
 * one being delivered, is crossed. Pure functions over that text, so what
 * decides is testable without AWS.
 */

const SEMVER = /^\d+\.\d+\.\d+$/;
const VARIABLE = /^[A-Z][A-Z0-9_]*$/;

export type StepTime = 'before' | 'after';

/** One thing a person or a pipeline does, before the deploy or after it. */
export type Step =
  | { readonly kind: 'job'; readonly when: StepTime; readonly job: string; readonly reason: string }
  | {
      readonly kind: 'variable';
      readonly when: StepTime;
      readonly name: string;
      readonly reason: string;
    }
  | { readonly kind: 'install-account'; readonly when: StepTime; readonly reason: string }
  | { readonly kind: 'action'; readonly when: StepTime; readonly reason: string };

export interface VersionUpgrade {
  /** The oldest version this one may be delivered over. */
  readonly floor?: string;
  readonly steps: readonly Step[];
}

export type Upgrades = ReadonlyMap<string, VersionUpgrade>;

/** A step of the version that declares it. */
export type CrossedStep = Step & { readonly version: string };

/** The version without its prerelease and its build: `0.28.0-rc.3+abc1234` is `0.28.0`. */
export function coreOf(version: string): string {
  const core = /^(\d+\.\d+\.\d+)(?:[-+].*)?$/.exec(version.trim());
  if (!core?.[1]) throw new Error(`"${version}" is not a version.`);
  return core[1];
}

/** Negative, zero or positive, as `a` sorts before, with or after `b`, by their cores. */
export function compareVersions(a: string, b: string): number {
  const parts = (version: string): number[] => coreOf(version).split('.').map(Number);
  const [left, right] = [parts(a), parts(b)];
  for (let index = 0; index < 3; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/**
 * The steps of `upgrades.json`, read and checked: a file that declares
 * something this module cannot follow is refused whole, never half read.
 */
export function parseUpgrades(text: string): Upgrades {
  const fail = (message: string): never => {
    throw new Error(`upgrades.json: ${message}`);
  };
  const document = JSON.parse(text) as unknown;
  if (typeof document !== 'object' || document === null || !('versions' in document)) {
    fail('declares no "versions".');
  }
  const versions = (document as { versions: unknown }).versions;
  if (typeof versions !== 'object' || versions === null || Array.isArray(versions)) {
    fail('"versions" is not an object of versions.');
  }

  const upgrades = new Map<string, VersionUpgrade>();
  for (const [version, value] of Object.entries(versions as Record<string, unknown>)) {
    if (!SEMVER.test(version)) fail(`"${version}" is not X.Y.Z.`);
    const entry = value as { floor?: unknown; steps?: unknown };
    if (entry.floor !== undefined) {
      if (typeof entry.floor !== 'string' || !SEMVER.test(entry.floor)) {
        fail(`the floor of ${version} is not X.Y.Z.`);
      }
      if (compareVersions(entry.floor as string, version) >= 0) {
        fail(`the floor of ${version} is not older than it.`);
      }
    }
    if (!Array.isArray(entry.steps)) fail(`${version} declares no list of steps.`);
    const steps = (entry.steps as unknown[]).map((raw, index): Step => {
      const where = `step ${index + 1} of ${version}`;
      const step = raw as Record<string, unknown>;
      if (step['when'] !== 'before' && step['when'] !== 'after') {
        fail(`${where} is due neither "before" nor "after" the deploy.`);
      }
      if (typeof step['reason'] !== 'string' || step['reason'].trim() === '') {
        fail(`${where} gives no reason.`);
      }
      const when = step['when'] as StepTime;
      const reason = (step['reason'] as string).trim();
      switch (step['kind']) {
        case 'job':
          if (typeof step['job'] !== 'string' || step['job'].trim() === '') {
            fail(`${where} names no job.`);
          }
          return { kind: 'job', when, job: step['job'] as string, reason };
        case 'variable':
          if (typeof step['name'] !== 'string' || !VARIABLE.test(step['name'])) {
            fail(`${where} names no variable.`);
          }
          return { kind: 'variable', when, name: step['name'] as string, reason };
        case 'install-account':
          return { kind: 'install-account', when, reason };
        case 'action':
          return { kind: 'action', when, reason };
        default:
          return fail(`${where} is of no kind this delivery follows.`);
      }
    });
    upgrades.set(version, {
      ...(entry.floor === undefined ? {} : { floor: entry.floor as string }),
      steps,
    });
  }
  return upgrades;
}

export interface Crossing {
  /** The version to deliver first, when the installation is below a floor. */
  readonly floor: { readonly version: string; readonly floor: string } | null;
  readonly before: readonly CrossedStep[];
  readonly after: readonly CrossedStep[];
}

/**
 * What a delivery from `from` to `to` crosses: every version after the one
 * served, up to the one delivered, compared by their cores, so a prerelease of
 * staging crosses its own version. A first delivery, from nothing, crosses
 * nothing, and so does a delivery of an older version. `install-account` is
 * the preparation of an installation of somebody else, and the project's own
 * has none, so its steps reach only an installation.
 */
export function crossing(input: {
  readonly upgrades: Upgrades;
  readonly from: string | null;
  readonly to: string;
  readonly installation: boolean;
}): Crossing {
  const { from } = input;
  if (from === null) return { floor: null, before: [], after: [] };
  const crossed = [...input.upgrades.entries()]
    .filter(
      ([version]) => compareVersions(version, from) > 0 && compareVersions(version, input.to) <= 0,
    )
    .sort(([a], [b]) => compareVersions(a, b));

  const floored = crossed.find(([, upgrade]) =>
    upgrade.floor === undefined ? false : compareVersions(from, upgrade.floor) < 0,
  );
  const steps = crossed.flatMap(([version, upgrade]) =>
    upgrade.steps
      .filter((step) => input.installation || step.kind !== 'install-account')
      .map((step): CrossedStep => ({ ...step, version })),
  );
  return {
    floor: floored ? { version: floored[0], floor: floored[1].floor as string } : null,
    before: steps.filter((step) => step.when === 'before'),
    after: steps.filter((step) => step.when === 'after'),
  };
}

/** A step as a person follows it, for an environment, or for any with `<environment>`. */
export function stepLine(step: Step, environment = '<environment>'): string {
  switch (step.kind) {
    case 'job':
      return `Run \`pnpm tools data ${step.job} --environment ${environment} --apply\`: ${step.reason}`;
    case 'variable':
      return `Set the variable \`${step.name}\`: ${step.reason}`;
    case 'install-account':
      return `Run \`pnpm -C memorysmithapp-infra install-account --environment ${environment}\`: ${step.reason}`;
    case 'action':
      return step.reason;
  }
}

/**
 * Why a delivery may not go on, or null: an installation below a floor goes to
 * the floor first, and the steps due before the deploy are done and
 * acknowledged by naming the version delivered, so an acknowledgement left in
 * a variable never covers the steps of a later version.
 */
export function crossingRefusal(input: {
  readonly crossing: Crossing;
  readonly from: string | null;
  readonly to: string;
  readonly acknowledged: string | null;
}): string | null {
  const { floor, before } = input.crossing;
  if (floor) {
    return (
      `This installation serves ${input.from ?? 'nothing'}, and ${floor.version} can only be delivered over ${floor.floor} or later. ` +
      `Deliver ${floor.floor} first. Nothing was deployed.`
    );
  }
  if (before.length === 0) return null;
  const target = coreOf(input.to);
  if (input.acknowledged !== null && input.acknowledged.trim() === target) return null;
  return (
    (input.acknowledged
      ? `The acknowledgement names ${input.acknowledged.trim()}, and this delivery is ${target}. `
      : '') +
    `Do the steps due before the deploy, then deliver again with --acknowledge ${target} ` +
    `(ACKNOWLEDGE=${target} in a pipeline). Nothing was deployed.`
  );
}

/** The lines that list the steps of a crossing, by version, for an environment. */
export function crossingLines(steps: readonly CrossedStep[], environment: string): string[] {
  return steps.map((step) => `  ${step.version}: ${stepLine(step, environment)}`);
}

/** The *Upgrading* section of the notes of a version, or null when it declares nothing. */
export function upgradingSection(upgrades: Upgrades, version: string): string | null {
  const upgrade = upgrades.get(version);
  if (!upgrade || (upgrade.steps.length === 0 && upgrade.floor === undefined)) return null;
  const lines = ['### Upgrading', ''];
  if (upgrade.floor) {
    lines.push(`- Deliver ${upgrade.floor} or later before this version.`);
  }
  for (const when of ['before', 'after'] as const) {
    for (const step of upgrade.steps.filter((candidate) => candidate.when === when)) {
      lines.push(`- ${when === 'before' ? 'Before' : 'After'} the deploy: ${stepLine(step)}`);
    }
  }
  return lines.join('\n');
}

/** The notes of a version, followed by its *Upgrading* section when it declares one. */
export function notesWithUpgrading(notes: string, upgrades: Upgrades, version: string): string {
  const upgrading = upgradingSection(upgrades, version);
  return upgrading ? `${notes}\n\n${upgrading}` : notes;
}

/**
 * The version an installation serves: the oldest `app:version` among its
 * stacks, since a delivery that failed halfway left the first ones newer, or
 * null when none exists yet. A stack without the tag is refused, because
 * nothing would say what it serves.
 */
export function servedByStacks(
  stacks: ReadonlyArray<{ readonly name: string; readonly version: string | undefined }>,
): string | null {
  let oldest: string | null = null;
  for (const stack of stacks) {
    if (!stack.version) throw new Error(`${stack.name} carries no app:version tag.`);
    if (oldest === null || compareVersions(stack.version, oldest) < 0) oldest = stack.version;
  }
  return oldest;
}
