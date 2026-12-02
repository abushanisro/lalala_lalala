import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { ObjectExistsError, type ObjectStore } from './object-store';

const absent = (error: unknown): boolean => ['ENOENT', 'ENOTDIR', 'EISDIR'].includes((error as { code?: string }).code ?? '');

/**
 * A folder as an ObjectStore: `<root>/<bucket>/<key>`. It carries files between two stores that cannot reach each other
 * (file-pack.ts copies store to folder on one side and folder to store on the other). It serves nothing: it signs no URLs.
 */
export class FolderObjectStore implements ObjectStore {
  private readonly root: string;

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  /** The S3 store's rule, and stricter: every part of the key is a real name, so no key can leave the root or meet another key. */
  private file(bucket: string, key: string): string {
    return this.inside(bucket, key.split('/'));
  }

  private inside(bucket: string, parts: string[]): string {
    const unsafe = (name: string) => name === '' || name === '.' || name === '..' || name.includes('\0') || name.includes('\\');
    if (unsafe(bucket) || bucket.includes('/') || parts.some(unsafe)) throw new Error('invalid storage key');
    const full = path.join(this.root, bucket, ...parts);
    if (!full.startsWith(this.root + path.sep)) throw new Error('invalid storage key');
    return full;
  }

  async put(bucket: string, key: string, body: Buffer, options: { contentType?: string; upsert?: boolean } = {}): Promise<void> {
    const file = this.file(bucket, key);
    await mkdir(path.dirname(file), { recursive: true });
    try {
      // 'wx' refuses a file that is already there, in one step
      await writeFile(file, body, { flag: options.upsert ? 'w' : 'wx' });
    } catch (error) {
      if ((error as { code?: string }).code === 'EEXIST') throw new ObjectExistsError(bucket, key);
      throw error;
    }
  }

  async get(bucket: string, key: string): Promise<Buffer | null> {
    try {
      return await readFile(this.file(bucket, key));
    } catch (error) {
      if (absent(error)) return null;
      throw error;
    }
  }

  async remove(bucket: string, keys: string[]): Promise<void> {
    for (const key of keys) await rm(this.file(bucket, key), { force: true });
  }

  async list(bucket: string, prefix: string): Promise<string[]> {
    const folder = prefix.replace(/\/+$/, '');
    try {
      return (await readdir(this.inside(bucket, folder === '' ? [] : folder.split('/')))).sort();
    } catch (error) {
      if (absent(error)) return [];
      throw error;
    }
  }

  async exists(bucket: string, key: string): Promise<boolean> {
    try {
      return (await stat(this.file(bucket, key))).isFile();
    } catch (error) {
      if (absent(error)) return false;
      throw error;
    }
  }

  signedGetUrl(): Promise<string> {
    return Promise.reject(new Error('a folder serves no downloads'));
  }

  async ping(): Promise<void> {
    if (!(await stat(this.root)).isDirectory()) throw new Error(`${this.root} is not a folder`);
  }
}
