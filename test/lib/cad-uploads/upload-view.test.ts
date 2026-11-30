import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { AssemblyNode, CadUpload } from '@/lib/api/cad-uploads';
import { NATIVE_CAD_FORMATS, PACKED_ARCHIVES, UPLOAD_CARD_ACCEPT, describeFailure, extensionOf, isInFlight, isPackedArchive, isReadUpload, nativeCadFormat, rejectedFileMessage, summarize, visibleRows } from '@/lib/cad-uploads/upload-view';

const node = (name: string, kind: AssemblyNode['kind'], quantity = 1, children: AssemblyNode[] = []): AssemblyNode => ({
  definition: name, name, kind, quantity, file: 'a.step', children,
});

function withResult(u: CadUpload): NonNullable<CadUpload['result']> {
  if (!u.result) throw new Error('fixture has a result');
  return u.result;
}

const upload = (over: Partial<CadUpload> = {}): CadUpload => ({
  id: 'u1', bomId: 'b1', fileName: 'pack.zip', status: 'done', attempts: 1, errorCode: null, errorDetail: null, createdItemIds: ['i1', 'i2'],
  result: { skipped: [], report: { status: 'complete', inputs: [{ file: 'a.step', status: 'ok', inside: null }], assembly: [], parts: [{ id: 'p', name: 'P', quantityTotal: 2 }], problems: [] } },
  ...over,
});

describe('isInFlight', () => {
  it('is true only while the job can still change', () => {
    expect([isInFlight('queued'), isInFlight('running'), isInFlight('done'), isInFlight('failed'), isInFlight(undefined)]).toEqual([true, true, false, false, false]);
  });
});

describe('describeFailure', () => {
  it('gives a plain sentence per code and appends the recorded detail', () => {
    expect(describeFailure({ errorCode: 'no_step_files', errorDetail: null })).toContain('Export your parts as STEP');
    expect(describeFailure({ errorCode: 'engine_rejected', errorDetail: 'x.step: only STEP files are supported' })).toBe('The CAD engine refused these files. x.step: only STEP files are supported');
  });
  it('shows what the zip held as the server recorded it, without repeating itself', () => {
    const detail = 'The archive holds no STEP files. It holds 9 .pdf. Export your parts as STEP (AP242) and zip those.';
    expect(describeFailure({ errorCode: 'no_step_files', errorDetail: detail })).toBe(detail);
  });
  it('shows an archive of archives as the server named it, not as "holds no files"', () => {
    const detail = 'The archive holds only Pack.rar, and an archive inside an archive is not unpacked. Unpack it and zip the files it holds.';
    expect(describeFailure({ errorCode: 'archive_empty', errorDetail: detail })).toBe(detail);
  });
  it('never shows an empty message for an unknown code', () => {
    expect(describeFailure({ errorCode: 'something_new', errorDetail: null })).toBe('Processing failed.');
  });
});

describe('the files that are not read', () => {
  /** The extensions a pattern of the server lists, as its own source writes it: `const NAME = /\\.(a|b|c)$/i;`. */
  const listed = (file: string, name: string): string[] => {
    const source = readFileSync(resolve(__dirname, '../../../backend/src', file), 'utf8');
    const at = source.indexOf(`const ${name} = /\\.(`);
    if (at < 0) throw new Error(`${name} is not in ${file} as a list of extensions`);
    const from = source.indexOf('(', at) + 1;
    return source.slice(from, source.indexOf(')', from)).split('|').sort();
  };

  it('are the server\'s own lists: a format the server leaves out is one the page says so of, and no other', () => {
    expect(Object.keys(NATIVE_CAD_FORMATS).sort()).toEqual(listed('modules/cad-uploads/check-upload.ts', 'NATIVE_CAD'));
    // the server's list of archives has the zip in it, the one archive that is read
    expect([...PACKED_ARCHIVES, 'zip'].sort()).toEqual(listed('common/archive/expand-archive.ts', 'PACKED_ARCHIVE'));
  });

  it('names the system a native CAD file is from, whatever the case of its name', () => {
    expect(nativeCadFormat('Front Top Cover.x_t')).toBe('Parasolid');
    expect(nativeCadFormat('Pack/Housing.SLDPRT')).toBe('SolidWorks');
    expect(nativeCadFormat('door.CATPart')).toBe('CATIA');
    expect(nativeCadFormat('Back cover.STEP')).toBeNull();
    expect(nativeCadFormat('noextension')).toBeNull();
    expect(extensionOf('parts.tar.GZ')).toBe('gz');
    expect(extensionOf('noextension')).toBe('');
    expect(isPackedArchive('parts.7z')).toBe(true);
    expect(isPackedArchive('parts.zip')).toBe(false);
  });
});

describe('rejectedFileMessage', () => {
  it('names an archive it cannot read and says what to upload instead', () => {
    expect(rejectedFileMessage({ name: 'EMUSKI_sheet metal.rar', size: 10 }, 50)).toBe(
      'EMUSKI_sheet metal.rar is a .rar archive, which is not read. Unpack it and upload a .zip of the STEP files.',
    );
    expect(rejectedFileMessage({ name: 'parts.tar.gz', size: 10 }, 50)).toContain('a .gz archive');
  });
  it('sends native CAD to a STEP export, and names the size limit for a file over it', () => {
    expect(rejectedFileMessage({ name: 'Top.SLDASM', size: 10 }, 50)).toBe('Top.SLDASM is a native CAD file. Export it as STEP (AP242) and upload that.');
    expect(rejectedFileMessage({ name: 'big.zip', size: 51 * 1024 * 1024 }, 50)).toBe('big.zip is larger than 50 MB.');
  });
  it('says what it accepts for anything else', () => {
    expect(rejectedFileMessage({ name: 'notes.txt', size: 10 }, 50)).toBe('notes.txt: upload a .zip of STEP files, or a .step / .stp file.');
  });
});

describe('summarize', () => {
  it('counts items and distinct parts', () => {
    expect(summarize(upload())).toEqual({ items: 2, distinctParts: 1, warnings: [] });
  });
  it('warns about unreadable files, files already inside an assembly, skipped files and invalid geometry', () => {
    const u = upload();
    const result = withResult(u);
    result.report.inputs = [
      { file: 'bad.step', status: 'unreadable', inside: null },
      { file: 'box.step', status: 'ok', inside: 'asm.step' },
    ];
    result.skipped = [{ path: 'notes.txt', reason: 'not a STEP file' }];
    result.report.problems = [{ part: 'p', code: 'invalid_geometry' }, { part: 'q', code: 'invalid_geometry' }];
    expect(summarize(u).warnings).toEqual([
      'bad.step could not be read and was left out.',
      'box.step is already part of asm.step, so it was not added twice.',
      'notes.txt was skipped (not a STEP file).',
      '2 parts have geometry the CAD engine flags as invalid.',
    ]);
  });
  it('is empty for an upload with no result yet', () => {
    expect(summarize(upload({ status: 'queued', result: null, createdItemIds: [] }))).toEqual({ items: 0, distinctParts: 0, warnings: [] });
  });
});

describe('visibleRows', () => {
  const tree = [node('Top', 'assembly', 1, [node('Sub', 'assembly', 2, [node('Box', 'part', 2)]), node('Cyl', 'part')])];
  it('lists the whole tree with depth and quantity', () => {
    expect(visibleRows(tree, new Set()).map((r) => [r.key, r.depth, r.name, r.quantity])).toEqual([
      ['0', 0, 'Top', 1], ['0.0', 1, 'Sub', 2], ['0.0.0', 2, 'Box', 2], ['0.1', 1, 'Cyl', 1],
    ]);
  });
  it('hides the children of a collapsed node but keeps the node', () => {
    expect(visibleRows(tree, new Set(['0.0'])).map((r) => r.name)).toEqual(['Top', 'Sub', 'Cyl']);
    expect(visibleRows(tree, new Set(['0'])).map((r) => r.name)).toEqual(['Top']);
  });
});

describe('the upload card\'s file chooser', () => {
  it('offers native CAD files and other archives so they are not greyed out, and sends only what the import reads', () => {
    const offered = Object.values(UPLOAD_CARD_ACCEPT).flat();
    for (const extension of ['.zip', '.step', '.stp', '.x_t', '.x_b', '.sldprt', '.catpart', '.rar', '.7z']) expect(offered).toContain(extension);
    expect(['a.zip', 'B.STEP', 'c.stp'].map(isReadUpload)).toEqual([true, true, true]);
    expect(['Back cover.x_t', 'pack.rar', 'notes.pdf'].map(isReadUpload)).toEqual([false, false, false]);
    expect(rejectedFileMessage({ name: 'Back cover.x_t', size: 10 }, 100)).toBe('Back cover.x_t is a native CAD file. Export it as STEP (AP242) and upload that.');
  });
});

describe('a done upload with a part created without its model', () => {
  it('names the part and why among the warnings', () => {
    const upload = { status: 'done', createdItemIds: ['a', 'b'], result: { report: { parts: [], inputs: [], problems: [] }, skipped: [],
      withoutModel: [{ definition: '0:2', name: 'Front cover', reason: 'Its own 3D model is too large to keep (over 50 MB), so Front cover was created without one.' }] } };
    expect(summarize(upload as never).warnings).toEqual(['Its own 3D model is too large to keep (over 50 MB), so Front cover was created without one.']);
  });
});
