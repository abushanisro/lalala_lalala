import { CreateBucketCommand, S3Client } from '@aws-sdk/client-s3';

import type { S3ObjectStore, S3Settings } from '../common/storage/s3-object-store';

/** The file store a command works on: the S3_* settings the backend itself reads, so a command sees the store the backend sees. */
export function s3SettingsFromEnv(env: NodeJS.ProcessEnv): S3Settings {
  const need = (name: string): string => {
    const value = env[name];
    if (!value) throw new Error(`${name} is not set`);
    return value;
  };
  // an empty S3_ENDPOINT means AWS itself, as for the backend
  const endpoint = env.S3_ENDPOINT;
  return {
    bucket: need('S3_BUCKET'),
    region: need('S3_REGION'),
    ...(endpoint ? { endpoint } : {}),
    accessKeyId: need('S3_ACCESS_KEY_ID'),
    secretAccessKey: need('S3_SECRET_ACCESS_KEY'),
    forcePathStyle: env.S3_FORCE_PATH_STYLE === 'true',
  };
}

/** Whether the store has its bucket. A new server's store has none yet: `create` makes it (only a command that writes asks for that). */
export async function bucketIsThere(store: S3ObjectStore, s3: S3Settings, create: boolean): Promise<'there' | 'created' | 'missing'> {
  try {
    await store.ping();
    return 'there';
  } catch (error) {
    const missing = (error as { name?: string }).name === 'NoSuchBucket' || (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404;
    if (!missing) throw error;
    if (!create) return 'missing';
    const client = new S3Client({
      region: s3.region,
      credentials: { accessKeyId: s3.accessKeyId, secretAccessKey: s3.secretAccessKey },
      forcePathStyle: s3.forcePathStyle ?? false,
      ...(s3.endpoint && { endpoint: s3.endpoint }),
    });
    await client.send(new CreateBucketCommand({ Bucket: s3.bucket }));
    return 'created';
  }
}
