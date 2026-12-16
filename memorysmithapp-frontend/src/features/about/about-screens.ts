/** Every screen the interface serves, in the order a person meets them (#401). */
export const INTERFACE = [
  'notebooks',
  'folders',
  'guidance',
  'profiles',
  'files',
  'tables',
  'dashboards',
  'model',
  'sessions',
  'graph',
  'search',
  'sharing',
  'community',
  'transfers',
] as const;

export type Screen = (typeof INTERFACE)[number];

/**
 * The screens an installation serves: one with its community off has no
 * Community screen.
 */
export function screensOf(community: boolean): readonly Screen[] {
  return community ? INTERFACE : INTERFACE.filter((screen) => screen !== 'community');
}

/**
 * The key of what a screen is. A model and the search say the community in
 * their words, so an installation with it off reads words without it.
 */
export function definitionKey(screen: Screen, community: boolean): string {
  return !community && (screen === 'model' || screen === 'search')
    ? `about.interface.${screen}.definitionNoCommunity`
    : `about.interface.${screen}.definition`;
}
