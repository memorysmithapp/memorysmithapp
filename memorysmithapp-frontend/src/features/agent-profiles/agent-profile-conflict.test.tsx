// @vitest-environment happy-dom
/**
 * A profile rewritten on the web while it changed elsewhere (#593): the save is
 * refused, the edit stays in the form, the profile as it is saved now is shown,
 * and the person saves theirs over it, on its revision, or takes the saved one.
 */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { ApiError } from '../../shared/api/error-mapper';
import type { ProfileForm as ProfileFormType } from './AgentProfilesPage';

const NOTEBOOK = '01J8X2K9QZ3M4N5P6R7S8T9V0A';
const OPENED = {
  name: 'Smith',
  description: 'An auditor',
  content: '## Role\n\nAudits.',
  revision: 'r1',
};
const SAVED_NOW = {
  name: 'Smith',
  description: 'An auditor, rewritten by the assistant',
  content: '## Role\n\nAudits the entries of the quarter.',
  revision: 'r2',
  updatedAt: '2026-12-04T10:00:00.000Z',
};

const api = vi.hoisted(() => ({
  put: vi.fn(),
  get: vi.fn(),
}));

vi.mock('../../shared/api/source', () => ({
  putAgentProfile: api.put,
  getAgentProfile: api.get,
  listAgentProfiles: vi.fn(async () => []),
  deleteAgentProfile: vi.fn(),
}));

// The editor of a note draws the definition (#650); here a box stands in for
// it, holding what the form gives it and handing back what is typed.
vi.mock('../../shared/components/NoteContent', () => ({
  ReadOnlyMarkdown: ({ markdown }: { markdown: string }) => <div>{markdown}</div>,
  MarkdownField: ({
    markdown,
    onChange,
  }: {
    markdown: string;
    onChange: (markdown: string) => void;
  }) => <textarea value={markdown} onChange={(event) => onChange(event.target.value)} />,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let ProfileForm: typeof ProfileFormType;
let host: HTMLDivElement;
let root: Root;
let done: Mock<() => void>;

beforeAll(async () => {
  await (await import('../../i18n')).default.changeLanguage('en_US');
  ({ ProfileForm } = await import('./AgentProfilesPage'));
}, 30_000);

beforeEach(async () => {
  api.put.mockReset();
  api.get.mockReset();
  api.put
    .mockRejectedValueOnce(new ApiError('CONFLICT', 'changed', 409))
    .mockResolvedValue({ ...SAVED_NOW, revision: 'r3' });
  api.get.mockResolvedValue(SAVED_NOW);
  done = vi.fn();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <ProfileForm notebookId={NOTEBOOK} existing={OPENED} taken={[]} onDone={done} />
      </QueryClientProvider>,
    );
  });
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});

function definition(): HTMLTextAreaElement {
  return host.querySelector('textarea')!;
}

async function type(value: string): Promise<void> {
  const field = definition();
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function submit(): Promise<void> {
  await act(async () => {
    host.querySelector('form')!.requestSubmit();
  });
  await settle();
}

async function click(label: string): Promise<void> {
  const button = [...host.querySelectorAll('button')].find(
    (each) => each.textContent?.trim() === label,
  );
  expect(button, `no button ${label}`).toBeDefined();
  await act(async () => {
    button!.click();
  });
  await settle();
}

describe('a profile that changed while it was edited', () => {
  it('keeps the edit, shows the profile saved now, and saves the edit over it', async () => {
    await type('## Role\n\nMy rewrite.');
    await submit();

    const text = host.textContent ?? '';
    expect(text).toContain('This profile changed while you edited it.');
    expect(text).toContain('An auditor, rewritten by the assistant');
    expect(text).toContain('Audits the entries of the quarter.');
    expect(definition().value).toBe('## Role\n\nMy rewrite.');
    expect(api.get).toHaveBeenCalledWith(NOTEBOOK, 'Smith');
    expect(done).not.toHaveBeenCalled();

    await click('Save mine over it');
    expect(api.put).toHaveBeenLastCalledWith(NOTEBOOK, 'Smith', {
      description: 'An auditor',
      content: '## Role\n\nMy rewrite.',
      baseRevision: 'r2',
    });
    expect(done).toHaveBeenCalled();
  });

  it('takes the saved profile into the form and drops the edit', async () => {
    await type('## Role\n\nMy rewrite.');
    await submit();
    await click('Take the saved one');

    expect(definition().value).toBe('## Role\n\nAudits the entries of the quarter.');
    expect(host.textContent).not.toContain('This profile changed while you edited it.');
    expect(api.put).toHaveBeenCalledTimes(1);

    await submit();
    expect(api.put).toHaveBeenLastCalledWith(
      NOTEBOOK,
      'Smith',
      expect.objectContaining({ baseRevision: 'r2' }),
    );
  });
});
