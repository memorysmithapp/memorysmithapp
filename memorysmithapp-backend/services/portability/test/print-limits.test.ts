/** What keeps the renderer free for the next print (#746). */

import type { S3Client } from '@aws-sdk/client-s3';
import type { Page } from 'puppeteer-core';
import { describe, expect, it, vi } from 'vitest';
import { ulid } from '@memorysmithapp/kernel';
import * as chromium from '../src/adapters/chromium.js';
import { S3PrintOutput } from '../src/adapters/prints.js';
import { PRINT_DEADLINE_MILLIS, printIsLate } from '../src/application/Prints.js';

describe('a print nobody waits for any longer', () => {
  it('is told from one still awaited by when it was asked', () => {
    const printId = ulid();
    expect(printIsLate(printId, Date.now())).toBe(false);
    expect(printIsLate(printId, Date.now() + PRINT_DEADLINE_MILLIS + 1000)).toBe(true);
  });
});

describe('a page that stops answering', () => {
  it('is given up on in its time, and not when the browser gives up', async () => {
    const page = {
      url: () => 'https://app.test/notebooks/x/print',
      evaluate: () => new Promise(() => undefined),
    } as unknown as Page;
    const outcome = await Promise.race([
      chromium.outcomeOf(page, 'https://app.test', '.ready', 100),
      new Promise((resolve) => setTimeout(() => resolve('still waiting'), 2000)),
    ]);
    expect(outcome).toBe('TIMED_OUT');
  });
});

describe('the name kept beside the file', () => {
  it('fits what the store takes, whole characters only', async () => {
    const send = vi.fn(async (_command: { input: { Metadata?: Record<string, string> } }) => ({}));
    const output = new S3PrintOutput({ send } as unknown as S3Client, 'bucket');
    await output.keep('s', 'p', new Uint8Array(), `${'語'.repeat(120)} - ${'😀'.repeat(120)}`);
    const kept = send.mock.calls[0]?.[0].input.Metadata?.['note-name'] ?? '';
    expect(kept.length).toBeLessThanOrEqual(1500);
    expect(decodeURIComponent(kept)).toMatch(/^語{120} - (😀)+$/u);

    await output.keep('s', 'p', new Uint8Array(), 'Ata da reunião');
    expect(send.mock.calls[1]?.[0].input.Metadata?.['note-name']).toBe(
      encodeURIComponent('Ata da reunião'),
    );
  });
});
