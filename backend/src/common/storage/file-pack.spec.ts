import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { exportFiles, importFiles, parseFileList, parseManifest } from './file-pack';

import type { ObjectStore } from './object-store';

/** A store in memory, keyed `<bucket>/<key>`, that records every write. */
function memoryStore(initial: Record<string, string> = {}, options: { failGet?: string } = {}) {
  const data = new Map<string, Buffer>(Object.entries(initial).map(([k, v]) => [k, Buffer.from(v)] as [string, Buffer]));
  const puts: string[] = [];
  const store = {
    get: (bucket: string, key: string) =>
      `${bucket}/${key}` === options.failGet ? Promise.reject(new Error('the store is down')) : Promise.resolve(data.get(`${bucket}/${key}`) ?? null),
    put: (bucket: string, key: string, body: Buffer) => {
      puts.push(`${bucket}/${key}`);
      data.set(`${bucket}/${key}`, body);
      return Promise.resolve();
    },
  } as unknown as ObjectStore;
  return { store, data, puts };
}
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

describe('a file pack', () => {
  let folder: string;
  const list = (lines: string[]) => writeFile(path.join(folder, 'files.txt'), lines.map((l) => `${l}\n`).join(''));
  beforeEach(async () => {
    folder = await mkdtemp(path.join(os.tmpdir(), 'file-pack-'));
  });
  afterEach(() => rm(folder, { recursive: true, force: true }));

  const SOURCE = { 'bom-files/o/p/3d/part.step': 'solid', 'bom-files/o/p/2d/part.pdf': 'drawing', 'avatars/u/avatar.png': 'face', 'bom-files/other/secret.step': 'not listed' };
  const LISTED = ['bom-files\to/p/3d/part.step', 'bom-files\to/p/2d/part.pdf', 'avatars\tu/avatar.png'];

  it('export packs exactly the listed files, with their hashes, and nothing else of the store', async () => {
    await list(LISTED);
    const summary = await exportFiles({ store: memoryStore(SOURCE).store, folder, apply: true });
    expect(summary).toEqual({ listed: 3, copied: 3, skipped: 0, missing: [], failed: [] });
    expect((await readFile(path.join(folder, 'files', 'bom-files', 'o', 'p', '3d', 'part.step'))).toString()).toBe('solid');
    await expect(readFile(path.join(folder, 'files', 'bom-files', 'other', 'secret.step'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await readFile(path.join(folder, 'files.sha256'), 'utf8')).split('\n').filter(Boolean)).toEqual([
      `${sha('solid')}  bom-files/o/p/3d/part.step`,
      `${sha('drawing')}  bom-files/o/p/2d/part.pdf`,
      `${sha('face')}  avatars/u/avatar.png`,
    ]);
  });

  it('a dry run counts and writes nothing', async () => {
    await list(LISTED);
    const summary = await exportFiles({ store: memoryStore(SOURCE).store, folder, apply: false });
    expect(summary).toMatchObject({ listed: 3, copied: 3, skipped: 0 });
    await expect(readFile(path.join(folder, 'files.sha256'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(path.join(folder, 'files', 'bom-files', 'o', 'p', '3d', 'part.step'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('a listed file the source does not hold is named in files-missing.txt, is not in the hashes, and fails nothing', async () => {
    await list([...LISTED, 'bom-files\to/p/3d/deleted.step']);
    const summary = await exportFiles({ store: memoryStore(SOURCE).store, folder, apply: true });
    expect(summary).toMatchObject({ listed: 4, copied: 3, missing: [{ bucket: 'bom-files', key: 'o/p/3d/deleted.step' }], failed: [] });
    expect(await readFile(path.join(folder, 'files-missing.txt'), 'utf8')).toBe('bom-files\to/p/3d/deleted.step\n');
    expect(await readFile(path.join(folder, 'files.sha256'), 'utf8')).not.toContain('deleted.step');
    // found again on a later run: the note of what was missing goes
    const again = await exportFiles({ store: memoryStore({ ...SOURCE, 'bom-files/o/p/3d/deleted.step': 'back' }).store, folder, apply: true });
    expect(again).toMatchObject({ copied: 1, skipped: 3, missing: [] });
    await expect(readFile(path.join(folder, 'files-missing.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('a file the store fails on is a failure, with the reason, and is not in the hashes', async () => {
    await list(LISTED);
    const summary = await exportFiles({ store: memoryStore(SOURCE, { failGet: 'avatars/u/avatar.png' }).store, folder, apply: true });
    expect(summary.failed).toEqual([{ bucket: 'avatars', key: 'u/avatar.png', reason: 'the store is down' }]);
    expect(await readFile(path.join(folder, 'files.sha256'), 'utf8')).not.toContain('avatar.png');
  });

  it('import sends what was packed to the other store, and a second run sends nothing', async () => {
    await list([...LISTED, 'bom-files\to/p/3d/deleted.step']);
    await exportFiles({ store: memoryStore(SOURCE).store, folder, apply: true });
    const target = memoryStore();
    const dry = await importFiles({ store: target.store, folder, apply: false });
    expect(dry).toMatchObject({ listed: 4, copied: 3, skipped: 0 });
    expect(target.puts).toEqual([]);

    const summary = await importFiles({ store: target.store, folder, apply: true });
    expect(summary).toEqual({ listed: 4, copied: 3, skipped: 0, missing: [{ bucket: 'bom-files', key: 'o/p/3d/deleted.step' }], failed: [] });
    expect(target.data.get('bom-files/o/p/3d/part.step')?.toString()).toBe('solid');
    expect(target.data.get('avatars/u/avatar.png')?.toString()).toBe('face');
    expect([...target.data.keys()].sort()).toEqual(['avatars/u/avatar.png', 'bom-files/o/p/2d/part.pdf', 'bom-files/o/p/3d/part.step']);

    const again = await importFiles({ store: target.store, folder, apply: true });
    expect(again).toMatchObject({ copied: 0, skipped: 3 });
    expect(target.puts).toHaveLength(3);
  });

  it('a packed file that changed on the way is refused before anything is sent', async () => {
    await list(LISTED);
    await exportFiles({ store: memoryStore(SOURCE).store, folder, apply: true });
    await writeFile(path.join(folder, 'files', 'bom-files', 'o', 'p', '2d', 'part.pdf'), 'another drawing');
    const target = memoryStore();
    await expect(importFiles({ store: target.store, folder, apply: true })).rejects.toThrow('1 packed file(s) are absent or differ from files.sha256: refused, nothing was sent');
    expect(target.puts).toEqual([]);
  });

  it('a packed file that was removed on the way is refused the same way', async () => {
    await list(LISTED);
    await exportFiles({ store: memoryStore(SOURCE).store, folder, apply: true });
    await rm(path.join(folder, 'files', 'avatars', 'u', 'avatar.png'));
    const target = memoryStore();
    await expect(importFiles({ store: target.store, folder, apply: true })).rejects.toThrow('refused, nothing was sent');
    expect(target.puts).toEqual([]);
  });

  it('a file added to the folder and to the hashes, but not on the list, is refused: only listed files enter the store', async () => {
    await list(LISTED);
    await exportFiles({ store: memoryStore(SOURCE).store, folder, apply: true });
    await mkdir(path.join(folder, 'files', 'bom-files', 'x'), { recursive: true });
    await writeFile(path.join(folder, 'files', 'bom-files', 'x', 'planted.step'), 'planted');
    await writeFile(path.join(folder, 'files.sha256'), `${await readFile(path.join(folder, 'files.sha256'), 'utf8')}${sha('planted')}  bom-files/x/planted.step\n`);
    const target = memoryStore();
    await expect(importFiles({ store: target.store, folder, apply: true })).rejects.toThrow('files.sha256 names 1 file(s) that files.txt does not: refused');
    expect(target.puts).toEqual([]);
  });

  it('a file in the folder that neither the list nor the hashes name is never sent', async () => {
    await list(LISTED);
    await exportFiles({ store: memoryStore(SOURCE).store, folder, apply: true });
    await writeFile(path.join(folder, 'files', 'bom-files', 'stray.step'), 'stray');
    const target = memoryStore();
    await importFiles({ store: target.store, folder, apply: true });
    expect(target.data.has('bom-files/stray.step')).toBe(false);
  });

  it('an import without the hashes of an export does not start', async () => {
    await list(LISTED);
    await expect(importFiles({ store: memoryStore().store, folder, apply: true })).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe('parseFileList', () => {
  it('reads one file a line, keeps a key with spaces whole, and drops a repeated line', () => {
    expect(parseFileList('bom-files\ta/b c.step\nbom-files\ta/b c.step\r\navatars\tu/avatar.png\n\n')).toEqual([
      { bucket: 'bom-files', key: 'a/b c.step' },
      { bucket: 'avatars', key: 'u/avatar.png' },
    ]);
    expect(parseFileList('')).toEqual([]);
  });

  it.each(['no-tab-here', '\tkey-without-bucket', 'bucket-without-key\t', 'a/b\tkey', 'bucket\tkey\tmore'])('stops on a line that is not "<bucket><TAB><key>": %j', (line) => {
    expect(() => parseFileList(`bom-files\tok\n${line}\n`)).toThrow('files.txt line 2 is not "<bucket><TAB><key>"');
  });
});

describe('parseManifest', () => {
  it('reads "<sha256>  <bucket>/<key>" lines and stops on anything else', () => {
    expect(parseManifest(`${'a'.repeat(64)}  bom-files/a/b c.step\n`)).toEqual(new Map([['bom-files/a/b c.step', 'a'.repeat(64)]]));
    expect(() => parseManifest('not a hash  bom-files/a\n')).toThrow('files.sha256 line 1');
    expect(() => parseManifest(`${'a'.repeat(64)} bom-files/a\n`)).toThrow('files.sha256 line 1');
  });
});
