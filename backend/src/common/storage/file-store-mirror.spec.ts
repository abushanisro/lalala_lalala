import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { mirrorStore, restoreMirror } from './file-store-mirror';

import type { ObjectStore } from './object-store';
import type { StoredObject } from './s3-object-store';

/** A store in memory that lists everything it holds, tags each file by its content, and counts what is read and written. */
function memoryStore(initial: Record<string, string> = {}, options: { failGet?: string; emptyTag?: boolean } = {}) {
  const data = new Map<string, Buffer>(Object.entries(initial).map(([k, v]) => [k, Buffer.from(v)] as [string, Buffer]));
  const gets: string[] = [];
  const puts: string[] = [];
  const store = {
    get: (bucket: string, key: string) => {
      gets.push(`${bucket}/${key}`);
      return `${bucket}/${key}` === options.failGet ? Promise.reject(new Error('the store is down')) : Promise.resolve(data.get(`${bucket}/${key}`) ?? null);
    },
    put: (bucket: string, key: string, body: Buffer) => {
      puts.push(`${bucket}/${key}`);
      data.set(`${bucket}/${key}`, body);
      return Promise.resolve();
    },
    async *listEverything(): AsyncGenerator<StoredObject> {
      for (const [id, body] of [...data.entries()].sort(([a], [b]) => a.localeCompare(b))) {
        await Promise.resolve();
        const slash = id.indexOf('/');
        yield { bucket: id.slice(0, slash), key: id.slice(slash + 1), size: body.length, etag: options.emptyTag ? '' : `"${body.toString()}"` };
      }
    },
  };
  return { store: store as unknown as ObjectStore & typeof store, data, gets, puts };
}

describe('a mirror of the file store', () => {
  let folder: string;
  beforeEach(async () => {
    folder = await mkdtemp(path.join(os.tmpdir(), 'mirror-'));
  });
  afterEach(() => rm(folder, { recursive: true, force: true }));
  const packed = (file: string) => readFile(path.join(folder, 'files', ...file.split('/')), 'utf8');
  const STORE = { 'bom-files/o/p/3d/part.step': 'solid', 'bom-files/o/p/2d/part.pdf': 'drawing', 'avatars/u/avatar.png': 'face' };

  it('the first run copies every file of the store', async () => {
    const source = memoryStore(STORE);
    expect(await mirrorStore({ source: source.store, folder })).toEqual({ listed: 3, copied: 3, unchanged: 0, removed: 0, failed: [] });
    expect(await packed('bom-files/o/p/3d/part.step')).toBe('solid');
    expect(await packed('avatars/u/avatar.png')).toBe('face');
    expect(source.puts).toEqual([]);
  });

  it('the next run reads only what is new or changed', async () => {
    await mirrorStore({ source: memoryStore(STORE).store, folder });
    const later = memoryStore({ ...STORE, 'bom-files/o/p/2d/part.pdf': 'drawing, revised', 'bom-files/o/q/3d/new.step': 'new' });
    expect(await mirrorStore({ source: later.store, folder })).toEqual({ listed: 4, copied: 2, unchanged: 2, removed: 0, failed: [] });
    expect(later.gets.sort()).toEqual(['bom-files/o/p/2d/part.pdf', 'bom-files/o/q/3d/new.step']);
    expect(await packed('bom-files/o/p/2d/part.pdf')).toBe('drawing, revised');
  });

  it('a file that left the folder is copied again, whatever the record says', async () => {
    await mirrorStore({ source: memoryStore(STORE).store, folder });
    await rm(path.join(folder, 'files', 'avatars', 'u', 'avatar.png'));
    expect(await mirrorStore({ source: memoryStore(STORE).store, folder })).toMatchObject({ copied: 1, unchanged: 2 });
    expect(await packed('avatars/u/avatar.png')).toBe('face');
  });

  it('a store that gives no tag is copied whole every time: unchanged cannot be told', async () => {
    await mirrorStore({ source: memoryStore(STORE, { emptyTag: true }).store, folder });
    expect(await mirrorStore({ source: memoryStore(STORE, { emptyTag: true }).store, folder })).toMatchObject({ copied: 3, unchanged: 0 });
  });

  it('a file deleted in the store leaves the mirror', async () => {
    await mirrorStore({ source: memoryStore(STORE).store, folder });
    const { 'avatars/u/avatar.png': _gone, ...rest } = STORE;
    expect(await mirrorStore({ source: memoryStore(rest).store, folder })).toEqual({ listed: 2, copied: 0, unchanged: 2, removed: 1, failed: [] });
    await expect(packed('avatars/u/avatar.png')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('a store that answers "nothing" never empties the mirror', async () => {
    await mirrorStore({ source: memoryStore(STORE).store, folder });
    expect(await mirrorStore({ source: memoryStore({}).store, folder })).toEqual({ listed: 0, copied: 0, unchanged: 0, removed: 0, failed: [] });
    expect(await packed('bom-files/o/p/3d/part.step')).toBe('solid');
    // and the record still knows them, so the night after copies nothing again
    expect(await mirrorStore({ source: memoryStore(STORE).store, folder })).toMatchObject({ copied: 0, unchanged: 3 });
  });

  it('a file the store fails on is a failure with its reason; the copy of the night before stays', async () => {
    await mirrorStore({ source: memoryStore(STORE).store, folder });
    const changed = { ...STORE, 'bom-files/o/p/3d/part.step': 'solid, revised' };
    const summary = await mirrorStore({ source: memoryStore(changed, { failGet: 'bom-files/o/p/3d/part.step' }).store, folder });
    expect(summary).toMatchObject({ listed: 3, copied: 0, unchanged: 2, removed: 0, failed: [{ bucket: 'bom-files', key: 'o/p/3d/part.step', reason: 'the store is down' }] });
    expect(await packed('bom-files/o/p/3d/part.step')).toBe('solid');
    // the night after, it is copied
    expect(await mirrorStore({ source: memoryStore(changed).store, folder })).toMatchObject({ copied: 1, unchanged: 2, failed: [] });
  });

  it('a key the folder cannot hold safely is a failure, not a file written somewhere else', async () => {
    const summary = await mirrorStore({ source: memoryStore({ 'bom-files/../../escape.txt': 'x', 'bom-files/ok.txt': 'fine' }).store, folder });
    expect(summary).toMatchObject({ listed: 2, copied: 1, failed: [{ bucket: 'bom-files', key: '../../escape.txt', reason: 'invalid storage key' }] });
    expect((await readdir(path.dirname(folder))).filter((entry) => entry === 'escape.txt')).toEqual([]);
  });

  it('a file listed a moment ago and deleted before it is read is not a failure', async () => {
    const source = memoryStore(STORE);
    const list = source.store.listEverything.bind(source.store);
    source.store.listEverything = async function* () {
      for await (const object of list()) {
        if (object.key === 'u/avatar.png') source.data.delete('avatars/u/avatar.png');
        yield object;
      }
    };
    expect(await mirrorStore({ source: source.store, folder })).toEqual({ listed: 3, copied: 2, unchanged: 0, removed: 0, failed: [] });
  });

  it('restore sends every file of the folder to a store, and a second run sends nothing', async () => {
    await mirrorStore({ source: memoryStore(STORE).store, folder });
    const target = memoryStore();
    expect(await restoreMirror({ folder, destination: target.store, apply: false })).toEqual({ found: 3, copied: 3, skipped: 0, failed: [] });
    expect(target.puts).toEqual([]);
    expect(await restoreMirror({ folder, destination: target.store, apply: true })).toEqual({ found: 3, copied: 3, skipped: 0, failed: [] });
    expect(Object.fromEntries([...target.data.entries()].map(([k, v]) => [k, v.toString()]))).toEqual(STORE);
    expect(await restoreMirror({ folder, destination: target.store, apply: true })).toEqual({ found: 3, copied: 0, skipped: 3, failed: [] });
    expect(target.puts).toHaveLength(3);
  });

  it('restore keeps a file the store already holds under another key, and sends nothing but files of the folder', async () => {
    await mirrorStore({ source: memoryStore(STORE).store, folder });
    await writeFile(path.join(folder, 'stray-beside-the-files.txt'), 'not a stored file');
    const target = memoryStore({ 'bom-files/made/since.step': 'newer work' });
    await restoreMirror({ folder, destination: target.store, apply: true });
    expect(target.data.get('bom-files/made/since.step')?.toString()).toBe('newer work');
    expect([...target.data.keys()].sort()).toEqual(['avatars/u/avatar.png', 'bom-files/made/since.step', 'bom-files/o/p/2d/part.pdf', 'bom-files/o/p/3d/part.step']);
  });
});
