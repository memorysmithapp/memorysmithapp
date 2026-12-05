/**
 * Every key the interface asks for by name exists in both languages: a key a
 * change of the locales drops shows its code to the person instead of a word
 * (the help of every page heading read `shelf.help`).
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import en from './locales/en_US.json';
import pt from './locales/pt_BR.json';

type Tree = { [key: string]: Tree | string };

const SOURCE = join(__dirname, '..');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.test\./.test(name) ? [path] : [];
  });
}

/** Whether the locale holds the key, or its plural forms. */
function holds(locale: Tree, key: string): boolean {
  const parts = key.split('.');
  const leaf = parts.pop()!;
  let node: Tree | string | undefined = locale;
  for (const part of parts) node = typeof node === 'object' ? node[part] : undefined;
  if (typeof node !== 'object') return false;
  return [leaf, `${leaf}_one`, `${leaf}_other`].some((each) => node[each] !== undefined);
}

describe('the keys of the interface', () => {
  it('exist in en_US and pt_BR', () => {
    const missing = new Set<string>();
    for (const file of sources(SOURCE)) {
      const text = readFileSync(file, 'utf8');
      for (const match of text.matchAll(/\bt\(\s*'([a-zA-Z]\w*(?:\.\w+)+)'/g)) {
        const key = match[1]!;
        if (!holds(en as Tree, key) || !holds(pt as Tree, key)) missing.add(key);
      }
    }
    expect([...missing]).toEqual([]);
  });
});
