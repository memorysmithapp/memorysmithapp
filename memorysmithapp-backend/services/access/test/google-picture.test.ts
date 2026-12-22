/**
 * The photo of a Google account, the face of a person who signs in through
 * Google (#705, RN-ACC-046).
 */

import { describe, expect, it } from 'vitest';
import { GooglePicture, googlePictureUrl } from '../src/adapters/outbound/google/GooglePicture.js';

describe('the address of the photo', () => {
  it('asks Google for the photo at the size the interface draws, as a JPEG', () => {
    expect(googlePictureUrl('https://lh3.googleusercontent.com/a/ACg8ocK=s96-c')).toBe(
      'https://lh3.googleusercontent.com/a/ACg8ocK=s256-c-rj',
    );
    // A photo with no options, or with others, gets the same ones.
    expect(googlePictureUrl('https://lh3.googleusercontent.com/a/ACg8ocK')).toBe(
      'https://lh3.googleusercontent.com/a/ACg8ocK=s256-c-rj',
    );
    expect(googlePictureUrl('https://lh3.googleusercontent.com/a/ACg8ocK=s400-p-k-rw')).toBe(
      'https://lh3.googleusercontent.com/a/ACg8ocK=s256-c-rj',
    );
  });

  it('fetches nothing outside googleusercontent.com over https', () => {
    expect(googlePictureUrl(undefined)).toBeNull();
    expect(googlePictureUrl('not an address')).toBeNull();
    expect(googlePictureUrl('http://lh3.googleusercontent.com/a/x')).toBeNull();
    expect(googlePictureUrl('https://googleusercontent.com.evil.example/a/x')).toBeNull();
    expect(googlePictureUrl('https://169.254.169.254/latest/meta-data')).toBeNull();
  });
});

describe('what Google answers', () => {
  const answering = (response: Response) => async () => response;

  it('is the picture, with its type', async () => {
    const bytes = new Uint8Array([0xff, 0xd8, 0xff]);
    const answer = await new GooglePicture(
      'https://lh3.googleusercontent.com/a/x=s256-c-rj',
      2000,
      answering(new Response(bytes, { headers: { 'content-type': 'image/jpeg; charset=binary' } })),
    ).pictureOf();
    expect(answer).toEqual({ kind: 'picture', picture: { mime: 'image/jpeg', bytes } });
  });

  it('is none on a 404, and unknown on any other failure, never thrown', async () => {
    const url = 'https://lh3.googleusercontent.com/a/x=s256-c';
    expect(
      await new GooglePicture(
        url,
        2000,
        answering(new Response(null, { status: 404 })),
      ).pictureOf(),
    ).toEqual({ kind: 'none' });
    expect(
      await new GooglePicture(
        url,
        2000,
        answering(new Response(null, { status: 500 })),
      ).pictureOf(),
    ).toEqual({ kind: 'unknown' });
    expect(
      await new GooglePicture(url, 2000, async () => {
        throw new Error('offline');
      }).pictureOf(),
    ).toEqual({ kind: 'unknown' });
  });
});
