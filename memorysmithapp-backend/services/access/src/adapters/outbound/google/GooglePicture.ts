/**
 * The photo of a Google account, from the address its token carries in the
 * claim `picture`, which the pool maps to the attribute of the same name on
 * every sign-in through Google (#705, RN-ACC-046).
 *
 * Only an address of `googleusercontent.com` over https is fetched: the
 * attribute is written by the pool's mapping, and a trigger that fetched any
 * address it held would reach wherever that address pointed. A 404 says the
 * person has no photo; every other failure is unknown, and it never throws,
 * within a budget well inside the five seconds the pool gives the trigger.
 */

import type { DirectoryAnswer, DirectoryPictures } from '../../../application/federated-face.js';

/** The side Google is asked for: the closest to what the interface draws. */
const SIDE = 256;

/** The address to fetch, sized, or null when it is not a photo of Google. */
export function googlePictureUrl(address: string | undefined): string | null {
  if (!address) return null;
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.googleusercontent.com')) return null;
  // Google sizes and encodes a photo by the options after the `=` of its path,
  // `=s96-c` by default. `-rj` asks for a JPEG: the same photo as a PNG of
  // 256 pixels passed the 64 KiB a picture may weigh, and became initials.
  const at = url.pathname.lastIndexOf('=');
  const path = at >= 0 ? url.pathname.slice(0, at) : url.pathname;
  url.pathname = `${path}=s${SIDE}-c-rj`;
  return url.toString();
}

export class GooglePicture implements DirectoryPictures {
  constructor(
    private readonly url: string,
    private readonly budgetMs = 2000,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async pictureOf(): Promise<DirectoryAnswer> {
    try {
      const response = await this.fetchFn(this.url, {
        signal: AbortSignal.timeout(this.budgetMs),
        redirect: 'error',
      });
      if (response.status === 404) return { kind: 'none' };
      if (!response.ok) return { kind: 'unknown' };
      const mime = (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
      return {
        kind: 'picture',
        picture: { mime, bytes: new Uint8Array(await response.arrayBuffer()) },
      };
    } catch {
      return { kind: 'unknown' };
    }
  }
}
