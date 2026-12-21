import type {
  DrawingHole,
  DrawingShape,
  DrawingTolerance,
  SheetMetalRead,
} from '@/lib/api/drawing-readings';
import type { WrittenAssemblyPlan } from '@/lib/api/intake-plans';
import { moldingRoutePatch } from '@/lib/routing/molding-route-of-process';

import { planForPart } from './assembly';
import {
  costable,
  fromDrawing,
  jobOf,
  modelOnly,
  NO_CAD_FILE,
  type IntakePlan,
  type Job,
  type PlanPart,
} from './plan';
import { placeSaid } from './start-in';

export interface IntakeApi {
  createProject(name: string, description?: string): Promise<{ id: string }>;
  createBom(projectId: string, name: string): Promise<{ id: string }>;
  createItem(item: {
    bomId: string;
    name: string;
    partNumber: string;
    quantity: number;
    annualVolume?: number;
    material?: string;
    materialGrade?: string;
  }): Promise<{ id: string }>;
  uploadFiles(
    itemId: string,
    files: { file2d?: File; file3d?: File; fileDxf?: File },
  ): Promise<unknown>;
  keepDrawingReading?(
    itemId: string,
    reading: {
      tolerances: DrawingTolerance[];
      generalTolerance: string | null;
      holes: DrawingHole[];
      unsure: string[];
      material: string | null;
      shape: DrawingShape | null;
      dimensionCount?: number | null;
      weightG?: number | null;
    },
  ): Promise<unknown>;
  readMachining?(itemId: string): Promise<{ features: number; questions: number }>;
  readSheetMetal?(itemId: string): Promise<SheetMetalRead>;
  setProcessGroup(itemId: string, processGroup: string): Promise<unknown>;
  keepScenario?(
    itemId: string,
    scenario: Omit<ScenarioRequest, 'route'>,
  ): Promise<unknown>;
  analyse(
    itemId: string,
  ): Promise<{ status: { ready: boolean; missing: string[]; failure?: string | null } }>;
  applyScenario(itemId: string, request: ScenarioRequest): Promise<unknown>;
  readItem?(itemId: string): Promise<HeldPart>;
  importCad(bomId: string, file: File): Promise<unknown>;
  cadUpload?(uploadId: string): Promise<{
    status: string;
    createdItemIds: string[];
    errorDetail: string | null;
    errorCode?: string | null;
    result?: {
      items?: { id: string; definition: string | null }[];
      withoutModel?: { definition: string; reason: string }[];
      drawingsOnly?: boolean;
      attachedDrawings?: { path: string; part: string }[];
      unattachedDrawings?: { path: string; reason: string }[];
    } | null;
  }>;
  approveCad?(uploadId: string, bomId: string): Promise<unknown>;
  setProjectVolume?(projectId: string, annualVolume: number): Promise<unknown>;
  recalculateBom?(bomId: string): Promise<unknown>;
}

async function showCosts(api: IntakeApi, bomId: string): Promise<void> {
  try {
    await api.recalculateBom?.(bomId);
  } catch {
    /* shown when the BOM is next recalculated */
  }
}

export const regionPatch = (plan: { region?: string }): Record<string, unknown> =>
  plan.region ? { costRegion: plan.region } : {};

export interface ScenarioRequest {
  location: string;
  route: { mode: 'auto' };
  materialGrade: string;
  annualVolume?: number;
  productionLifeYears?: number;
  batchSize?: number;
  scenarioPatch: Record<string, unknown>;
}

export interface HeldPart {
  name: string;
  grade: string | null;
  processGroup: string | null;
  location: string | null;
  costRegion: string | null;
  annualVolume: number | null;
  productionLifeYears: number | null;
  batchSize: number | null;
  hasFile: boolean;
  drawingOnly?: {
    shape: DrawingShape | null;
    holes: DrawingHole[];
    tolerances: DrawingTolerance[];
    generalTolerance: string | null;
    unsure: string[];
    material: string | null;
  };
}

export interface Made {
  projectId: string;
  bomId: string;
  cad?: { file: string; uploadId: string };
}

export type StepState = 'running' | 'done' | 'failed';
export interface IntakeEvent {
  key: string;
  title: string;
  state: StepState;
  detail: string;
}

export interface PartOutcome {
  file: string;
  itemId: string | null;
  costed: boolean;
  detail: string;
}
export interface IntakeResult {
  projectId: string;
  bomId: string;
  parts: PartOutcome[];
  cadImported: number;
  stopped?: boolean;
  job?: Job;
}

export const bomPath = ({
  projectId,
  bomId,
}: Pick<IntakeResult, 'projectId' | 'bomId'>): string =>
  `/projects/${projectId}/bom/${bomId}`;
export function partPath(result: IntakeResult): string | null {
  const part =
    result.parts.find((p) => p.costed && p.itemId) ?? result.parts.find((p) => p.itemId);
  return part?.itemId
    ? `${bomPath(result)}/items/${part.itemId}/manufacturing-intelligence`
    : null;
}

const messageOf = (error: unknown): string =>
  error instanceof Error && error.message ? error.message : 'The server did not answer.';

class Stopped extends Error {}

const ANALYSIS_TRIES = 3;
const SHEET_METAL = 'Sheet Metal';
const PARTS_AT_ONCE = 2;

const analysedEnough = (status: { missing: string[] }): boolean =>
  status.missing.every((m) => m === 'cam_programs' || m === 'applied_cost');
const BUSY_TRIES = 4;

const removed = (error: unknown): boolean =>
  (error as { status?: unknown } | null)?.status === 404;
const REMOVED = 'It was removed from the BOM, so it is not costed.';

async function patiently<T>(
  work: () => Promise<T>,
  wait: (ms: number) => Promise<void>,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      if ((error as { status?: unknown }).status !== 429 || attempt === BUSY_TRIES)
        throw error;
      await wait(20_000);
    }
  }
}

type Placed =
  | { outcome: PartOutcome }
  | { itemId: string; costing: () => Promise<PartOutcome>; stop: () => PartOutcome };

async function keepDecided(
  item: string,
  request: ScenarioRequest,
  api: IntakeApi,
): Promise<void> {
  if (!api.keepScenario) return;
  await api
    .keepScenario(item, {
      location: request.location,
      materialGrade: request.materialGrade,
      scenarioPatch: request.scenarioPatch,
      ...(request.annualVolume !== undefined
        ? { annualVolume: request.annualVolume }
        : {}),
      ...(request.productionLifeYears !== undefined
        ? { productionLifeYears: request.productionLifeYears }
        : {}),
      ...(request.batchSize !== undefined ? { batchSize: request.batchSize } : {}),
    })
    .catch(() => undefined);
}

async function analyseAndApply(
  item: string,
  request: ScenarioRequest,
  api: IntakeApi,
  wait: (ms: number) => Promise<void>,
  goOn: () => void,
  applying?: () => void,
): Promise<void> {
  await keepDecided(item, request, api);
  for (let attempt = 1; ; attempt++) {
    const { status } = await patiently(() => api.analyse(item), wait);
    if (status.ready || analysedEnough(status)) break;
    if (attempt === ANALYSIS_TRIES)
      throw new Error(
        status.failure ??
          `The analysis is not complete (${status.missing.join(', ') || 'still running'}).`,
      );
    await wait(6000);
    goOn();
  }
  goOn();
  applying?.();
  await patiently(() => api.applyScenario(item, request), wait);
}

async function inTurn<T, R>(
  items: readonly T[],
  stopped: () => boolean,
  work: (item: T) => Promise<R>,
): Promise<(R | undefined)[]> {
  const done: (R | undefined)[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let at = next++; at < items.length && !stopped(); at = next++) {
      const item = items[at];
      if (item !== undefined) done[at] = await work(item);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(PARTS_AT_ONCE, items.length) }, worker),
  );
  return done;
}

const requestFor = (
  plan: IntakePlan,
  part: PlanPart,
  grade: string,
  processGroup: string,
): ScenarioRequest => ({
  location: plan.location,
  route: { mode: 'auto' },
  materialGrade: grade,
  scenarioPatch: {
    ...moldingRoutePatch(processGroup, part.process),
    ...regionPatch(plan),
  },
  ...(plan.annualVolume != null ? { annualVolume: plan.annualVolume } : {}),
  ...(plan.productionLifeYears != null
    ? { productionLifeYears: plan.productionLifeYears }
    : {}),
  ...(plan.batchSize != null ? { batchSize: plan.batchSize } : {}),
});

const ESTIMATED_SIZE =
  " Its overall size is an estimate, as the drawing does not state it: check it in the part's drawing reading, and cost it again with the right size if it differs.";

async function costedWhereItIs(
  part: PlanPart,
  item: string,
  plan: IntakePlan,
  api: IntakeApi,
  say: (state: StepState, detail: string) => void,
  wait: (ms: number) => Promise<void>,
  goOn: () => void,
  ended: (error: unknown) => PartOutcome,
  costing: () => void,
  drawing?: File,
): Promise<Placed> {
  const { grade, processGroup } = part;
  if (drawing) {
    say('running', 'Adding the drawing to the part');
    await api
      .keepDrawingReading?.(item, {
        tolerances: part.tolerances ?? [],
        generalTolerance: part.generalTolerance ?? null,
        holes: part.holes,
        unsure: part.unsure,
        material: part.materialRead,
        shape: part.shape,
        dimensionCount: part.dimensionCount ?? null,
        weightG: part.weightG ?? null,
      })
      .catch(() => {
        say(
          'running',
          "The drawing's tolerances could not be kept with the part: enter them in its Tolerance Editor",
        );
      });
    await patiently(() => api.uploadFiles(item, { file2d: drawing }), wait);
    goOn();
  }
  if (!grade || !processGroup) {
    const why = !processGroup
      ? 'Choose the process to cost this part.'
      : 'Choose the material grade to cost this part.';
    say('done', `Not costed. ${why}`);
    return { outcome: { file: part.file, itemId: item, costed: false, detail: why } };
  }
  if (part.inBom?.drawingOnly && part.shape) {
    say('running', 'Keeping its overall size');
    await api.keepDrawingReading?.(item, {
      tolerances: part.tolerances ?? [],
      generalTolerance: part.generalTolerance ?? null,
      holes: part.holes,
      unsure: part.unsure,
      material: part.materialRead,
      shape: part.shape,
      dimensionCount: part.dimensionCount ?? null,
      weightG: part.weightG ?? null,
    });
  }
  say('running', 'Setting its process');
  await api.setProcessGroup(item, processGroup);
  say('running', 'In the BOM: to be costed again');
  return {
    itemId: item,
    stop: () => ended(new Stopped()),
    costing: async () => {
      try {
        goOn();
        say('running', `Analysing it for ${processGroup}`);
        await analyseAndApply(
          item,
          requestFor(plan, part, grade, processGroup),
          api,
          wait,
          goOn,
          () => {
            costing();
            say(
              'running',
              `Costing in ${placeSaid(plan.location, plan.region ? (plan.regionName ?? plan.region) : null)}`,
            );
          },
        );
        const detail = drawing
          ? `Costed again from its 3D model, with ${drawing.name} added as its drawing. It is one part, with ${grade} by ${processGroup}.`
          : `Costed again, with ${grade} by ${processGroup}.${part.sizeEstimated ? ESTIMATED_SIZE : ''}`;
        say('done', detail);
        return { file: part.file, itemId: item, costed: true, detail };
      } catch (error) {
        return ended(error);
      }
    },
  };
}

const BLANK_FROM: Record<NonNullable<SheetMetalRead['flat']>, string> = {
  dxf: "its flat blank is measured from the part's own DXF",
  drawing_flat_view: 'its flat blank is measured from the flat pattern drawn on it',
  drawing_view:
    'its flat blank is measured from the view whose outline weighs what the drawing states',
  drawing_bends:
    'its flat blank is developed from its bends by DIN 6935 (straight lengths, angles and radii read from it)',
  drawing_weight:
    "its flat blank is the bar's developed length worked out from the weight the drawing states",
  drawing_size:
    'it is flat and no outline was measured, so its flat blank is its stated size as a rectangle',
};

export function sheetBlankSaid(sheet: SheetMetalRead): string {
  const blank = sheet.flat
    ? BLANK_FROM[sheet.flat]
    : `no flat blank could be worked out from it, so it is not costed until one is given (${sheet.flatWhy || 'no reason was given'})`;
  const bends =
    sheet.bends === 0
      ? 'no bends'
      : sheet.bends === 1
        ? '1 bend'
        : `${sheet.bends} bends`;
  const weight =
    sheet.weightAgrees === false
      ? ' (it does not weigh what the drawing states: check it)'
      : '';
  return `${blank}${weight}, with ${bends}${sheet.inserts > 0 ? ` and ${sheet.inserts} pressed-in inserts` : ''}`;
}

async function placePart(
  part: PlanPart,
  plan: IntakePlan,
  bomId: string,
  drawing: File | undefined,
  api: IntakeApi,
  say: (state: StepState, detail: string) => void,
  wait: (ms: number) => Promise<void>,
  stopped: () => boolean,
  own?: File,
  flat?: File,
): Promise<Placed> {
  let itemId: string | null = null;
  let doing = 'creating the part';
  const goOn = () => {
    if (stopped()) throw new Stopped();
  };
  const ended = (error: unknown): PartOutcome => {
    if (error instanceof Stopped) {
      say('done', 'Created without a cost: stopped before it was costed.');
      return {
        file: part.file,
        itemId,
        costed: false,
        detail: 'Stopped before it was costed.',
      };
    }
    if (part.inBom && removed(error)) {
      say('done', REMOVED);
      return { file: part.file, itemId, costed: false, detail: REMOVED };
    }
    const detail = `Stopped while ${doing}: ${messageOf(error)}`;
    say('failed', detail);
    return { file: part.file, itemId, costed: false, detail };
  };
  try {
    if (part.inBom) {
      itemId = part.inBom.itemId;
      doing = part.inBom.addDrawing && drawing ? 'adding its drawing' : 'analysing it';
      return await costedWhereItIs(
        part,
        part.inBom.itemId,
        plan,
        api,
        say,
        wait,
        goOn,
        ended,
        () => {
          doing = 'costing';
        },
        part.inBom.addDrawing ? drawing : undefined,
      );
    }
    const addedTo = part.earlier?.attach ? part.earlier : undefined;
    say(
      'running',
      addedTo ? `Adding your 3D model to ${addedTo.name}` : 'Creating the part',
    );
    itemId = addedTo
      ? addedTo.itemId
      : (
          await api.createItem({
            bomId,
            name: part.name.trim(),
            partNumber: part.partNumber.trim(),
            quantity: part.quantity,
            ...(plan.annualVolume != null ? { annualVolume: plan.annualVolume } : {}),
            ...(part.materialRead ? { material: part.materialRead } : {}),
            ...(part.grade ? { materialGrade: part.grade } : {}),
          })
        ).id;
    const measured =
      !own &&
      drawing !== undefined &&
      fromDrawing(part) &&
      api.keepDrawingReading !== undefined;
    if (
      (part.tolerances?.length ?? 0) > 0 ||
      part.generalTolerance ||
      part.holes.length > 0 ||
      part.unsure.length > 0 ||
      measured
    ) {
      const made = itemId;
      const kept = api.keepDrawingReading?.(made, {
        tolerances: part.tolerances ?? [],
        generalTolerance: part.generalTolerance ?? null,
        holes: part.holes,
        unsure: part.unsure,
        material: part.materialRead,
        shape: part.shape,
        dimensionCount: part.dimensionCount ?? null,
        weightG: part.weightG ?? null,
      });
      if (measured) await kept;
      else
        await kept?.catch(() => {
          say(
            'running',
            "The drawing's tolerances could not be kept with the part: enter them in its Tolerance Editor",
          );
        });
    }
    if (drawing || own || flat) {
      goOn();
      doing = 'attaching the files';
      say(
        'running',
        drawing && own
          ? 'Attaching the drawing and your 3D model'
          : own
            ? 'Attaching your 3D model'
            : flat
              ? 'Attaching the drawing and its flat pattern DXF'
              : 'Attaching the drawing',
      );
      const made = itemId;
      await patiently(
        () =>
          api.uploadFiles(made, {
            ...(drawing ? { file2d: drawing } : {}),
            ...(own ? { file3d: own } : {}),
            ...(flat ? { fileDxf: flat } : {}),
          }),
        wait,
      );
    }
    if (part.processGroup && !own && !measured)
      await api.setProcessGroup(itemId, part.processGroup).catch(() => undefined);
    if (!own && !measured) {
      const why =
        part.model !== undefined
          ? `Its 3D model (${part.model}) is not with this chat any more, so it has no cost. Add the file on the part's own page to cost it.`
          : NO_CAD_FILE;
      say('done', `Created without a cost. ${why}`);
      return { outcome: { file: part.file, itemId, costed: false, detail: why } };
    }
    const cost = costable(part);
    if (!cost.ok || !part.processGroup || !part.grade) {
      const why = cost.ok ? '' : cost.why;
      say('done', `Created without a cost. ${why}`);
      return { outcome: { file: part.file, itemId, costed: false, detail: why } };
    }
    goOn();
    doing = 'setting its process';
    const item = itemId,
      { grade, processGroup } = part;
    await api.setProcessGroup(item, processGroup);
    say('running', 'In the BOM: to be costed');
    const costing = async (): Promise<PartOutcome> => {
      try {
        goOn();
        doing = measured ? 'measuring the drawing' : 'analysing the model';
        say(
          'running',
          measured
            ? `Measuring the part from its drawing's sizes for ${processGroup}`
            : `Analysing your 3D model for ${processGroup}`,
        );
        let machined: { features: number; questions: number } | null = null;
        const sheetMetal = processGroup === SHEET_METAL;
        const readSheetMetal =
          measured && sheetMetal ? api.readSheetMetal?.bind(api) : undefined;
        const readMachining =
          measured && !sheetMetal ? api.readMachining?.bind(api) : undefined;
        let sheet: SheetMetalRead | null = null;
        if (readSheetMetal) {
          say('running', "Reading the drawing's flat blank, bends and inserts");
          sheet = await patiently(() => readSheetMetal(item), wait).catch(() => {
            say(
              'running',
              "The drawing's flat blank and bends could not be read: the part is measured from its overall size and holes",
            );
            return null;
          });
          goOn();
        }
        if (readMachining) {
          say('running', "Reading the drawing's pockets, slots and steps");
          machined = await patiently(() => readMachining(item), wait).catch(() => {
            say(
              'running',
              "The drawing's pockets, slots and steps could not be read: the part is measured from its form and holes",
            );
            return null;
          });
          goOn();
        }
        await analyseAndApply(
          item,
          requestFor(plan, part, grade, processGroup),
          api,
          wait,
          goOn,
          () => {
            doing = 'costing';
            say(
              'running',
              `Costing in ${placeSaid(plan.location, plan.region ? (plan.regionName ?? plan.region) : null)}`,
            );
          },
        );
        const source =
          part.earlier && own
            ? part.earlier.attach
              ? `Costed from your 3D model (${own.name}), added to ${part.earlier.name}: its cost from the drawing is replaced by the model's.`
              : `Costed from your 3D model (${own.name}) with the material and process of ${part.earlier.name}, drawn earlier in this chat.`
            : !own && sheet
              ? `Costed from ${drawing?.name ?? 'the drawing'} as sheet metal: ${sheetBlankSaid(sheet)}, and no 3D model is made.`
              : !own
                ? `Costed from ${drawing?.name ?? 'the drawing'}: its volume and surface area are worked out from the sizes it states${part.holes.length > 0 ? ', holes taken out' : ''}${machined && machined.features > 0 ? `, ${machined.features === 1 ? 'its machined feature' : `${machined.features} machined features`} taken out` : ''}, and no 3D model is made. Fillets, chamfers and any feature the drawing does not size are not in them: add the part's STEP file for a firmer cost.${machined && machined.questions > 0 ? ` ${machined.questions === 1 ? 'One question on the drawing is' : `${machined.questions} questions on the drawing are`} open: see the part's drawing reading.` : ''}`
                : `Costed from your 3D model (${own.name})${drawing ? `, with ${drawing.name} kept as its drawing` : ''}.`;
        const detail = part.sizeEstimated ? `${source}${ESTIMATED_SIZE}` : source;
        say('done', detail);
        return { file: part.file, itemId: item, costed: true, detail };
      } catch (error) {
        return ended(error);
      }
    };
    return { itemId: item, costing, stop: () => ended(new Stopped()) };
  } catch (error) {
    return { outcome: ended(error) };
  }
}

const ownModel = (part: PlanPart, files: ReadonlyMap<string, File>): File | undefined => {
  const file = part.model !== undefined ? files.get(part.model) : undefined;
  return file && file.size > 0 ? file : undefined;
};

const IMPORT_POLL_MS = 3000;
const IMPORT_WAIT_MS = 5 * 60_000;
const MOST_IMPORTED_SHOWN = 10;

const MOST_DRAWINGS_NAMED = 6;

function drawingsTold(result: {
  attachedDrawings?: { path: string }[];
  unattachedDrawings?: { path: string; reason: string }[];
}): { attached: number; detail: string } {
  const attached = result.attachedDrawings?.length ?? 0,
    left = result.unattachedDrawings ?? [];
  const kept =
    attached === 1
      ? 'Attached 1 drawing to its part.'
      : `Attached ${attached} drawings to their parts.`;
  if (left.length === 0)
    return {
      attached,
      detail: attached === 0 ? 'No drawing was attached to a part.' : kept,
    };
  const named = left
    .slice(0, MOST_DRAWINGS_NAMED)
    .map(
      (drawing) =>
        `${drawing.path.slice(drawing.path.lastIndexOf('/') + 1)} (${drawing.reason})`,
    )
    .join('; ');
  const why = `${named}${left.length > MOST_DRAWINGS_NAMED ? ` and ${left.length - MOST_DRAWINGS_NAMED} more` : ''}.`;
  if (attached === 0)
    return {
      attached,
      detail:
        left.length === 1
          ? `The drawing was not attached to a part: ${why}`
          : `None of the ${left.length} drawings was attached to a part: ${why}`,
    };
  return {
    attached,
    detail: `${kept} ${left.length === 1 ? '1 was not attached' : `${left.length} were not attached`}: ${why}`,
  };
}

interface Imported {
  parts: PartOutcome[];
  waits?: string;
}

const uploadIdOf = (upload: unknown): string | null => {
  const id = (upload as { id?: unknown } | null)?.id;
  return typeof id === 'string' && id !== '' ? id : null;
};

async function partsImported(
  file: string,
  uploadId: string | null,
  api: IntakeApi,
  say: (state: StepState, detail: string) => void,
  wait: (ms: number) => Promise<void>,
  stopped: () => boolean,
  mayWait = false,
): Promise<Imported> {
  const later = 'Import started: its parts appear in the BOM as it finishes.';
  if (!uploadId || !api.cadUpload) {
    say('done', later);
    return { parts: [] };
  }
  say('running', 'Importing: reading its parts');
  let created: string[] | null = null;
  for (let waited = 0; waited <= IMPORT_WAIT_MS && !stopped(); waited += IMPORT_POLL_MS) {
    const upload = await api.cadUpload(uploadId).catch(() => null);
    if (upload?.status === 'failed') {
      const why = upload.errorDetail ?? 'the file could not be read';
      if (mayWait && upload.errorCode === 'no_step_files') {
        say(
          'running',
          'It holds no 3D model. It is sent again after the other files, in case it holds the drawings of their parts',
        );
        return { parts: [], waits: why };
      }
      say('failed', `The import failed: ${why}`);
      return { parts: [] };
    }
    if (upload?.status === 'done' && upload.result?.drawingsOnly) {
      const told = drawingsTold(upload.result);
      say(told.attached > 0 ? 'done' : 'failed', told.detail);
      return { parts: [] };
    }
    if (upload?.status === 'done') {
      created = upload.createdItemIds;
      break;
    }
    await wait(IMPORT_POLL_MS);
  }
  if (created === null) {
    say('done', later);
    return { parts: [] };
  }
  if (created.length === 0) {
    say('done', 'Imported: no part was found in the file.');
    return { parts: [] };
  }
  const shown = created.slice(0, MOST_IMPORTED_SHOWN);
  const outcomes: PartOutcome[] = [];
  for (const [n, itemId] of shown.entries()) {
    if (stopped()) break;
    say(
      'running',
      shown.length === 1
        ? 'Analysing its 3D model'
        : `Analysing part ${n + 1} of ${shown.length}`,
    );
    let analysed = false;
    for (
      let attempt = 1;
      attempt <= ANALYSIS_TRIES && !analysed && !stopped();
      attempt++
    ) {
      const status = await patiently(() => api.analyse(itemId), wait).then(
        (answer) => answer.status,
        () => null,
      );
      analysed = status?.ready === true || (status != null && analysedEnough(status));
      if (!analysed && attempt < ANALYSIS_TRIES) await wait(6000);
    }
    outcomes.push({
      file,
      itemId,
      costed: false,
      detail: analysed
        ? 'Analysed from its own 3D model. Name its material in the chat (for example "Aluminium 6061") to cost it.'
        : 'Imported. Its analysis is still running: name its material in the chat to cost it once it is done.',
    });
  }
  const more = created.length - shown.length;
  say(
    'done',
    `Imported: ${created.length === 1 ? '1 part' : `${created.length} parts`}${more > 0 ? ` (the first ${shown.length} shown here, all ${created.length} in the BOM)` : ''}. ${created.length === 1 ? 'Name its material in the chat to cost it.' : 'Name their material in the chat to cost them.'}`,
  );
  return { parts: outcomes };
}

async function partsPlanned(
  file: string,
  uploadId: string,
  written: WrittenAssemblyPlan,
  plan: IntakePlan,
  bomId: string,
  api: IntakeApi,
  say: (state: StepState, detail: string) => void,
  wait: (ms: number) => Promise<void>,
  stopped: () => boolean,
): Promise<PartOutcome[]> {
  let placed: { id: string; definition: string | null }[] | null = null;
  let withoutModel = new Map<string, string>();
  for (let waited = 0; waited <= IMPORT_WAIT_MS && !stopped(); waited += IMPORT_POLL_MS) {
    const upload = await api.cadUpload?.(uploadId).catch(() => null);
    if (upload?.status === 'failed') {
      say(
        'failed',
        `The parts could not be put in the BOM: ${upload.errorDetail ?? 'the file could not be read'}`,
      );
      return [];
    }
    if (upload?.status === 'done') {
      placed =
        upload.result?.items ??
        upload.createdItemIds.map((id) => ({ id, definition: null }));
      withoutModel = new Map(
        (upload.result?.withoutModel ?? []).map((part) => [part.definition, part.reason]),
      );
      break;
    }
    await wait(IMPORT_POLL_MS);
  }
  if (placed === null) {
    say('done', 'Its parts are being put in the BOM and appear there as it finishes.');
    return [];
  }
  const own = placed.filter(
    (item): item is { id: string; definition: string } => item.definition !== null,
  );
  const outcomes: PartOutcome[] = [];
  let costed = 0,
    gone = 0;
  const showEvery = Math.max(SHOW_COSTS_EVERY, Math.ceil(own.length / SHOW_COSTS_TIMES));
  for (const [n, item] of own.entries()) {
    if (stopped()) break;
    const missing = withoutModel.get(item.definition);
    if (missing !== undefined) {
      outcomes.push({
        file,
        itemId: item.id,
        costed: false,
        detail: `Not costed: ${missing}`,
      });
      continue;
    }
    const chosen = planForPart(written, item.definition);
    say('running', `Costing part ${n + 1} of ${own.length} as ${chosen.processGroup}`);
    try {
      await api.setProcessGroup(item.id, chosen.processGroup);
      const request: ScenarioRequest = {
        location: plan.location,
        route: { mode: 'auto' },
        materialGrade: chosen.materialGrade,
        scenarioPatch: {
          ...moldingRoutePatch(chosen.processGroup, chosen.process),
          ...regionPatch(plan),
        },
        ...(plan.annualVolume != null ? { annualVolume: plan.annualVolume } : {}),
        ...(plan.productionLifeYears != null
          ? { productionLifeYears: plan.productionLifeYears }
          : {}),
        ...(plan.batchSize != null ? { batchSize: plan.batchSize } : {}),
      };
      await keepDecided(item.id, request, api);
      let ready = false;
      for (
        let attempt = 1;
        attempt <= ANALYSIS_TRIES && !ready && !stopped();
        attempt++
      ) {
        const answer = (await patiently(() => api.analyse(item.id), wait)).status;
        ready = answer.ready || analysedEnough(answer);
        if (!ready && attempt < ANALYSIS_TRIES) await wait(6000);
      }
      if (!ready) throw new Error('its analysis is not complete');
      await patiently(() => api.applyScenario(item.id, request), wait);
      costed++;
      outcomes.push({
        file,
        itemId: item.id,
        costed: true,
        detail: `Costed from its own 3D model as ${chosen.processGroup}, ${chosen.materialGrade}.`,
      });
      if (costed % showEvery === 0 && n + 1 < own.length) await showCosts(api, bomId);
    } catch (error) {
      if (removed(error)) gone++;
      else
        outcomes.push({
          file,
          itemId: item.id,
          costed: false,
          detail: `Not costed: ${messageOf(error)}`,
        });
    }
  }
  const left = own.length - gone;
  say(
    costed === left ? 'done' : 'failed',
    `${placed.length - gone} ${placed.length - gone === 1 ? 'item' : 'items'} in the BOM; ${costed} of ${left} ${left === 1 ? 'part' : 'parts'} costed${gone > 0 ? ` (${gone} removed from the BOM ${gone === 1 ? 'was' : 'were'} left out)` : ''}${stopped() && costed < own.length ? ' (stopped)' : ''}.`,
  );
  return outcomes;
}

const SHOW_COSTS_EVERY = 3;
const SHOW_COSTS_TIMES = 8;

const NAME_TRIES = 20;

function descriptionOf(plan: IntakePlan): string | undefined {
  const text = plan.projectDescription?.trim() ?? '';
  return text === '' ? undefined : text;
}

async function createProject(
  name: string,
  description: string | undefined,
  api: IntakeApi,
  onEvent: (event: IntakeEvent) => void,
): Promise<{ id: string }> {
  const key = 'project';
  onEvent({
    key,
    title: `Project "${name}"`,
    state: 'running',
    detail: 'Creating the project',
  });
  for (let n = 1; ; n++) {
    const named = n === 1 ? name : `${name} (${n})`;
    try {
      const made = await api.createProject(named, description);
      onEvent({
        key,
        title: `Project "${named}"`,
        state: 'done',
        detail: n === 1 ? 'Created' : `Created under this name: "${name}" is taken.`,
      });
      return made;
    } catch (error) {
      if ((error as { status?: unknown }).status === 409 && n < NAME_TRIES) continue;
      onEvent({
        key,
        title: `Project "${named}"`,
        state: 'failed',
        detail: messageOf(error),
      });
      throw error;
    }
  }
}

export async function beginIntake(
  plan: IntakePlan,
  api: IntakeApi,
  onEvent: (event: IntakeEvent) => void,
): Promise<Made> {
  const project = await createProject(
    plan.projectName.trim(),
    descriptionOf(plan),
    api,
    onEvent,
  );
  onEvent({
    key: 'bom',
    title: `BOM "${plan.bomName.trim()}"`,
    state: 'running',
    detail: 'Creating the BOM',
  });
  try {
    const bomId = (await api.createBom(project.id, plan.bomName.trim())).id;
    onEvent({
      key: 'bom',
      title: `BOM "${plan.bomName.trim()}"`,
      state: 'done',
      detail: 'Created',
    });
    return { projectId: project.id, bomId };
  } catch (error) {
    onEvent({
      key: 'bom',
      title: `BOM "${plan.bomName.trim()}"`,
      state: 'failed',
      detail: messageOf(error),
    });
    throw error;
  }
}

export async function runIntake(
  plan: IntakePlan,
  files: ReadonlyMap<string, File>,
  api: IntakeApi,
  onEvent: (event: IntakeEvent) => void,
  wait: (ms: number) => Promise<void> = (ms) =>
    new Promise((resolve) => {
      setTimeout(resolve, ms);
    }),
  stopped: () => boolean = () => false,
  made?: Made,
  placed?: (sofar: IntakeResult) => void,
): Promise<IntakeResult> {
  const step = async <T>(
    key: string,
    title: string,
    doing: string,
    work: () => Promise<T>,
  ): Promise<T> => {
    onEvent({ key, title, state: 'running', detail: doing });
    try {
      const made = await work();
      onEvent({ key, title, state: 'done', detail: 'Created' });
      return made;
    } catch (error) {
      onEvent({ key, title, state: 'failed', detail: messageOf(error) });
      throw error;
    }
  };
  const project = made
    ? { id: made.projectId }
    : await createProject(plan.projectName.trim(), descriptionOf(plan), api, onEvent);
  const bom = made
    ? { id: made.bomId }
    : await step('bom', `BOM "${plan.bomName.trim()}"`, 'Creating the BOM', () =>
        api.createBom(project.id, plan.bomName.trim()),
      );
  if (plan.annualVolume != null && api.setProjectVolume)
    await api.setProjectVolume(project.id, plan.annualVolume).catch(() => undefined);

  const job = jobOf(plan);
  const sofar = (parts: PartOutcome[]): IntakeResult => ({
    projectId: project.id,
    bomId: bom.id,
    parts,
    cadImported: 0,
    stopped: true,
    job,
  });
  placed?.(sofar([]));
  const inBom = await inTurn(plan.parts, stopped, (part) =>
    placePart(
      part,
      plan,
      bom.id,
      modelOnly(part) ? undefined : files.get(part.file),
      api,
      (state, detail) => {
        onEvent({ key: `part:${part.file}`, title: part.name.trim(), state, detail });
      },
      wait,
      stopped,
      ownModel(part, files),
      part.flatDxf !== undefined ? files.get(part.flatDxf) : undefined,
    ),
  );
  const waiting = (p: Placed | undefined, at: number): PartOutcome | null => {
    const part = plan.parts[at];
    if (!p || !part) return null;
    return 'outcome' in p
      ? p.outcome
      : {
          file: part.file,
          itemId: p.itemId,
          costed: false,
          detail: 'In the BOM, to be costed.',
        };
  };
  placed?.(sofar(inBom.flatMap((p, at) => waiting(p, at) ?? [])));
  const costed = await inTurn(
    inBom,
    () => false,
    (p) =>
      !p
        ? Promise.resolve(undefined)
        : 'outcome' in p
          ? Promise.resolve(p.outcome)
          : stopped()
            ? Promise.resolve(p.stop())
            : p.costing(),
  );
  const parts: PartOutcome[] = costed.filter(
    (outcome): outcome is PartOutcome => outcome !== undefined,
  );
  let cadImported = 0;
  const heldFiles: {
    name: string;
    file: File;
    say: (state: StepState, detail: string) => void;
    why: string;
  }[] = [];
  const partsInBom = () => parts.some((part) => part.itemId !== null);
  for (const [at, name] of plan.cadFiles.entries()) {
    const file = files.get(name);
    if (!file) continue;
    if (stopped()) break;
    const say = (state: StepState, detail: string) => {
      onEvent({ key: `cad:${name}`, title: name, state, detail });
    };
    const imported = made?.cad?.file === name ? made.cad.uploadId : null;
    const planned =
      plan.assembly?.file === name && plan.assembly.plan ? plan.assembly : null;
    if (planned?.plan && api.cadUpload && (imported !== null || api.approveCad)) {
      try {
        if (imported === null) {
          say('running', 'Putting its parts in the BOM');
          await api.approveCad?.(planned.uploadId, bom.id);
        }
        cadImported++;
        parts.push(
          ...(await partsPlanned(
            name,
            imported ?? planned.uploadId,
            planned.plan,
            plan,
            bom.id,
            api,
            say,
            wait,
            stopped,
          )),
        );
      } catch (error) {
        say('failed', messageOf(error));
      }
      continue;
    }
    try {
      if (imported === null) say('running', 'Sending to the CAD import');
      const uploadId = imported ?? uploadIdOf(await api.importCad(bom.id, file));
      cadImported++;
      const mayWait =
        /\.zip$/i.test(name) &&
        !partsInBom() &&
        plan.cadFiles.slice(at + 1).some((next) => files.has(next));
      const took = await partsImported(name, uploadId, api, say, wait, stopped, mayWait);
      parts.push(...took.parts);
      if (took.waits !== undefined) heldFiles.push({ name, file, say, why: took.waits });
    } catch (error) {
      say('failed', messageOf(error));
    }
  }
  for (const held of heldFiles) {
    if (stopped() || !partsInBom()) {
      held.say('failed', `The import failed: ${held.why}`);
      continue;
    }
    try {
      held.say('running', 'Sending again, now that the parts are in the BOM');
      parts.push(
        ...(
          await partsImported(
            held.name,
            uploadIdOf(await api.importCad(bom.id, held.file)),
            api,
            held.say,
            wait,
            stopped,
          )
        ).parts,
      );
    } catch (error) {
      held.say('failed', messageOf(error));
    }
  }
  if (parts.some((part) => part.costed)) await showCosts(api, bom.id);
  return {
    projectId: project.id,
    bomId: bom.id,
    parts,
    cadImported,
    ...(stopped() ? { stopped: true } : {}),
    job,
  };
}
