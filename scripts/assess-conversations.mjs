// Offline only. The operator supplies a trusted profile as the sole argument.
// Read {reviewers,rows,annotations?} from stdin and return diagnostic evidence.
import { readFileSync } from 'node:fs';
import { createConversationEvaluator } from '../app/eval/conversations/batch.mjs';

try {
  if (process.argv.length !== 3) throw Error('PROFILE_REQUIRED');
  const profile = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  const evaluator = createConversationEvaluator(profile);
  const batch = JSON.parse(readFileSync(0, 'utf8'));
  process.stdout.write(JSON.stringify(evaluator.audit(batch)) + '\n');
} catch {
  process.stderr.write('INVALID_CONVERSATION_PROFILE_OR_BATCH\n');
  process.exitCode = 1;
}
