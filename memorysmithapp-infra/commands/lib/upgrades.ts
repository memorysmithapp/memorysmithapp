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
const DECLARED = /^[A-Z][A-Z0-9_]*(=[^=\s]+)?$/;

export type StepTime = 'before' | 'after';

export type Edition = 'open' | 'enterprise';

/**
 * To whom a step applies (#736): every installation, unless it narrows them.
 * `project` true is memorysmith.app's own, false any other; `declared` is a
 * variable the installation declares, `NAME` with any value or `NAME=value`.
 */
export interface Applicability {
  readonly edition?: Edition;
  readonly project?: boolean;
  readonly declared?: string;
}

/** When a variable step is already done by what the installation declares (#736). */
export type Met = { readonly unset: true } | { readonly set: true } | { readonly not: string };

interface StepBase {
  readonly when: StepTime;
  readonly reason: string;
  readonly applies?: Applicability;
  /** Nothing is required of whoever leaves it undone, so it never asks for an acknowledgement. */
  readonly optional?: boolean;
}

/** One thing a person or a pipeline does, before the deploy or after it. */
export type Step = StepBase &
  (
    | { readonly kind: 'job'; readonly job: string }
    | { readonly kind: 'variable'; readonly name: string; readonly metBy?: Met }
    | { readonly kind: 'install-account' }
    | { readonly kind: 'action' }
  );

export interface VersionUpgrade {
  /** The oldest version this one may be delivered over. */
  readonly floor?: string;
  readonly steps: readonly Step[];
}

export type Upgrades = ReadonlyMap<string, VersionUpgrade>;

/**
 * What a delivery declares, against which a step applies and is met (#736):
 * whether it is the project's own, its edition, and the value of a variable,
 * empty when it is not declared.
 */
export interface Declaration {
  readonly project: boolean;
  readonly edition: Edition;
  readonly value: (name: string) => string;
}

/** A step of the version that declares it, and whether the declaration already does it. */
export type CrossedStep = Step & { readonly version: string; readonly met: boolean };

/** A step of a crossed version that does not apply to the installation, and why. */
export interface LeftOutStep {
  readonly version: string;
  readonly step: Step;
  readonly why: string;
}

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
      const base: StepBase = {
        when: step['when'] as StepTime,
        reason: (step['reason'] as string).trim(),
        ...applicabilityOf(step['applies'], where, fail),
        ...(step['optional'] === undefined
          ? {}
          : step['optional'] === true
            ? { optional: true }
            : fail(`${where} is optional only as true.`)),
      };
      if (step['met'] !== undefined && step['kind'] !== 'variable') {
        fail(`${where} says when it is met, and only a variable step can be.`);
      }
      switch (step['kind']) {
        case 'job':
          if (typeof step['job'] !== 'string' || step['job'].trim() === '') {
            fail(`${where} names no job.`);
          }
          return { ...base, kind: 'job', job: step['job'] as string };
        case 'variable':
          if (typeof step['name'] !== 'string' || !VARIABLE.test(step['name'])) {
            fail(`${where} names no variable.`);
          }
          return {
            ...base,
            kind: 'variable',
            name: step['name'] as string,
            ...(step['met'] === undefined ? {} : { metBy: metOf(step['met'], where, fail) }),
          };
        case 'install-account':
          return { ...base, kind: 'install-account' };
        case 'action':
          return { ...base, kind: 'action' };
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

function applicabilityOf(
  raw: unknown,
  where: string,
  fail: (message: string) => never,
): { applies?: Applicability } {
  if (raw === undefined) return {};
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return fail(`${where} declares to whom it applies with no object.`);
  }
  const { edition, project, declared, ...rest } = raw as Record<string, unknown>;
  if (Object.keys(rest).length > 0) {
    fail(`${where} applies by ${Object.keys(rest).join(', ')}, which no delivery reads.`);
  }
  if (edition !== undefined && edition !== 'open' && edition !== 'enterprise') {
    fail(`${where} applies to the edition "${String(edition)}": it is open or enterprise.`);
  }
  if (project !== undefined && typeof project !== 'boolean') {
    fail(`${where} applies to the project only as true or false.`);
  }
  if (declared !== undefined && (typeof declared !== 'string' || !DECLARED.test(declared))) {
    fail(`${where} applies with "${String(declared)}" declared: write NAME or NAME=value.`);
  }
  const applies: Applicability = {
    ...(edition === undefined ? {} : { edition: edition as Edition }),
    ...(project === undefined ? {} : { project: project as boolean }),
    ...(declared === undefined ? {} : { declared: declared as string }),
  };
  return Object.keys(applies).length === 0
    ? fail(`${where} declares to whom it applies, and names nobody.`)
    : { applies };
}

function metOf(raw: unknown, where: string, fail: (message: string) => never): Met {
  const met = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  if (Object.keys(met).length === 1) {
    if (met['unset'] === true) return { unset: true };
    if (met['set'] === true) return { set: true };
    if (typeof met['not'] === 'string' && met['not'] !== '') return { not: met['not'] };
  }
  return fail(`${where} is met by neither {"unset": true}, {"set": true} nor {"not": "<value>"}.`);
}

/** Why a step does not apply to a declaration, or null when it does. */
export function leftOutBecause(step: Step, declaration: Declaration): string | null {
  if (step.kind === 'install-account' && declaration.project) {
    return 'of an installation of somebody else';
  }
  const { applies } = step;
  if (!applies) return null;
  if (applies.edition !== undefined && applies.edition !== declaration.edition) {
    return `of the ${applies.edition} edition`;
  }
  if (applies.project === true && !declaration.project) return 'of memorysmith.app only';
  if (applies.project === false && declaration.project)
    return 'of an installation of somebody else';
  if (applies.declared !== undefined) {
    const [name = '', expected] = applies.declared.split('=');
    const value = declaration.value(name);
    if (expected === undefined ? value === '' : value !== expected) {
      return `only with ${applies.declared}`;
    }
  }
  return null;
}

/** Whether a declaration already does a step: an optional one always, a variable one when it says. */
export function isMet(step: Step, declaration: Declaration): boolean {
  if (step.optional) return true;
  if (step.kind !== 'variable' || !step.metBy) return false;
  const value = declaration.value(step.name);
  if ('unset' in step.metBy) return value === '';
  if ('set' in step.metBy) return value !== '';
  return value !== step.metBy.not;
}

export interface Crossing {
  /** The version to deliver first, when the installation is below a floor. */
  readonly floor: { readonly version: string; readonly floor: string } | null;
  readonly before: readonly CrossedStep[];
  readonly after: readonly CrossedStep[];
  /** The steps of the crossed versions that do not apply to the installation (#736). */
  readonly leftOut: readonly LeftOutStep[];
}

/**
 * What a delivery from `from` to `to` crosses: every version after the one
 * served, up to the one delivered, compared by their cores, so a prerelease of
 * staging crosses its own version. A first delivery, from nothing, crosses
 * nothing, and so does a delivery of an older version. A step reaches only the
 * installations it applies to, by what the delivery declares (#736): its
 * edition, whether it is the project's own, which has no `install-account`, and
 * its variables; the others are left out, each with why.
 */
export function crossing(input: {
  readonly upgrades: Upgrades;
  readonly from: string | null;
  readonly to: string;
  readonly declaration: Declaration;
}): Crossing {
  const { from, declaration } = input;
  if (from === null) return { floor: null, before: [], after: [], leftOut: [] };
  const crossed = [...input.upgrades.entries()]
    .filter(
      ([version]) => compareVersions(version, from) > 0 && compareVersions(version, input.to) <= 0,
    )
    .sort(([a], [b]) => compareVersions(a, b));

  const floored = crossed.find(([, upgrade]) =>
    upgrade.floor === undefined ? false : compareVersions(from, upgrade.floor) < 0,
  );
  const steps: CrossedStep[] = [];
  const leftOut: LeftOutStep[] = [];
  for (const [version, upgrade] of crossed) {
    for (const step of upgrade.steps) {
      const why = leftOutBecause(step, declaration);
      if (why === null) steps.push({ ...step, version, met: isMet(step, declaration) });
      else leftOut.push({ version, step, why });
    }
  }
  return {
    floor: floored ? { version: floored[0], floor: floored[1].floor as string } : null,
    before: steps.filter((step) => step.when === 'before'),
    after: steps.filter((step) => step.when === 'after'),
    leftOut,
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
 * a variable never covers the steps of a later version. Steps the declaration
 * already meets, or that are optional, ask for no acknowledgement (#736).
 */
export function crossingRefusal(input: {
  readonly crossing: Crossing;
  readonly from: string | null;
  readonly to: string;
  readonly acknowledged: string | null;
}): string | null {
  const { floor } = input.crossing;
  const before = input.crossing.before.filter((step) => !step.met);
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
  return steps.map(
    (step) =>
      `  ${step.version}${step.met ? (step.optional ? ' (optional)' : ' (already met)') : ''}: ${stepLine(step, environment)}`,
  );
}

/** The line that says how many steps were left out and why, or null when none was (#736). */
export function leftOutLine(leftOut: readonly LeftOutStep[]): string | null {
  if (leftOut.length === 0) return null;
  const counted = new Map<string, number>();
  for (const { why } of leftOut) counted.set(why, (counted.get(why) ?? 0) + 1);
  const reasons = [...counted].map(([why, count]) => `${count} ${why}`).join(', ');
  return `  ${leftOut.length} step(s) left out, which do not apply to this installation: ${reasons}.`;
}

/** What narrows a step, as the notes of a release say it, or empty. */
function qualifiersOf(step: Step): string[] {
  const qualifiers: string[] = [];
  if (step.applies?.edition) qualifiers.push(`${step.applies.edition} edition only`);
  if (step.applies?.project === true) qualifiers.push('memorysmith.app only');
  if (step.applies?.project === false) qualifiers.push('installations of somebody else only');
  if (step.applies?.declared) qualifiers.push(`only with ${step.applies.declared}`);
  if (step.optional) qualifiers.push('optional');
  return qualifiers;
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
      const qualifiers = qualifiersOf(step);
      lines.push(
        `- ${when === 'before' ? 'Before' : 'After'} the deploy${qualifiers.length > 0 ? ` (${qualifiers.join(', ')})` : ''}: ${stepLine(step)}`,
      );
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
