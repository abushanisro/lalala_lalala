import 'dotenv/config';

import { DeleteObjectsCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';

const PREFIX = 'electronics-uploads/';

async function main(): Promise<void> {
  const need = (k: string) => {
    const v = process.env[k];
    if (!v) throw new Error(`${k} is not set`);
    return v;
  };
  const bucket = need('S3_BUCKET');
  const client = new S3Client({
    region: need('S3_REGION'),
    credentials: {
      accessKeyId: need('S3_ACCESS_KEY_ID'),
      secretAccessKey: need('S3_SECRET_ACCESS_KEY'),
    },
    forcePathStyle: process.env['S3_FORCE_PATH_STYLE'] === 'true',
    ...(process.env['S3_ENDPOINT'] ? { endpoint: process.env['S3_ENDPOINT'] } : {}),
  });
  const keys = async (): Promise<string[]> => {
    const out: string[] = [];
    let token: string | undefined;
    do {
      const page = await client.send(
        new ListObjectsV2Command({
          Bucket: bucket,
          Prefix: PREFIX,
          ContinuationToken: token,
        }),
      );
      for (const o of page.Contents ?? []) if (o.Key) out.push(o.Key);
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
    return out;
  };
  const found = await keys();
  console.log(`${PREFIX}: ${found.length} object(s)`);
  if (!process.argv.includes('--yes')) {
    console.log('Dry run: nothing removed. Run again with --yes to remove them.');
    return;
  }
  for (let i = 0; i < found.length; i += 1000) {
    const out = await client.send(
      new DeleteObjectsCommand({
        Bucket: bucket,
        Delete: {
          Objects: found.slice(i, i + 1000).map((Key) => ({ Key })),
          Quiet: true,
        },
      }),
    );
    if (out.Errors?.length)
      throw new Error(
        `remove failed for ${out.Errors.length} object(s): ${out.Errors[0]?.Code ?? 'unknown'}`,
      );
  }
  const left = await keys();
  console.log(`removed ${found.length - left.length}; ${left.length} left`);
  if (left.length) process.exitCode = 1;
}

main().catch((e: unknown) => {
  console.error('purge failed:', e instanceof Error ? e.message : String(e));
  process.exit(1);
});
