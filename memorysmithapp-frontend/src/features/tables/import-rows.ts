import type { FinishedUploadDto, TableImportDto } from '@memorysmithapp/contracts';
import { attachFile, type AttachPhase, type AttachPorts } from '../note/attach';

/**
 * Rows from a file of the person's, into a table, from the Tables page (#615).
 *
 * The file is kept in the notebook first, the way every file is (the upload
 * in parts, RN-PRT-027), and stays among its Attachments as where the rows
 * came from; the import then reads it on the server, which checks every row
 * against the table before it writes and takes the import back whole when a
 * write fails midway. Nothing large passes through an agent.
 *
 * Kept apart from the component so each step is proved without a browser.
 */

/** The type a file is read as, by the end of its name: a browser's guess is not asked. */
const TYPES: Readonly<Record<string, string>> = {
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  tab: 'text/tab-separated-values',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  json: 'application/json',
  xml: 'application/xml',
};

/** What the file input offers. */
export const IMPORT_ACCEPT = '.csv,.tsv,.tab,.xlsx,.json,.xml';

/** Why a file is not imported before anything is sent. */
export type ImportRefusal = 'OLD_EXCEL' | 'UNKNOWN_TYPE' | 'EMPTY';

export class ImportFileRefusal extends Error {
  constructor(readonly reason: ImportRefusal) {
    super(reason);
  }
}

const extensionOf = (name: string): string => {
  const dot = name.lastIndexOf('.');
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
};

/**
 * The type the file is kept and read as. A Windows browser calls a CSV an
 * Excel file and a TSV nothing at all, so the name decides.
 */
export function importTypeOf(name: string): string | ImportRefusal {
  const extension = extensionOf(name);
  if (extension === 'xls') return 'OLD_EXCEL';
  return TYPES[extension] ?? 'UNKNOWN_TYPE';
}

/**
 * A name no file of the notebook holds: the file's own, or with ` (2)`, ` (3)`
 * before its extension, compared as the notebook compares names.
 */
export function freeName(name: string, taken: readonly string[]): string {
  const held = new Set(taken.map((each) => each.normalize('NFC').trim().toLowerCase()));
  const free = (candidate: string) => !held.has(candidate.normalize('NFC').toLowerCase());
  if (free(name)) return name;
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const extension = dot > 0 ? name.slice(dot) : '';
  for (let index = 2; ; index++) {
    const candidate = `${stem} (${index})${extension}`;
    if (free(candidate)) return candidate;
  }
}

export interface ImportPorts {
  readonly attach: AttachPorts;
  /** The names of the files the notebook keeps. */
  fileNames(): Promise<string[]>;
  importRows(body: {
    file: string;
    table: string;
    mode: 'insert' | 'upsert';
    dryRun: boolean;
  }): Promise<TableImportDto>;
}

/** Keeps the file in the notebook under a name of its own, and answers that name. */
export async function keepForImport(
  ports: ImportPorts,
  input: { notebookId: string; file: File; purpose: string },
  phase: (now: AttachPhase) => void = () => undefined,
): Promise<FinishedUploadDto> {
  const type = importTypeOf(input.file.name);
  if (type === 'OLD_EXCEL' || type === 'UNKNOWN_TYPE') throw new ImportFileRefusal(type);
  if (input.file.size === 0) throw new ImportFileRefusal('EMPTY');
  const name = freeName(input.file.name, await ports.fileNames());
  const typed = new File([input.file], input.file.name, { type });
  return attachFile(
    ports.attach,
    { notebookId: input.notebookId, file: typed, name, purpose: input.purpose },
    undefined,
    phase,
  );
}

/** What an import would do, said by the server before it writes. */
export interface ImportCheck {
  readonly sheet: string;
  readonly rows: number;
  readonly inserting: number;
  readonly updating: number;
}

export async function checkImport(
  ports: ImportPorts,
  input: { file: string; table: string; mode: 'insert' | 'upsert' },
): Promise<ImportCheck> {
  const answer = await ports.importRows({ ...input, dryRun: true });
  if (!('checked' in answer)) throw new Error('The server did not check the import');
  return answer.checked;
}

export async function runImport(
  ports: ImportPorts,
  input: { file: string; table: string; mode: 'insert' | 'upsert' },
): Promise<{ inserted: number; updated: number }> {
  const answer = await ports.importRows({ ...input, dryRun: false });
  if (!('imported' in answer)) throw new Error('The server did not import the rows');
  return { inserted: answer.imported.inserted, updated: answer.imported.updated };
}
