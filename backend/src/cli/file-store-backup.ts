/**
 * The file store's side of a backup (infra/onprem/backup.sh) and of a restore, run in the backend container so it sees the store
 * the backend sees:
 *
 *   node dist/cli/file-store-backup.js mirror <folder>             brings <folder> to the store's present state (reads the store)
 *   node dist/cli/file-store-backup.js restore <folder> [--apply]  sends every file of <folder> back to a store (never deletes)
 *   node dist/cli/file-store-backup.js bucket                      makes the store's bucket if it has none (a new server's has none,
 *                                                                  and the app is not ready without one); does nothing otherwise
 *
 * It prints counts and the reasons of failures, never a key: a key carries ids and file names. A failure ends with exit code 1, so
 * the backup that called it is not reported as done.
 */
import 'dotenv/config';

import { bucketIsThere, s3SettingsFromEnv } from './s3-from-env';
import { mirrorStore, restoreMirror } from '../common/storage/file-store-mirror';
import { S3ObjectStore } from '../common/storage/s3-object-store';

const say = (line: string): void => void process.stdout.write(`${line}\n`);
const reasons = (failed: { reason: string }[]): void => {
  for (const reason of new Set(failed.map((failure) => failure.reason))) say(`  ${reason}`);
};

async function main(argv: string[]): Promise<number> {
  const [action, folder] = argv.filter((arg) => !arg.startsWith('--'));
  const apply = argv.includes('--apply');
  if (action !== 'bucket' && ((action !== 'mirror' && action !== 'restore') || !folder)) {
    say('usage: file-store-backup <mirror <folder> | restore <folder> [--apply] | bucket>');
    return 2;
  }
  const s3 = s3SettingsFromEnv(process.env);
  const store = new S3ObjectStore(s3);
  const bucket = await bucketIsThere(store, s3, action === 'bucket' || (action === 'restore' && apply));
  if (action === 'bucket') {
    say(bucket === 'created' ? 'the file store had no bucket yet: created' : 'the file store has its bucket');
    return 0;
  }
  if (!folder) return 2;

  if (action === 'mirror') {
    // a store with no bucket is not an empty store: nothing can be said about its files
    if (bucket === 'missing') throw new Error('the store has no bucket: nothing was mirrored');
    const summary = await mirrorStore({ source: store, folder });
    say(`files in the store: ${summary.listed}`);
    say(`copied (new or changed): ${summary.copied}`);
    say(`unchanged: ${summary.unchanged}`);
    say(`removed from the mirror (no longer in the store): ${summary.removed}`);
    say(`failed: ${summary.failed.length}`);
    reasons(summary.failed);
    return summary.failed.length > 0 ? 1 : 0;
  }

  if (bucket === 'created') say('the store had no bucket yet: created');
  if (bucket === 'missing') say('the store has no bucket yet: --apply creates it');
  const summary = await restoreMirror({ folder, destination: store, apply });
  say(`files in the folder: ${summary.found}`);
  say(`${apply ? 'sent to the store' : 'would be sent to the store'}: ${summary.copied}`);
  say(`already there, identical: ${summary.skipped}`);
  say(`failed: ${summary.failed.length}`);
  reasons(summary.failed);
  if (!apply) say('Dry run: nothing was written. Run again with --apply.');
  return summary.failed.length > 0 ? 1 : 0;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(`file-store-backup failed: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  },
);
