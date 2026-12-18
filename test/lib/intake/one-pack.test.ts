import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';

import { onePack } from '@/lib/intake/one-pack';

const zipOf = async (name: string, entries: Record<string, string>): Promise<File> => {
  const zip = new JSZip();
  for (const [path, text] of Object.entries(entries)) zip.file(path, text);
  return new File([await zip.generateAsync({ type: 'uint8array' })], name, {
    type: 'application/zip',
  });
};
const entriesOf = async (file: File): Promise<string[]> =>
  Object.values((await JSZip.loadAsync(await file.arrayBuffer())).files)
    .filter((e) => !e.dir)
    .map((e) => e.name)
    .sort();

describe('a zip of 3D models and a zip of their drawings, sent together', () => {
  it('are one pack: each zip in a folder of its own name, every file kept with its bytes', async () => {
    const models = await zipOf('PART-FAB (1).zip', {
      'PART-P01-R1.STEP': 'model 1',
      'PART-P02-R1.STEP': 'model 2',
    });
    const drawings = await zipOf('PART-FAB.zip', {
      'PART-P01-R2.pdf': 'drawing 1',
      'sub/PART-P02-R1.pdf': 'drawing 2',
    });
    const packed = await onePack([models, drawings]);
    expect(packed?.from).toEqual(['PART-FAB (1).zip', 'PART-FAB.zip']);
    expect(packed?.file.name).toBe('PART-FAB (1).zip');
    if (!packed) throw new Error('no pack');
    expect(await entriesOf(packed.file)).toEqual([
      'PART-FAB (1)/PART-P01-R1.STEP',
      'PART-FAB (1)/PART-P02-R1.STEP',
      'PART-FAB/PART-P01-R2.pdf',
      'PART-FAB/sub/PART-P02-R1.pdf',
    ]);
    const opened = await JSZip.loadAsync(await packed.file.arrayBuffer());
    expect(await opened.file('PART-FAB/sub/PART-P02-R1.pdf')?.async('string')).toBe(
      'drawing 2',
    );
  });

  it('two zips of the same name do not overwrite each other', async () => {
    const a = await zipOf('pack.zip', { 'x.STEP': 'a' });
    const b = await zipOf('pack.zip', { 'x.STEP': 'b' });
    const packed = await onePack([a, b]);
    if (!packed) throw new Error('no pack');
    expect(await entriesOf(packed.file)).toEqual(['pack 2/x.STEP', 'pack/x.STEP']);
  });

  it('nothing is put together for one zip, or for zips sent with a STEP or a drawing of their own', async () => {
    const zip = await zipOf('a.zip', { 'x.STEP': 'a' });
    expect(await onePack([zip])).toBeNull();
    expect(
      await onePack([
        zip,
        await zipOf('b.zip', { 'y.pdf': 'b' }),
        new File(['s'], 'part.STEP'),
      ]),
    ).toBeNull();
    expect(await onePack([zip, new File(['d'], 'drawing.pdf')])).toBeNull();
  });
});
