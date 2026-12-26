// Offline JSON filter: {reviewers, rows:[{sample,records}], annotations?} on stdin.
// The caller owns the recorded session. This tool cannot authenticate a provider
// or authorize a release. It verifies internal consistency before emitting evidence.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { example } from '../app/eval/consultation/example.mjs';

export const {audit}=example;

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = audit(JSON.parse(readFileSync(0,'utf8')));
    process.stdout.write(JSON.stringify(result)+'\n');
  } catch {
    // JSON parse and validation errors can contain private text.
    process.stderr.write('INVALID_CONSULTATION_BATCH\n');
    process.exitCode = 1;
  }
}
