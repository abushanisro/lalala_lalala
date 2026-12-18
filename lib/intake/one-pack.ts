import { intakeFileKind } from './plan';

export interface OnePack {
  file: File;
  from: string[];
}

const isZip = (file: File) => /\.zip$/i.test(file.name);
const folderOf = (name: string) =>
  name
    .replace(/\.zip$/i, '')
    .replace(/[\\/]/g, '_')
    .trim() || 'pack';

export function zipsToJoin(files: readonly File[]): File[] | null {
  const cad = files.filter((file) => intakeFileKind(file.name) === 'cad');
  const zips = cad.filter(isZip);
  return zips.length >= 2 && zips.length === cad.length ? zips : null;
}

export async function onePack(files: readonly File[]): Promise<OnePack | null> {
  const zips = zipsToJoin(files);
  if (!zips) return null;
  const { default: JSZip } = await import('jszip');
  const pack = new JSZip();
  const used = new Set<string>();
  for (const zip of zips) {
    let folder = folderOf(zip.name);
    for (let n = 2; used.has(folder.toLowerCase()); n++)
      folder = `${folderOf(zip.name)} ${n}`;
    used.add(folder.toLowerCase());
    const opened = await JSZip.loadAsync(await zip.arrayBuffer());
    for (const entry of Object.values(opened.files)) {
      if (entry.dir) continue;
      pack.file(`${folder}/${entry.name}`, await entry.async('uint8array'), {
        date: entry.date,
      });
    }
  }
  const blob = await pack.generateAsync({ type: 'blob', compression: 'DEFLATE' });
  const name = zips[0]?.name ?? 'pack.zip';
  return {
    file: new File([blob], name, { type: 'application/zip' }),
    from: zips.map((zip) => zip.name),
  };
}
