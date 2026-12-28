/** The link that opens the share dialog filled in (#747, RN-AGT-093). */

import { describe, expect, it } from 'vitest';
import { readShareLinkFragment, shareLinkFragment } from '../src/share-link.js';

describe('the link that asks to share a notebook', () => {
  it('reads back what it was written with, a plus included', () => {
    for (const email of ['bia@example.com', 'bia+casa@example.com', 'bia@mail.example.com']) {
      const request = { email, access: 'content-editor' } as const;
      expect(readShareLinkFragment(`#${shareLinkFragment(request)}`)).toEqual(request);
    }
  });

  it('is not any other fragment, nor one that is malformed', () => {
    for (const fragment of [
      '',
      '#a-heading',
      '#share=reader',
      '#share=owner&email=bia%40example.com',
      '#share=model-reader&email=bia%40example.com',
      '#share=reader&email=bia',
      // No dot in the domain, which no account has.
      '#share=reader&email=bia%40example',
      // Letters that look like others, or that nobody sees.
      `#share=reader&email=${encodeURIComponent('bi\u0430@example.com')}`,
      `#share=reader&email=${encodeURIComponent('bia@ex\u0430mple.com')}`,
      `#share=reader&email=${encodeURIComponent('bia\u3164@example.com')}`,
      '#share=reader&email=bia%40example.com%2Cana%40example.com',
      '#share=reader&email=bia%40example.com%0Aana',
      `#share=reader&email=${'a'.repeat(260)}%40example.com`,
    ]) {
      expect(readShareLinkFragment(fragment), fragment).toBeNull();
    }
  });
});
