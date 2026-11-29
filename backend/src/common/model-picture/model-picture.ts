// The two pictures kept of a stored 3D model: the poster a viewer shows while the model itself downloads, and the small thumbnail
// the lists show. The drawing runs in a heavy-work worker thread (its own heap and deadline: a mesh that needs more ends that thread,
// not the API); scaling and encoding are sharp's, off the event loop too.
import sharp from 'sharp';

import { runInWorker } from '../heavy-work/heavy-work';
import { RESOURCE_LIMITS } from '../resource-limits';
import { MeshError } from './read-mesh';

/** The poster: large enough to fill a viewer without blur, 4:3 like the thumbnail it is scaled down to. */
export const POSTER_SIZE = { width: 960, height: 720 } as const;
/** The thumbnail, as the lists have always stored it (120 x 90 shown, drawn at twice that so it stays sharp). */
export const THUMBNAIL_SIZE = { width: 240, height: 180 } as const;
/** Drawn at twice the poster's size and scaled down, which smooths every edge. */
const OVERSAMPLE = 2;

export interface ModelPicture {
  /** WebP: only ever shown by a browser. */
  poster: Buffer;
  /** A PNG data URL, as bom_items.thumbnail_url holds it: the Excel and PDF reports embed it and take PNG or JPEG. */
  thumbnail: string;
  triangles: number;
}

/**
 * The pictures of a stored mesh file (STL or OBJ, by `name`). Throws MeshError when the file cannot be drawn (no triangles, no
 * size, too detailed), and PayloadTooLargeException when drawing it needs more memory or time than the server allows.
 */
export async function drawModelPicture(name: string, bytes: Uint8Array): Promise<ModelPicture> {
  const width = POSTER_SIZE.width * OVERSAMPLE, height = POSTER_SIZE.height * OVERSAMPLE;
  const result = await runInWorker({ kind: 'model-picture', name, bytes, width, height }, RESOURCE_LIMITS.heavyWork);
  if (result.kind !== 'model-picture') throw new Error('Heavy-work worker answered a model picture with something else.');
  if (!result.ok) throw new MeshError(result.message);

  const { rgba } = result.picture;
  const drawn = sharp(Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength), { raw: { width, height, channels: 4 } });
  const [poster, thumbnail] = await Promise.all([
    drawn.clone().resize(POSTER_SIZE.width, POSTER_SIZE.height).webp({ quality: 88, alphaQuality: 95, effort: 4 }).toBuffer(),
    drawn.clone().resize(THUMBNAIL_SIZE.width, THUMBNAIL_SIZE.height).png({ compressionLevel: 9 }).toBuffer(),
  ]);
  return { poster, thumbnail: `data:image/png;base64,${thumbnail.toString('base64')}`, triangles: result.triangles };
}
