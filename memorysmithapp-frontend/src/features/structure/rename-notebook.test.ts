/**
 * Renaming a notebook from its page (#578, RN-KNW-099): what is sent, what the
 * screen shows before the next read, and what a refusal says.
 */

import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import { ApiError } from '../../shared/api/error-mapper';
import type { NotebookStructure, NotebookSummary } from '../../shared/types/api';
import {
  heldName,
  renameOf,
  renameRefusal,
  shelfRenamed,
  structureRenamed,
} from './rename-notebook';

const t = ((key: string, values?: Record<string, unknown>) =>
  values ? `${key} ${JSON.stringify(values)}` : key) as unknown as TFunction;

describe('renaming a notebook', () => {
  it('sends the typed name trimmed, and nothing while it is empty, too long or the same', () => {
    expect(renameOf('Achados', '  Achados de auditoria ')).toBe('Achados de auditoria');
    expect(renameOf('Achados', '   ')).toBeNull();
    expect(renameOf('Achados', 'Achados')).toBeNull();
    expect(renameOf('Achados', 'x'.repeat(121))).toBeNull();
  });

  it('shows the new name in the bar and on the shelf before the reads confirm it', () => {
    const structure = { notebook: { id: 'V1', name: 'Achados' } } as unknown as NotebookStructure;
    expect(structureRenamed(structure, 'Novo').notebook.name).toBe('Novo');

    const shelf = [
      { id: 'V1', name: 'Achados' },
      { id: 'V2', name: 'Outro' },
    ] as unknown as NotebookSummary[];
    expect(shelfRenamed(shelf, 'V1', 'Novo').map((each) => each.name)).toEqual(['Novo', 'Outro']);
  });

  it('says a name already taken, the refusal of the API, or what the error means', () => {
    const taken = new ApiError('CONFLICT', 'exists', 409, { code: 'ALREADY_EXISTS' });
    expect(renameRefusal(taken, t, 'Outro')).toBe('notebookRename.nameTaken {"name":"Outro"}');

    const forbidden = new ApiError('FORBIDDEN', 'Only the owner renames a notebook.', 403);
    expect(renameRefusal(forbidden, t, 'Outro')).toBe('Only the owner renames a notebook.');

    expect(renameRefusal(new Error('offline'), t, 'Outro')).toMatch(/^errors\./);
  });

  it('names the notebook that holds the name as it is called, not as it was typed (#594)', () => {
    const shelf = [
      { id: 'V2', name: 'Direito Imobiliário' },
      { id: 'V3', name: 'Astronomia' },
    ];
    const named = new ApiError('CONFLICT', 'exists', 409, { notebookId: 'V2' });
    expect(renameRefusal(named, t, 'direito imobiliario', shelf)).toBe(
      'notebookRename.nameTaken {"name":"Direito Imobiliário"}',
    );
    // With no holder in the refusal, the name that meets it, whatever its case and accents.
    const bare = new ApiError('CONFLICT', 'exists', 409);
    expect(renameRefusal(bare, t, 'DIREITO IMOBILIARIO', shelf)).toBe(
      'notebookRename.nameTaken {"name":"Direito Imobiliário"}',
    );
    expect(heldName('Outro', shelf)).toBe('Outro');
  });
});
