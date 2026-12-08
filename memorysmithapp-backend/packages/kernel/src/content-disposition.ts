/**
 * The Content-Disposition of a download, named after what it is in any
 * language: the plain `filename` is ASCII, what an old client reads, the name
 * without its accents and with no control character; the `filename*` of RFC
 * 6266 carries it whole, encoded, and every browser prefers it. Inline too
 * (#522): a PDF opened in a tab keeps its name when it is saved from there.
 * One function for the exports, the prints and the files of a notebook (#625).
 */
export function dispositionNamed(kind: 'inline' | 'attachment', name: string): string {
  const plain = name
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/["\\]/g, '');
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${kind}; filename="${plain}"; filename*=UTF-8''${encoded}`;
}
