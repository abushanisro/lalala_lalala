import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { FolderObjectStore } from './folder-object-store';
import { ObjectExistsError } from './object-store';

describe('FolderObjectStore', () => {
  let root: string;
  let store: FolderObjectStore;
  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'folder-store-'));
    store = new FolderObjectStore(root);
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  it('keeps an object as <root>/<bucket>/<key> and gives the same bytes back', async () => {
    await store.put('bom-files', 'a/b/part.step', Buffer.from('solid'));
    expect((await readFile(path.join(root, 'bom-files', 'a', 'b', 'part.step'))).toString()).toBe('solid');
    expect((await store.get('bom-files', 'a/b/part.step'))?.toString()).toBe('solid');
    expect(await store.exists('bom-files', 'a/b/part.step')).toBe(true);
  });

  it('answers null and false for what is not there, and for a folder standing where a file is asked for', async () => {
    await store.put('bom-files', 'a/b/part.step', Buffer.from('solid'));
    expect(await store.get('bom-files', 'a/none.step')).toBeNull();
    expect(await store.exists('bom-files', 'a/none.step')).toBe(false);
    expect(await store.get('bom-files', 'a/b')).toBeNull();
    expect(await store.exists('bom-files', 'a/b')).toBe(false);
    expect(await store.get('no-such-bucket', 'x')).toBeNull();
  });

  it('never replaces a file silently: without upsert a taken key is refused and the first bytes stay', async () => {
    await store.put('bom-files', 'k', Buffer.from('first'));
    await expect(store.put('bom-files', 'k', Buffer.from('second'))).rejects.toBeInstanceOf(ObjectExistsError);
    expect((await store.get('bom-files', 'k'))?.toString()).toBe('first');
    await store.put('bom-files', 'k', Buffer.from('second'), { upsert: true });
    expect((await store.get('bom-files', 'k'))?.toString()).toBe('second');
  });

  it.each([
    ['bom-files', '../outside'],
    ['bom-files', 'a/../../outside'],
    ['bom-files', '/etc/passwd'],
    ['bom-files', 'a//b'],
    ['bom-files', 'a/./b'],
    ['bom-files', 'a\\..\\b'],
    ['bom-files', ''],
    ['..', 'x'],
    ['a/b', 'x'],
    ['', 'x'],
  ])('refuses a key that could leave the folder or meet another key: %s / %s', async (bucket, key) => {
    await expect(store.put(bucket, key, Buffer.from('x'))).rejects.toThrow('invalid storage key');
    await expect(store.get(bucket, key)).rejects.toThrow('invalid storage key');
    await expect(store.exists(bucket, key)).rejects.toThrow('invalid storage key');
  });

  it('writes nothing outside its root when a key is refused', async () => {
    const outside = path.join(path.dirname(root), `outside-${path.basename(root)}`);
    await expect(store.put('bom-files', `../../${path.basename(outside)}`, Buffer.from('x'))).rejects.toThrow('invalid storage key');
    await expect(readFile(outside)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('lists the names directly under a prefix, removes without complaint what is already gone, and signs nothing', async () => {
    await store.put('bom-files', 'p/one.stl', Buffer.from('1'));
    await store.put('bom-files', 'p/deep/two.stl', Buffer.from('2'));
    expect(await store.list('bom-files', 'p/')).toEqual(['deep', 'one.stl']);
    expect(await store.list('bom-files', '')).toEqual(['p']);
    expect(await store.list('bom-files', 'none')).toEqual([]);
    await store.remove('bom-files', ['p/one.stl', 'p/never-there.stl']);
    expect(await store.exists('bom-files', 'p/one.stl')).toBe(false);
    await expect(store.signedGetUrl()).rejects.toThrow('serves no downloads');
  });

  it('is ready only when its root is a folder', async () => {
    await expect(store.ping()).resolves.toBeUndefined();
    const file = path.join(root, 'a-file');
    await writeFile(file, 'x');
    await expect(new FolderObjectStore(file).ping()).rejects.toThrow('is not a folder');
    await expect(new FolderObjectStore(path.join(root, 'absent')).ping()).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
