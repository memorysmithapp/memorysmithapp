/**
 * The namespace the system tables keep for themselves (#517, RN-KNW-094),
 * and how a name is read against it (#620): after its compatibility forms
 * are folded, its invisible characters dropped, every dash read as a hyphen
 * and the letters that look like the Latin ones of the word read as them, so
 * `system‐x` with a Unicode hyphen or `ѕystem-x` with a Cyrillic ѕ cannot pass
 * for a system table on the page.
 */

export const SYSTEM_TABLE_PREFIX = 'system-';

/** Letters of other scripts drawn like the Latin letters of `system`. */
const LOOK_ALIKES: Readonly<Record<string, string>> = {
  ѕ: 's', // Cyrillic dze
  у: 'y', // Cyrillic u
  ү: 'y', // Cyrillic straight u
  γ: 'y', // Greek gamma
  т: 't', // Cyrillic te
  τ: 't', // Greek tau
  е: 'e', // Cyrillic ie
  ё: 'e',
  ε: 'e', // Greek epsilon
  м: 'm', // Cyrillic em
};

export function foldedName(name: string): string {
  return [
    ...name
      .normalize('NFKC')
      .replace(/[\p{Cf}]/gu, '')
      .replace(/[\p{Pd}−]/gu, '-')
      .trim()
      .toLowerCase(),
  ]
    .map((each) => LOOK_ALIKES[each] ?? each)
    .join('');
}

/** Whether a name is in the namespace the system tables keep for themselves. */
export function isSystemName(name: string): boolean {
  return foldedName(name).startsWith(SYSTEM_TABLE_PREFIX);
}
