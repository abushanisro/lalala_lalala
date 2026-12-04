// An assembly's 3D models and its drawings are often sent as two zips. The New page plans and asks the questions a cost needs for one
// CAD file: with two it imported the models and attached the drawings afterwards, so what the drawings state (the material, the finish)
// never reached the questions, and every part was left "not costed". Sent together, the zips are one pack: each zip's files go in a
// folder of its own name, and the pack is read as any pack is (its drawings paired with its models by name, then read).

import { intakeFileKind } from "./plan";

/** The zips sent together, as one pack, and the names of the zips it was made from. */
export interface OnePack { file: File; from: string[] }

const isZip = (file: File) => /\.zip$/i.test(file.name);
/** A zip's folder in the pack: its name without ".zip", so two zips holding a file of the same name do not overwrite each other. */
const folderOf = (name: string) => name.replace(/\.zip$/i, "").replace(/[\\/]/g, "_").trim() || "pack";

/**
 * The zips among the files that are put together, or null when there is nothing to put together: fewer than two zips, or another CAD
 * file beside them (a STEP sent with them is its own part, imported as it is).
 */
export function zipsToJoin(files: readonly File[]): File[] | null {
  const cad = files.filter(file => intakeFileKind(file.name) === "cad");
  const zips = cad.filter(isZip);
  return zips.length >= 2 && zips.length === cad.length ? zips : null;
}

/** The zips among the files as one pack (zipsToJoin), or null. */
export async function onePack(files: readonly File[]): Promise<OnePack | null> {
  const zips = zipsToJoin(files);
  if (!zips) return null;
  const { default: JSZip } = await import("jszip");
  const pack = new JSZip();
  const used = new Set<string>();
  for (const zip of zips) {
    let folder = folderOf(zip.name);
    for (let n = 2; used.has(folder.toLowerCase()); n++) folder = `${folderOf(zip.name)} ${n}`;
    used.add(folder.toLowerCase());
    const opened = await JSZip.loadAsync(await zip.arrayBuffer());
    for (const entry of Object.values(opened.files)) {
      if (entry.dir) continue;
      pack.file(`${folder}/${entry.name}`, await entry.async("uint8array"), { date: entry.date });
    }
  }
  const blob = await pack.generateAsync({ type: "blob", compression: "DEFLATE" });
  const name = zips[0]?.name ?? "pack.zip";
  return { file: new File([blob], name, { type: "application/zip" }), from: zips.map(zip => zip.name) };
}
