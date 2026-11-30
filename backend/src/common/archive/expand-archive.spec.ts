import { archiveRootName, emptyArchiveMessage, expandArchive as expand, isPackedArchiveName, isZipName, NESTED_ARCHIVE_REASON, type ArchiveLimits } from './expand-archive';
import { zip } from './test-zip';

const LIMITS: ArchiveLimits = { maxEntries: 5000, maxEntryBytes: 25 * 1024 * 1024, maxTotalBytes: 1024 * 1024 * 1024 };
const expandArchive = (name: string, bytes: Buffer, limits: ArchiveLimits = LIMITS) => expand(name, bytes, limits);

const GERBER = '%FSLAX25Y25*%\n%MOIN*%\nM02*\n';

describe('expandArchive', () => {
  it('unpacks stored and deflated entries under a folder named after the archive', () => {
    const bytes = zip([
      { name: 'Board A/', data: '' },
      { name: 'Board A/layer.GTL', data: GERBER, deflate: true },
      { name: 'Board A/notes.txt', data: 'hello' },
      { name: 'BOM.csv', data: 'Designator,Comment\n', deflate: true },
    ]);
    const result = expandArchive('Customer pack (1).zip', bytes);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.root).toBe('Customer pack (1)');
    expect(result.entries.map((e) => [e.path, e.name, e.bytes.toString('utf8')])).toEqual([
      ['Customer pack (1)/Board A/layer.GTL', 'layer.GTL', GERBER],
      ['Customer pack (1)/Board A/notes.txt', 'notes.txt', 'hello'],
      ['Customer pack (1)/BOM.csv', 'BOM.csv', 'Designator,Comment\n'],
    ]);
    expect(result.skipped).toEqual([]);
  });

  it('lists macOS metadata and nested archives as skipped instead of dropping them silently', () => {
    const result = expandArchive('p.zip', zip([
      { name: 'b/layer.gtl', data: GERBER },
      { name: '__MACOSX/b/._layer.gtl', data: 'x' },
      { name: 'b/.DS_Store', data: 'x' },
      { name: 'b/older.zip', data: 'PK' },
    ]));
    expect(result.ok && result.entries.map((e) => e.path)).toEqual(['p/b/layer.gtl']);
    expect(result.ok && result.skipped.map((s) => s.path)).toEqual(['p/__MACOSX/b/._layer.gtl', 'p/b/.DS_Store', 'p/b/older.zip']);
  });

  it('refuses an encrypted entry', () => {
    const result = expandArchive('p.zip', zip([{ name: 'secret.gtl', data: GERBER, encrypted: true }]));
    expect(result).toMatchObject({ ok: false, code: 'archive_encrypted' });
  });

  it('refuses an entry whose inflated size differs from the directory (a lying archive)', () => {
    const result = expandArchive('p.zip', zip([{ name: 'a.gtl', data: GERBER, deflate: true, statedSize: 5 }]));
    expect(result).toMatchObject({ ok: false, code: 'archive_unreadable' });
  });

  it('refuses an entry that claims to expand past the per-file limit before inflating it', () => {
    const result = expandArchive('p.zip', zip([{ name: 'a.gtl', data: GERBER, statedSize: 26 * 1024 * 1024 }]));
    expect(result).toMatchObject({ ok: false, code: 'archive_entry_too_large' });
  });

  it('refuses parent-directory segments', () => {
    const result = expandArchive('p.zip', zip([{ name: 'a/../../etc/x.gtl', data: GERBER }]));
    expect(result).toMatchObject({ ok: false, code: 'archive_unreadable' });
  });

  it('an archive of folders only is empty', () => {
    expect(expandArchive('p.zip', zip([{ name: 'a/' }]))).toEqual({ ok: false, code: 'archive_empty', message: 'The archive holds no files.' });
  });

  it('an archive of archives is not called empty: it names what to unpack', () => {
    expect(expandArchive('EMUSKI_sheet metal.rar.zip', zip([{ name: 'EMUSKI_sheet metal.rar', data: 'Rar!' }, { name: '__MACOSX/._EMUSKI_sheet metal.rar', data: 'x' }]))).toEqual({
      ok: false,
      code: 'archive_empty',
      message: 'The archive holds only EMUSKI_sheet metal.rar, and an archive inside an archive is not unpacked. Unpack it and zip the files it holds.',
    });
    expect(emptyArchiveMessage(['p/a.zip', 'p/b.7z', 'p/c.rar', 'p/d.rar'])).toBe(
      'The archive holds only a.zip, b.7z, c.rar and 1 more, and an archive inside an archive is not unpacked. Unpack them and zip the files they hold.',
    );
  });

  it('names the root after the archive file', () => {
    expect(archiveRootName('PCBA + Harness Drawing.ZIP')).toBe('PCBA + Harness Drawing');
    expect(archiveRootName('.zip')).toBe('Design pack');
    expect(isZipName('a.Zip')).toBe(true);
    expect(isZipName('a.rar')).toBe(false);
    expect(isZipName('a.xlsx')).toBe(false);
  });

  it('knows every archive format, though it unpacks only zip', () => {
    for (const name of ['a.zip', 'a.RAR', 'a.7z', 'a.tar', 'a.tar.gz', 'a.tgz', 'a.step.gz', 'a.bz2', 'a.xz', 'a.zst', 'a.cab']) expect(isPackedArchiveName(name)).toBe(true);
    for (const name of ['a.step', 'a.stp', 'a.pdf', 'a.xlsx', 'a.gtl', 'rar', 'a.rar.pdf']) expect(isPackedArchiveName(name)).toBe(false);
  });

  it('lists an archive of another format inside the zip as skipped, not as a file', () => {
    const result = expandArchive('Pack.rar.zip', zip([
      { name: 'Pack.rar', data: 'Rar!' },
      { name: '__MACOSX/._Pack.rar', data: 'x' },
      { name: 'b/layer.gtl', data: GERBER },
    ]));
    expect(result.ok && result.entries.map((e) => e.path)).toEqual(['Pack.rar/b/layer.gtl']);
    expect(result.ok && result.skipped).toEqual([
      { path: 'Pack.rar/Pack.rar', reason: NESTED_ARCHIVE_REASON },
      { path: 'Pack.rar/__MACOSX/._Pack.rar', reason: 'system metadata written by the archiving tool' },
    ]);
  });
});

describe('expandArchive for a caller that reads only some kinds of file', () => {
  const STEP_ONLY: ArchiveLimits = { ...LIMITS, readSuffixes: ['.step', '.stp'], oversized: 'leave' };

  it('unpacks the files it reads and lists the others as unread, without inflating them', () => {
    const result = expandArchive('RFQ.zip', zip([
      { name: 'Frames/back.dxf', data: 'x', statedSize: 70 * 1024 * 1024 },
      { name: 'Frames/back.stp', data: 'ISO-10303-21;', deflate: true },
      { name: 'Frames/BACK.pdf', data: 'pdf' },
      { name: 'Frames/huge.step', data: 'x', statedSize: 26 * 1024 * 1024 },
      { name: 'Frames/old.zip', data: 'PK' },
      { name: '__MACOSX/Frames/._back.stp', data: 'fork' },
    ]), STEP_ONLY);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.entries.map((e) => [e.path, e.bytes.toString('utf8')])).toEqual([['RFQ/Frames/back.stp', 'ISO-10303-21;']]);
    expect(result.unread).toEqual([
      { name: 'back.dxf', path: 'RFQ/Frames/back.dxf', why: 'kind' },
      { name: 'BACK.pdf', path: 'RFQ/Frames/BACK.pdf', why: 'kind' },
      { name: 'huge.step', path: 'RFQ/Frames/huge.step', why: 'size' },
    ]);
    // an archive inside the archive and the archiving tool's own files keep their own reasons
    expect(result.skipped).toEqual([
      { path: 'RFQ/Frames/old.zip', reason: NESTED_ARCHIVE_REASON },
      { path: 'RFQ/__MACOSX/Frames/._back.stp', reason: 'system metadata written by the archiving tool' },
    ]);
  });

  it('an archive that holds only files the caller does not read is not empty: the caller says what it holds', () => {
    const result = expandArchive('drawings.zip', zip([{ name: 'a.dxf', data: 'x' }, { name: 'b.pdf', data: 'x' }]), STEP_ONLY);
    expect(result).toMatchObject({ ok: true, entries: [], unread: [{ name: 'a.dxf', why: 'kind' }, { name: 'b.pdf', why: 'kind' }] });
    expect(expandArchive('folders.zip', zip([{ name: 'a/', data: '' }]), STEP_ONLY)).toMatchObject({ ok: false, code: 'archive_empty' });
  });

  it('a caller that reads every kind has nothing unread', () => {
    const result = expandArchive('p.zip', zip([{ name: 'a.dxf', data: 'x' }, { name: 'p.step', data: 'y' }]));
    expect(result).toMatchObject({ ok: true, unread: [] });
    if (result.ok) expect(result.entries).toHaveLength(2);
  });
});

describe('expandArchive limits are the caller\'s', () => {
  it('lets a CAD caller allow an entry that a Gerber caller would refuse', () => {
    const bytes = zip([{ name: 'big.step', data: GERBER, statedSize: 60 * 1024 * 1024 }]);
    expect(expandArchive('p.zip', bytes)).toMatchObject({ ok: false, code: 'archive_entry_too_large' });
    expect(expandArchive('p.zip', bytes, { ...LIMITS, maxEntryBytes: 100 * 1024 * 1024 })).toMatchObject({ ok: false, code: 'archive_unreadable' }); // stated size lies about the real bytes
  });

  it('refuses more entries than the caller allows', () => {
    const bytes = zip([{ name: 'a.txt', data: 'x' }, { name: 'b.txt', data: 'y' }]);
    expect(expandArchive('p.zip', bytes, { ...LIMITS, maxEntries: 1 })).toMatchObject({ ok: false, code: 'archive_unreadable' });
  });
});
