// @vitest-environment happy-dom
/**
 * The addresses of the community, on an installation with its community off:
 * they answer as no page, the way the API answers them, and never draw the
 * page they would. Rendered to static markup.
 */

import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { loadTestConfig } from '../shared/config/runtime-config.fixture';
import { CommunityOnly } from './NotFound';

beforeAll(async () => {
  await (await import('../i18n')).default.changeLanguage('en_US');
}, 30_000);

afterEach(async () => {
  await loadTestConfig(true);
});

const page = () =>
  renderToStaticMarkup(
    <CommunityOnly>
      <p>The community page</p>
    </CommunityOnly>,
  );

describe('a page of the community', () => {
  it('is drawn where the community is on', async () => {
    await loadTestConfig(true);
    expect(page()).toContain('The community page');
  });

  it('is not found where the community is off', async () => {
    await loadTestConfig(false);
    const html = page();
    expect(html).not.toContain('The community page');
    expect(html).toContain('Not found.');
  });
});
