// A STEP file's 3D mesh, to look at before anything is created (backend cad-previews): the CAD engine meshes it and nothing is stored.
import { BFF_PATH } from "./bff";

/** Why a preview could not be made, in words for the person. */
export class CadPreviewError extends Error {}

const WHY: Record<number, string> = {
  413: "This model is too large to preview in the browser.",
  415: "Only a STEP file can be previewed as a 3D model.",
  422: "The CAD engine could not read this STEP file.",
  429: "Too many previews just now. Try again in a minute.",
  503: "The 3D preview could not be made just now. Try again in a moment.",
};

/** The meshes already made in this tab, by file: opening a preview again shows it at once. */
const made = new WeakMap<File, Promise<ArrayBuffer>>();

export const cadPreviewsApi = {
  /** The binary STL of a STEP file. Made once per file in this tab; a failure is not kept, so a later try asks again. */
  meshOf(file: File): Promise<ArrayBuffer> {
    const kept = made.get(file);
    if (kept) return kept;
    const asked = (async () => {
      const form = new FormData();
      form.append("file", file);
      const response = await fetch(`${BFF_PATH}/cad-previews`, { method: "POST", body: form, credentials: "same-origin" });
      if (!response.ok) throw new CadPreviewError(WHY[response.status] ?? `The 3D preview could not be made (${response.status}).`);
      return response.arrayBuffer();
    })();
    made.set(file, asked);
    asked.catch(() => { made.delete(file); });
    return asked;
  },
};
