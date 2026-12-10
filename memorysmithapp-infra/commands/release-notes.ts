/**
 * Prints the notes of a version, as CHANGELOG.md writes them, for the GitHub
 * Release the production pipeline creates, and after them what an installation
 * crossing the version has to do, as upgrades.json declares it (#668).
 *
 *   pnpm -C memorysmithapp-infra release-notes [X.Y.Z]
 */

import { baseVersionOf, changelogSection } from './lib/release.js';
import { readText } from './lib/repository.js';
import { readUpgrades } from './lib/served.js';
import { notesWithUpgrading } from './lib/upgrades.js';

const version = process.argv[2] ?? baseVersionOf(readText('package.json'));
const notes = version ? changelogSection(readText('CHANGELOG.md'), version) : null;

if (!version || !notes) {
  console.error(`CHANGELOG.md has no notes for ${version ?? 'the base version'}.`);
  process.exit(1);
}
process.stdout.write(notesWithUpgrading(notes, readUpgrades(), version) + '\n');
