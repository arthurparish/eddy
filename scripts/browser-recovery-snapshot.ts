import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createProjectSnapshot, isCompositionDocument } from '../src/editor/projectStorage';
import { assertPortableSize } from '../src/editor/portableAssets';

// Offline conversion only. Import still requires the existing project's owner/revision checks.
export function recoverBrowserDraft(value: unknown, projectId: string) {
  const document = (value as { unsentDocument?: unknown } | null)?.unsentDocument;
  if (!isCompositionDocument(document)) throw new Error('Choose an exported browser recovery value containing a valid unsentDocument.');
  if (document.id !== projectId) throw new Error('The recovery copy belongs to a different project.');
  return createProjectSnapshot({ projectId, projectTitle: document.name, baseSourceRevision: document.sourceRevision ?? null, document });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { input: { type: 'string' }, 'project-id': { type: 'string' }, output: { type: 'string' } } });
  if (!values.input || !values['project-id'] || !values.output) throw new Error('Use --input=<recovery.json> --project-id=<existing-id> --output=<new.eddy.json>.');
  assertPortableSize(statSync(values.input).size);
  const snapshot = recoverBrowserDraft(JSON.parse(readFileSync(values.input, 'utf8')), values['project-id']);
  const raw = JSON.stringify(snapshot, null, 2) + '\n';
  assertPortableSize(Buffer.byteLength(raw));
  writeFileSync(values.output, raw, { flag: 'wx' });
  console.log('Eddy recovery snapshot written: ' + resolve(values.output));
}
