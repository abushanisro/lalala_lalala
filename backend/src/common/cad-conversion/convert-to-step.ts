// A model file that is not STEP as the STEP file the rest of the application reads, made by the CAD engine.
//
// Everything that reads a part's model (the analysis, the features, the casting worker, the mesh a browser draws, the costs that
// follow) reads STEP. Two more formats are taken by converting them on the way in, so that nothing downstream has to know them:
// a Parasolid transmit file (POST /convert/parasolid-to-step: its own surfaces and edges, built as a solid of the kernel) and an STL
// mesh (POST /convert/mesh-to-step: the part's faces found again from its triangles). One place, used by a pack upload and by a file
// put on one part, so both read a format the same way and say the same things about it.
import FormData from 'form-data';

import { cadEngineHttp } from '../resilience/engine-http';

export type ConvertibleFormat = 'parasolid' | 'stl';

/** How each format is named to a person. */
export const FORMAT_NAMES: Record<ConvertibleFormat, string> = { parasolid: 'Parasolid', stl: 'STL' };

const ROUTES: Record<ConvertibleFormat, string> = { parasolid: '/convert/parasolid-to-step', stl: '/convert/mesh-to-step' };

/** Reading and building a large model takes minutes: the same patience as the engine's other heavy calls. */
const CONVERSION_TIMEOUT_MS = 600_000;
/** The engine's answers that are a verdict on the file: bad request, too large, wrong type, unreadable. */
const FILE_PROBLEM_STATUSES = new Set([400, 413, 415, 422]);

/**
 * A file that was not STEP and was converted to it: the result names it with what the engine's report says of the solid built, so
 * the part's record says where its model came from and how exactly it was built. `path` is the file as it was uploaded; the part's
 * own model is the STEP made from it.
 */
export interface ConvertedFile {
  path: string;
  from: ConvertibleFormat;
  /** A Parasolid file: the system that wrote it, as its header says ("SOLIDWORKS 2021-2021301"); empty when it does not say, and for a mesh. */
  writtenBy: string;
  faces: number | null;
  /** The largest tolerance of the solid built, and (Parasolid) of the source file itself, in mm. */
  maxToleranceMm: number | null;
  sourceToleranceMm: number | null;
  /** Parasolid: fillets that were approximated instead of built exactly. */
  filletsApproximated: number;
  /** An STL mesh only: what it held and what was made of it. */
  mesh?: {
    triangles: number | null;
    /** What one of the file's numbers was read as (an STL file does not say): "mm" unless the upload named another. */
    unit: string;
    /** Faces rebuilt on an exact surface (a plane, cylinder, cone, sphere or torus) against faces laid through the triangles' corners. */
    exactFaces: number | null;
    freeFormFaces: number | null;
    /** Triangles left as they were, flat, that are pieces of a curved face which could not be rebuilt: features found there are not to be trusted. */
    piecesLeftFlat: number | null;
    /** The solid's volume, and the volume the flat triangles themselves enclose: a round part's triangles enclose less than the part. */
    volumeMm3: number | null;
    meshVolumeMm3: number | null;
  };
}

/** What the engine made of a file: the STEP, the reason it was refused (the engine's own sentence), or that this engine has no reader for the format. */
export type FromConversion =
  | { kind: 'converted'; bytes: Buffer; report: Record<string, unknown> }
  | { kind: 'refused'; reason: string }
  | { kind: 'no_reader' };

/** The engine's own sentence for a file it did not convert (`detail.message` of its 422, or a plain `detail`), whether the body arrived as JSON or as raw bytes. */
export function refusalOf(data: unknown): string | undefined {
  try {
    const body = Buffer.isBuffer(data) || data instanceof ArrayBuffer ? JSON.parse(Buffer.from(data as ArrayBuffer).toString('utf8')) : data;
    const detail = (body as { detail?: unknown } | null)?.detail;
    if (typeof detail === 'string') return detail;
    const message = (detail as { message?: unknown } | null)?.message;
    return typeof message === 'string' ? message : undefined;
  } catch {
    return undefined;
  }
}

const finite = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/** The engine's conversion report (the X-Conversion-Report header) as a result keeps it. A report that cannot be read leaves the figures empty. */
export function convertedFile(path: string, from: ConvertibleFormat, report: Record<string, unknown>): ConvertedFile {
  const base: ConvertedFile = {
    path, from,
    writtenBy: typeof report['written_by'] === 'string' ? report['written_by'] : '',
    faces: finite(report['faces']),
    maxToleranceMm: finite(report['max_tolerance_mm']),
    sourceToleranceMm: finite(report['source_tolerance_mm']),
    filletsApproximated: finite(report['fillets_approximated']) ?? 0,
  };
  if (from !== 'stl') return base;
  const kinds = typeof report['faces_by_kind'] === 'object' && report['faces_by_kind'] !== null ? (report['faces_by_kind'] as Record<string, unknown>) : null;
  const freeForm = kinds ? (finite(kinds['free']) ?? 0) : null;
  return {
    ...base,
    mesh: {
      triangles: finite(report['triangles']),
      unit: typeof report['unit'] === 'string' ? report['unit'] : 'mm',
      exactFaces: base.faces !== null && freeForm !== null ? base.faces - freeForm : null,
      freeFormFaces: freeForm,
      piecesLeftFlat: finite(report['pieces_left_flat']),
      volumeMm3: finite(report['volume_mm3']),
      meshVolumeMm3: finite(report['mesh_volume_mm3']),
    },
  };
}

/**
 * A Parasolid or STL file as STEP, by the engine. A refusal (the engine's verdict on the file, with its own sentence) and an engine
 * that has no reader for the format (an older build: no such route, or no parser) are answers, not failures: the caller says which
 * file was left out and why. Anything else (busy past the client's own waits, down, a timeout) is thrown, as for every engine call.
 */
export async function convertToStep(engineUrl: string, engineKey: string, fileName: string, bytes: Buffer, format: ConvertibleFormat): Promise<FromConversion> {
  const form = new FormData();
  form.append('file', bytes, { filename: fileName.split('/').pop() ?? fileName, contentType: 'application/octet-stream' });
  try {
    const response = await cadEngineHttp.post(`${engineUrl}${ROUTES[format]}`, form, {
      timeout: CONVERSION_TIMEOUT_MS,
      maxBodyLength: Infinity,
      maxContentLength: Infinity,
      responseType: 'arraybuffer' as const,
      headers: { ...form.getHeaders(), ...(engineKey && { 'X-API-Key': engineKey }) },
    });
    let report: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(String((response.headers as Record<string, unknown> | undefined)?.['x-conversion-report'] ?? '{}'));
      if (typeof parsed === 'object' && parsed !== null) report = parsed as Record<string, unknown>;
    } catch {
      // the STEP is what matters; a report that cannot be read leaves the record's figures empty
    }
    return { kind: 'converted', bytes: Buffer.from(response.data as ArrayBuffer), report };
  } catch (error: unknown) {
    const response = (error as { response?: { status?: number; data?: unknown } } | null)?.response;
    const status = response?.status;
    if (status === 501 || status === 404) return { kind: 'no_reader' };
    if (response && status && FILE_PROBLEM_STATUSES.has(status)) return { kind: 'refused', reason: refusalOf(response.data) ?? `the CAD engine answered ${status}` };
    throw error;
  }
}
