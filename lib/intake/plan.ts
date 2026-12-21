import type {
  DrawingHole,
  DrawingReading,
  DrawingShape,
  DrawingTolerance,
  ProcessFamily,
} from '@/lib/api/drawing-readings';
import type { WrittenAssemblyPlan } from '@/lib/api/intake-plans';
import {
  MESH_EXTENSIONS,
  NATIVE_CAD_FORMATS,
  NATIVE_DRAWING_FORMATS,
  PACKED_ARCHIVES,
  PARASOLID_EXTENSIONS,
  extensionOf,
  isPackedArchive,
  nativeCadFormat,
  nativeDrawingFormat,
} from '@/lib/cad-uploads/upload-view';

export type IntakeFileKind = 'drawing' | 'cad' | 'flat';

export function intakeFileKind(fileName: string): IntakeFileKind | null {
  const extension = fileName.toLowerCase().split('.').pop() ?? '';
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'pdf'].includes(extension)) return 'drawing';
  if (extension === 'dxf') return 'flat';
  if (
    ['step', 'stp', 'zip', ...PARASOLID_EXTENSIONS, ...MESH_EXTENSIONS].includes(
      extension,
    )
  )
    return 'cad';
  return null;
}
const INTAKE_READS = [
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.pdf',
  '.dxf',
  '.step',
  '.stp',
  '.zip',
  ...[...PARASOLID_EXTENSIONS, ...MESH_EXTENSIONS].map((extension) => `.${extension}`),
];
export const INTAKE_ACCEPT = [
  ...INTAKE_READS,
  ...new Set(
    [...Object.keys(NATIVE_CAD_FORMATS), ...Object.keys(NATIVE_DRAWING_FORMATS)].map(
      (extension) => `.${extension}`,
    ),
  ),
  ...PACKED_ARCHIVES.map((extension) => `.${extension}`),
].join(',');

export function refusedFiles(names: readonly string[]): string[] {
  const native = new Map<
    string,
    { format: string; extension: string; names: string[] }
  >();
  const drawings = new Map<
    string,
    { format: string; extension: string; names: string[] }
  >();
  const archives: string[] = [],
    others: string[] = [];
  for (const name of names) {
    const format = nativeCadFormat(name),
      drawing = nativeDrawingFormat(name),
      extension = extensionOf(name);
    if (drawing !== null) {
      const kind = drawings.get(extension) ?? { format: drawing, extension, names: [] };
      kind.names.push(name);
      drawings.set(extension, kind);
    } else if (format !== null) {
      const kind = native.get(extension) ?? { format, extension, names: [] };
      kind.names.push(name);
      native.set(extension, kind);
    } else if (isPackedArchive(name)) archives.push(name);
    else others.push(name);
  }
  const lines: string[] = [];
  for (const { format, extension, names: of } of native.values()) {
    lines.push(
      of.length === 1
        ? `${of[0] ?? ''} is ${/^(?:[aeiou]|nx\b)/i.test(format) ? 'an' : 'a'} ${format} file (.${extension}), not STEP, and is not read. Export it from your CAD system as STEP (AP242) and add that.`
        : `${of.length} files are ${format} (.${extension}), not STEP, and are not read: ${of.join(', ')}. Export them from your CAD system as STEP (AP242) and add those.`,
    );
  }
  for (const { format, extension, names: of } of drawings.values()) {
    lines.push(
      of.length === 1
        ? `${of[0] ?? ''} is ${/^(?:[aeiou])/i.test(format) ? 'an' : 'a'} ${format} drawing (.${extension}), not a PDF, and is not read. Export it from ${format} as a PDF and add that.`
        : `${of.length} files are ${format} drawings (.${extension}), not PDFs, and are not read: ${of.join(', ')}. Export them from ${format} as PDFs and add those.`,
    );
  }
  for (const name of archives)
    lines.push(
      `${name} is a .${extensionOf(name)} archive, which is not read. Unpack it and add a .zip of the STEP files.`,
    );
  if (others.length > 0)
    lines.push(
      `Not taken: ${others.join(', ')}. The box takes PNG, JPEG, WebP, GIF and PDF drawings, flat pattern DXFs, STEP and Parasolid files and zips.`,
    );
  return lines;
}

export function isPicture(fileName: string): boolean {
  return ['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(
    fileName.toLowerCase().split('.').pop() ?? '',
  );
}

const FILE_KIND_WORDS: Partial<Record<string, string>> = {
  zip: 'CAD pack',
  dxf: 'flat pattern DXF',
  step: 'STEP model',
  stp: 'STEP model',
  x_t: 'Parasolid model',
  x_b: 'Parasolid model',
  pdf: 'PDF drawing',
};

export function fileFacts(fileName: string, bytes: number): string {
  const extension = fileName.includes('.')
    ? (fileName.toLowerCase().split('.').pop() ?? '')
    : '';
  const size =
    !Number.isFinite(bytes) || bytes <= 0
      ? ''
      : bytes < 1024
        ? `${Math.round(bytes)} B`
        : bytes < 1024 * 1024
          ? `${Math.round(bytes / 1024)} KB`
          : `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
  return [FILE_KIND_WORDS[extension], extension.toUpperCase(), size]
    .filter(Boolean)
    .join(' · ');
}

export function carriesFiles(types: readonly string[] | undefined | null): boolean {
  return types?.includes('Files') ?? false;
}

export interface PlanPart {
  file: string;
  name: string;
  partNumber: string;
  quantity: number;
  materialRead: string | null;
  grade: string | null;
  processGroup: string | null;
  process?: string | null;
  processReason: string | null;
  shape: DrawingShape | null;
  sizeEstimated?: true;
  tolerances?: DrawingTolerance[];
  generalTolerance?: string | null;
  dimensionCount?: number | null;
  weightG?: number | null;
  model?: string;
  flatDxf?: string;
  holes: DrawingHole[];
  unsure: string[];
  earlier?: { itemId: string; name: string; attach: boolean };
  inBom?: {
    itemId: string;
    drawingOnly?: boolean;
    addDrawing?: true;
  };
}

const num = (v: number): string => String(Math.round(v * 100) / 100);

function dimensionOf(t: DrawingTolerance): string {
  if (t.kind !== 'geometric' || t.nominalMm === null) return '';
  const shown = (t.stated.replace(/,/g, '.').match(/\d*\.?\d+/g) ?? []).some(
    (figure) => Number(figure) === t.nominalMm,
  );
  return shown ? '' : `${t.diameter ? 'Ø' : ''}${num(t.nominalMm)} mm`;
}

export function toleranceAsWritten(t: DrawingTolerance): string {
  const on = dimensionOf(t);
  return `${t.stated}${on ? ` (on ${on})` : ''}${t.count > 1 ? ` (×${t.count})` : ''}`;
}

export function tolerancesSummary(
  reading: Pick<DrawingReading, 'tolerances' | 'generalTolerance'>,
): string {
  const all = reading.tolerances ?? [];
  const clear = all.filter((t) => !t.unsure).map(toleranceAsWritten),
    unclear = all.filter((t) => t.unsure).map(toleranceAsWritten);
  const stated = [
    clear.join(', '),
    reading.generalTolerance ? `general ${reading.generalTolerance}` : '',
  ]
    .filter(Boolean)
    .join('; ');
  return [stated, unclear.length > 0 ? `To check: ${unclear.join(', ')}` : '']
    .filter(Boolean)
    .join('. ');
}

export function shapeSummary(
  shape: DrawingShape | null,
  holes: readonly DrawingHole[],
): string {
  if (!shape) return 'No overall size on the drawing';
  const count = holes.reduce((sum, h) => sum + h.count, 0);
  const holed = count === 0 ? '' : `, ${count} ${count === 1 ? 'hole' : 'holes'}`;
  if (shape.kind === 'block')
    return `Block ${num(shape.lengthMm)} × ${num(shape.widthMm)} × ${num(shape.heightMm)} mm${holed}`;
  if (shape.kind === 'sheet')
    return `Sheet ${num(shape.lengthMm)} × ${num(shape.widthMm)} mm, ${num(shape.thicknessMm)} mm thick${holed}`;
  if (
    (shape.kind as string) !== 'turned' ||
    !Array.isArray(shape.segments) ||
    shape.segments.length === 0
  )
    return 'No overall size on the drawing';
  const length = shape.segments.reduce((sum, s) => sum + s.lengthMm, 0);
  const largest = Math.max(...shape.segments.map((s) => s.diameterMm));
  return (
    `Turned, ⌀${num(largest)} × ${num(length)} mm in ${shape.segments.length} ${shape.segments.length === 1 ? 'step' : 'steps'}` +
    `${shape.boreDiameterMm ? `, ⌀${num(shape.boreDiameterMm)} bore` : ''}${holed}`
  );
}

const GROUPS_OF_FAMILY: Partial<Record<ProcessFamily, readonly string[]>> = {
  machining: ['Stock Machining', 'Machining'],
  sheet_metal: ['Sheet Metal'],
  forging: ['Forging'],
  plastic_molding: ['Plastic Molding'],
};

export function processGroupFor(
  family: ProcessFamily | undefined,
  groups: readonly string[],
): string | null {
  return (
    (family ? (GROUPS_OF_FAMILY[family] ?? []) : []).find((group) =>
      groups.includes(group),
    ) ?? null
  );
}

export const stemOf = (file: string): string => file.replace(/\.[^.]+$/, '');

export function namedAfter(plan: IntakePlan, title: string | null): IntakePlan {
  const name = title?.trim() ?? '';
  if (name === '') return plan;
  const nameless = plan.parts.filter((p) => p.name === stemOf(p.file) && !modelOnly(p));
  const only = nameless.length === 1 ? nameless[0] : undefined;
  return {
    ...plan,
    projectName: name,
    parts: plan.parts.map((p) =>
      p === only
        ? {
            ...p,
            name,
            ...(p.partNumber === stemOf(p.file) && namelessFile(p.partNumber)
              ? { partNumber: name }
              : {}),
          }
        : p,
    ),
  };
}

const NAMELESS_FILE =
  /^(?:pasted[ _-]?image|image|img|screenshot|screen[ _-]?shot|photo|picture|scan|untitled|whatsapp[ _-]?image|dsc|pxl)(?:[ _.()\d-]|copy|at)*$/i;

export function namelessFile(stem: string): boolean {
  return NAMELESS_FILE.test(stem.trim());
}

export function planPart(
  file: string,
  reading: DrawingReading,
  groups: readonly string[],
): PlanPart | null {
  if (!reading.isDrawing) return null;
  const stem = stemOf(file);
  return {
    file,
    name: reading.partName ?? stem,
    partNumber: reading.partNumber ?? stem,
    quantity: reading.quantity ?? 1,
    materialRead: reading.material,
    grade: null,
    ...((reading.tolerances?.length ?? 0) > 0 ? { tolerances: reading.tolerances } : {}),
    ...(reading.generalTolerance ? { generalTolerance: reading.generalTolerance } : {}),
    ...(reading.dimensionCount ? { dimensionCount: reading.dimensionCount } : {}),
    ...(reading.weightG ? { weightG: reading.weightG } : {}),
    processGroup: processGroupFor(reading.process?.family, groups),
    processReason: reading.process?.reason ?? null,
    shape: reading.shape,
    holes: reading.holes,
    unsure: reading.unsure,
  };
}

export interface IntakePlan {
  projectName: string;
  projectDescription?: string;
  bomName: string;
  location: string;
  region?: string;
  regionName?: string;
  annualVolume: number | null;
  productionLifeYears?: number | null;
  batchSize: number | null;
  parts: PlanPart[];
  cadFiles: string[];
  assembly?: { file: string; uploadId: string; plan: WrittenAssemblyPlan | null };
}

export const hasOwnCad = (part: Pick<PlanPart, 'model'>): boolean =>
  part.model !== undefined;

export const fromDrawing = (part: Pick<PlanPart, 'model' | 'shape' | 'inBom'>): boolean =>
  part.model === undefined &&
  part.shape != null &&
  (part.inBom === undefined || part.inBom.drawingOnly === true);

export const sized = (part: Pick<PlanPart, 'model' | 'shape' | 'inBom'>): boolean =>
  hasOwnCad(part) ||
  fromDrawing(part) ||
  (part.inBom !== undefined && !part.inBom.drawingOnly);

export const NO_CAD_FILE =
  "It has no CAD file, and its overall size was neither on its drawing nor given, so its volume and surface area cannot be worked out and it has no cost. Cost it again to give its size, or add the part's STEP or Parasolid file.";

const stemOfFile = (name: string): string => name.replace(/\.[^.]+$/, '');
const nameKey = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, '');

function filesOfParts(
  parts: readonly PlanPart[],
  candidates: readonly string[],
): Map<string, string> {
  const free = [...candidates];
  const given = new Map<string, string>();
  const take = (part: PlanPart, file: string): void => {
    given.set(part.file, file);
    free.splice(free.indexOf(file), 1);
  };
  for (const part of parts) {
    const names = [part.name, part.partNumber, stemOfFile(part.file)]
      .map(nameKey)
      .filter((name) => name.length >= 3);
    const own = free.find((file) => {
      const named = nameKey(stemOfFile(file));
      return (
        named.length >= 3 &&
        names.some(
          (name) =>
            name === named ||
            (Math.min(name.length, named.length) >= 5 &&
              (name.includes(named) || named.includes(name))),
        )
      );
    });
    if (own !== undefined) take(part, own);
  }
  const alone = parts.filter((part) => !given.has(part.file));
  const [left] = free;
  if (alone.length === 1 && alone[0] && free.length === 1 && left !== undefined)
    take(alone[0], left);
  return given;
}

export function pairWithModels(
  parts: readonly PlanPart[],
  cadFiles: readonly string[],
  onePart: (file: string) => boolean,
): { parts: PlanPart[]; cadFiles: string[] } {
  const given = filesOfParts(
    parts,
    cadFiles.filter((name) => /\.(step|stp)$/i.test(name) && onePart(name)),
  );
  const taken = new Set(given.values());
  return {
    parts: parts.map((part) => {
      const model = given.get(part.file);
      return model === undefined ? part : { ...part, model };
    }),
    cadFiles: cadFiles.filter((name) => !taken.has(name)),
  };
}

export const FLAT_DXF_REASON =
  'Its flat pattern DXF was added: it is cut and bent from sheet.';

export function pairWithFlats(
  parts: readonly PlanPart[],
  flatFiles: readonly string[],
  groups: readonly string[],
): { parts: PlanPart[]; flatFiles: string[] } {
  const given = filesOfParts(parts, flatFiles);
  const taken = new Set(given.values());
  const sheet = groups.includes('Sheet Metal') ? 'Sheet Metal' : null;
  return {
    parts: parts.map((part) => {
      const flatDxf = given.get(part.file);
      if (flatDxf === undefined) return part;
      return sheet && part.processGroup !== sheet
        ? { ...part, flatDxf, processGroup: sheet, processReason: FLAT_DXF_REASON }
        : { ...part, flatDxf };
    }),
    flatFiles: flatFiles.filter((name) => !taken.has(name)),
  };
}

export function modelOnlyParts(
  cadFiles: readonly string[],
  onePart: (file: string) => boolean,
): { parts: PlanPart[]; cadFiles: string[] } {
  const own = cadFiles.filter((name) => /\.(step|stp)$/i.test(name) && onePart(name));
  const parts = own.map((name): PlanPart => {
    const stem = stemOfFile(name).trim() || name;
    return {
      file: name,
      model: name,
      name: stem,
      partNumber: stem,
      quantity: 1,
      materialRead: null,
      grade: null,
      processGroup: null,
      processReason: null,
      shape: null,
      holes: [],
      unsure: [],
    };
  });
  return { parts, cadFiles: cadFiles.filter((name) => !own.includes(name)) };
}

export const modelOnly = (part: Pick<PlanPart, 'file' | 'model'>): boolean =>
  part.model !== undefined && part.model === part.file;

export interface EarlierPart {
  itemId: string;
  name: string;
  partNumber: string;
  has3d: boolean;
  has2d: boolean;
  grade: string | null;
  processGroup: string | null;
  location: string | null;
  annualVolume: number | null;
  productionLifeYears: number | null;
}

const REVISION = /[\s_.-]+(?:rev(?:ision)?[\s_.-]*[0-9a-z]{1,3}|r[0-9]{1,3})$/i;
const withoutRevision = (text: string): string => text.trim().replace(REVISION, '');

export function matchEarlier(
  parts: readonly PlanPart[],
  earlier: readonly EarlierPart[],
  attach: boolean,
): PlanPart[] {
  const find = finderAmong(
    earlier.filter((p) => p.grade !== null && p.processGroup !== null),
  );
  return parts.map((part) => {
    if (!modelOnly(part) || part.model === undefined) return part;
    const of = find([stemOfFile(part.model)]);
    if (!of) return part;
    return {
      ...part,
      name: attach ? of.name : part.name,
      grade: part.grade ?? of.grade,
      processGroup: part.processGroup ?? of.processGroup,
      earlier: { itemId: of.itemId, name: of.name, attach },
    };
  });
}

function finderAmong(
  earlier: readonly EarlierPart[],
): (names: readonly string[]) => EarlierPart | undefined {
  const keysOf = (names: readonly string[]): string[] => [
    ...new Set(
      names
        .flatMap((t) => [t, withoutRevision(t)])
        .map(nameKey)
        .filter((k) => k.length >= 3),
    ),
  ];
  const taken = new Set<string>();
  return (names) => {
    const own = keysOf(names);
    const free = earlier.filter((p) => !taken.has(p.itemId));
    let found = free.find((p) =>
      keysOf([p.partNumber, p.name]).some((k) => own.includes(k)),
    );
    if (!found) {
      let longest = 0;
      for (const p of free) {
        for (const k of keysOf([p.partNumber, p.name])) {
          const within = own.some(
            (o) => Math.min(o.length, k.length) >= 5 && (o.includes(k) || k.includes(o)),
          );
          if (within && k.length > longest) {
            found = p;
            longest = k.length;
          }
        }
      }
    }
    if (found) taken.add(found.itemId);
    return found;
  };
}

export function matchModelled(
  parts: readonly PlanPart[],
  earlier: readonly EarlierPart[],
): PlanPart[] {
  const find = finderAmong(earlier.filter((p) => p.has3d && !p.has2d));
  return parts.map((part) => {
    if (hasOwnCad(part) || part.inBom !== undefined) return part;
    const of = find([part.partNumber, part.name, stemOfFile(part.file)]);
    if (!of) return part;
    return {
      ...part,
      name: of.name,
      grade: part.grade ?? of.grade,
      processGroup: of.processGroup ?? part.processGroup,
      earlier: { itemId: of.itemId, name: of.name, attach: true },
      inBom: { itemId: of.itemId, addDrawing: true },
    };
  });
}

export const keepsApart = (note: string): boolean =>
  /\b(separate|separately|apart|alone|own bom|new bom|another bom)\b/.test(
    note.toLowerCase(),
  );

export function addsToDrawn(note: string): boolean {
  const said = note.toLowerCase();
  if (keepsApart(note)) return false;
  const toDrawn =
    /\b(2d|2-d|drawings?|drawn|existing parts?|same bom|first bom|earlier parts?)\b/.test(
      said,
    );
  return (
    toDrawn &&
    /\b(add|adds|adding|attach|match|merge|combine|link|put|pair|join|with|into)\b/.test(
      said,
    )
  );
}

export type Job = Pick<
  IntakePlan,
  | 'location'
  | 'region'
  | 'regionName'
  | 'annualVolume'
  | 'productionLifeYears'
  | 'batchSize'
>;
export const jobOf = ({
  location,
  region,
  regionName,
  annualVolume,
  productionLifeYears,
  batchSize,
}: IntakePlan): Job => ({
  location,
  ...(region ? { region } : {}),
  ...(regionName ? { regionName } : {}),
  annualVolume,
  ...(productionLifeYears != null ? { productionLifeYears } : {}),
  batchSize,
});

export function costable(part: PlanPart): { ok: true } | { ok: false; why: string } {
  if (!sized(part)) return { ok: false, why: NO_CAD_FILE };
  if (!part.processGroup)
    return { ok: false, why: 'Choose the process to cost this part.' };
  if (!part.grade)
    return { ok: false, why: 'Choose the material grade to cost this part.' };
  return { ok: true };
}

export function planBlockers(plan: IntakePlan): string[] {
  const blockers: string[] = [];
  if (!plan.projectName.trim()) blockers.push('Give the project a name.');
  if (!plan.bomName.trim()) blockers.push('Give the BOM a name.');
  if (plan.parts.length === 0 && plan.cadFiles.length === 0)
    blockers.push('Nothing to create: no part was read and no CAD file was added.');
  if (plan.parts.some((p) => !p.name.trim() || !p.partNumber.trim()))
    blockers.push('Every part needs a name and a part number.');
  if (plan.parts.some((p) => sized(p) && p.processGroup && p.grade) && !plan.location)
    blockers.push('Choose where the parts are made.');
  return blockers;
}
