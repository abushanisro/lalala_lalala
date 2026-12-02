/**
 * Carries the files of one organization (models, drawings, previews) between two file stores that cannot reach each other, through
 * the folder that infra/onprem/customer-database.sh makes (its files.txt lists them).
 *
 *   our side:      DOTENV_CONFIG_PATH=<env file of the source> npm run organization-files -- export <folder> --apply
 *   their server:  docker compose ... run --rm --no-deps -v <folder>:/pack:ro backend node dist/cli/organization-files.js import /pack --apply
 *
 * It uses the S3_* settings the backend itself reads, so a file it imports is where the backend will look for it. Without --apply it
 * only counts. It never deletes, and repeating it copies only what is not there yet. It prints counts, never keys: a key carries ids
 * and file names.
 */
import 'dotenv/config';

import { bucketIsThere, s3SettingsFromEnv } from './s3-from-env';
import { exportFiles, importFiles, type PackSummary } from '../common/storage/file-pack';
import { S3ObjectStore } from '../common/storage/s3-object-store';

const say = (line: string): void => void process.stdout.write(`${line}\n`);

function report(action: 'export' | 'import', apply: boolean, summary: PackSummary): void {
  const done = action === 'export' ? 'packed into the folder' : 'sent to the store';
  say(`files listed: ${summary.listed}`);
  say(`${apply ? done : `would be ${done}`}: ${summary.copied}`);
  say(`already there, identical: ${summary.skipped}`);
  say(`not in the source store (nothing to carry): ${summary.missing.length}${action === 'export' && apply && summary.missing.length > 0 ? ' (listed in files-missing.txt)' : ''}`);
  say(`failed: ${summary.failed.length}`);
  // reasons only, each once: a key is never printed
  for (const reason of new Set(summary.failed.map((failure) => failure.reason))) say(`  ${reason}`);
  if (!apply) say('Dry run: nothing was written. Run again with --apply.');
}

async function main(argv: string[]): Promise<number> {
  const [action, folder] = argv.filter((arg) => !arg.startsWith('--'));
  const apply = argv.includes('--apply');
  if ((action !== 'export' && action !== 'import') || !folder) {
    say('usage: organization-files <export|import> <folder> [--apply]');
    return 2;
  }
  const s3 = s3SettingsFromEnv(process.env);
  const store = new S3ObjectStore(s3);
  // A new server's store has no bucket yet. Only an import makes it, and only with --apply.
  const bucket = await bucketIsThere(store, s3, action === 'import' && apply);
  if (bucket === 'created') say('the store had no bucket yet: created');
  if (bucket === 'missing') {
    say(action === 'import' ? 'the store has no bucket yet: --apply creates it' : 'the source store has no bucket: nothing to export');
    if (action === 'export') return 1;
  }
  const summary = action === 'export' ? await exportFiles({ store, folder, apply }) : await importFiles({ store, folder, apply });
  report(action, apply, summary);
  return summary.failed.length > 0 ? 1 : 0;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(`organization-files failed: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  },
);
