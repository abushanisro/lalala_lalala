import type { AssemblyReport, CadUploadDrawing } from '@/lib/api/cad-uploads';
import {
  NO_BRIEF,
  type AskReport,
  type DrawingReading,
  type DrawingSizeEstimate,
  type IntakeBrief,
  type IntakePick,
  type IntakePickRequest,
  type PartReadingForReview,
  type ProcessReview,
} from '@/lib/api/drawing-readings';
import type { StatedMaterialMatch } from '@/lib/api/hooks/useRawMaterials';
import type { PickedWork } from '@/lib/api/intake-plans';

import { assemblyContext, assemblyWords, drawingWords } from './assembly';
import {
  answeredFromList,
  answerForm,
  applyAnswer,
  LIVES,
  matchesNone,
  narrative,
  narrativePoints,
  needKey,
  nextNeed,
  questionFor,
  VOLUMES,
  withBrief,
  type Answer,
  type Entry,
} from './conversation';
import { intakeChats, intakeDraft, newEntryId as newId } from './draft';
import { onePack, zipsToJoin } from './one-pack';
import {
  addsToDrawn,
  fromDrawing,
  hasOwnCad,
  intakeFileKind,
  keepsApart,
  matchEarlier,
  matchModelled,
  namedAfter,
  modelOnlyParts,
  pairWithFlats,
  pairWithModels,
  planBlockers,
  planPart,
  processGroupFor,
  shapeSummary,
  sized,
  type EarlierPart,
  type IntakePlan,
  type Job,
  type PlanPart,
} from './plan';
import {
  answerPlanner,
  approvePlanner,
  planTurn,
  plannerFits,
  tellPlanner,
  type PlannerDeps,
} from './planner';
import {
  approvedFrom,
  approvedInWords,
  fromFile,
  planWithout,
  processName,
  processNamed,
  reviewFromReadings,
  withApproved,
  withFlatPatterns,
  withProcess,
  withoutRemoved,
} from './process-review';
import { NOWHERE, placeSaid, type StartIn } from './start-in';

import type { BuildState } from './draft';
import type { HeldPart, IntakeEvent, IntakeResult, Made, StepState } from './run';

export const DRAWINGS_READ_AT_ONCE = 2;

export interface HeldCad {
  id: string;
  status: string;
  errorDetail: string | null;
  result: { report: AssemblyReport } | null;
  createdItemIds?: string[];
  drawings?: CadUploadDrawing[];
}

export interface BuildDeps {
  read(
    file: File,
    note: string,
    onThought?: (text: string) => void,
    left?: AbortSignal,
  ): Promise<DrawingReading>;
  groups: readonly string[];
  locations: readonly string[];
  grades(processGroup: string): Promise<string[]>;
  matchMaterial(stated: string, processGroup: string): Promise<StatedMaterialMatch>;
  madeIn: string;
  startIn?: () => Promise<StartIn>;
  title: (said: string, about: string) => Promise<string>;
  planner?: PlannerDeps['turn'];
  webResearch?: boolean;
  brief(said: string, places: string[]): Promise<IntakeBrief>;
  pick(request: IntakePickRequest): Promise<IntakePick[]>;
  sizes?(
    drawing: File | { itemId: string },
    note: string,
  ): Promise<DrawingSizeEstimate[]>;
  processOptions?(
    note: string,
    known: string,
    files: File[],
    readings?: PartReadingForReview[],
  ): Promise<{ review: ProcessReview | null; lookups: string[]; notRead?: string[] }>;
  create(
    plan: IntakePlan,
    files: ReadonlyMap<string, File>,
    onEvent: (event: IntakeEvent) => void,
    stopped: () => boolean,
    made?: Made,
    placed?: (sofar: IntakeResult) => void,
  ): Promise<IntakeResult>;
  readPart?(itemId: string): Promise<HeldPart>;
  summarize?(question: string, picked: PickedWork[]): Promise<string>;
  begin?(plan: IntakePlan, onEvent: (event: IntakeEvent) => void): Promise<Made>;
  onePartStep?(file: File): Promise<boolean>;
  stepMaterial?(file: File): Promise<string | null>;
  earlierParts?(): Promise<EarlierPart[]>;
  pause?(ms: number): Promise<void>;
  holdCad?(file: File): Promise<HeldCad>;
  cadUpload?(uploadId: string): Promise<HeldCad>;
  readDrawings?(
    uploadId: string,
  ): Promise<{ drawings: CadUploadDrawing[]; note: string | null }>;
  importCad?(bomId: string, file: File): Promise<HeldCad>;
}

const messageOf = (error: unknown): string =>
  error instanceof Error && error.message ? error.message : 'The server did not answer.';

const push = (entry: Entry): void => {
  intakeDraft.setThread((thread) => [...thread, entry]);
};
const say = (text: string, points?: string): void => {
  push({
    kind: 'say',
    id: newId(),
    text,
    ...(points !== undefined && points !== text ? { points } : {}),
  });
};
export function sayOnce(text: string): void {
  const thread = intakeDraft.get().thread;
  const since = thread.slice(thread.map((entry) => entry.kind).lastIndexOf('user') + 1);
  if (!since.some((entry) => entry.kind === 'say' && entry.text === text)) say(text);
}
function step(key: string, title: string, state: StepState, detail: string): void {
  intakeDraft.setThread((thread) =>
    thread.some((e) => e.kind === 'step' && e.key === key)
      ? thread.map((e) =>
          e.kind === 'step' && e.key === key ? { ...e, title, state, detail } : e,
        )
      : [...thread, { kind: 'step', id: newId(), key, title, state, detail }],
  );
}
const MAX_THOUGHT_CHARS = 12_000;
const pendingThought = new Map<string, string>();
function thinkStep(key: string, text: string): void {
  const queued = pendingThought.has(key);
  pendingThought.set(key, (pendingThought.get(key) ?? '') + text);
  if (queued) return;
  setTimeout(() => {
    const more = pendingThought.get(key) ?? '';
    pendingThought.delete(key);
    intakeDraft.setThread((thread) =>
      thread.map((e) => {
        if (e.kind !== 'step' || e.key !== key) return e;
        const thought = (e.thought ?? '') + more;
        return {
          ...e,
          thought:
            thought.length > MAX_THOUGHT_CHARS
              ? `…${thought.slice(-MAX_THOUGHT_CHARS)}`
              : thought,
        };
      }),
    );
  }, 120);
}
const dropStep = (key: string): void => {
  intakeDraft.setThread((thread) =>
    thread.filter((e) => !(e.kind === 'step' && e.key === key)),
  );
};

let stops = 0;
let endReads: (() => void) | null = null;
let creating = false;

export function stopBuild(): void {
  const { working, stopping } = intakeDraft.get();
  if (!working || stopping) return;
  if (creating) {
    intakeDraft.setStopping(true);
    return;
  }
  stops++;
  endReads?.();
  intakeDraft.setThread((thread) =>
    thread.map((e) =>
      e.kind === 'step' && e.state === 'running'
        ? { ...e, state: 'failed', detail: 'Stopped' }
        : e,
    ),
  );
  leaveMade('Stopped. Nothing was created.');
  intakeDraft.setBuild(null);
  intakeDraft.setWorking(false);
}

function leaveMade(nothing: string, imported?: string): void {
  const made = intakeDraft.get().build?.made;
  if (!made?.cad) {
    say(nothing);
    return;
  }
  push({
    kind: 'result',
    id: newId(),
    result: {
      projectId: made.projectId,
      bomId: made.bomId,
      cadImported: 1,
      stopped: true,
      parts: [],
    },
  });
  say(
    imported ??
      `Stopped. The project and the parts of ${made.cad.file} stay in its BOM, with no cost.`,
  );
}

function nameChat(
  title: BuildDeps['title'],
  said: string,
  about: string,
): Promise<string | null> {
  const chat = intakeChats.openId();
  const listed = chat ? intakeChats.get().find((c) => c.id === chat) : undefined;
  if (listed?.named) return Promise.resolve(listed.title);
  return title(said, about)
    .then((name) => {
      if (chat) void intakeChats.rename(chat, name);
      return name.trim() || null;
    })
    .catch(() => null);
}
const NAME_WAIT_MS = 8000;

export async function startBuild(
  note: string,
  sent: File[],
  deps: BuildDeps,
  mode: 'build' | 'plan' = 'build',
  picked: readonly PickedWork[] = [],
  approved?: {
    review: ProcessReview;
    approved: (string | null)[];
    removed?: { review: ProcessReview; gone: boolean[] };
  },
): Promise<void> {
  const run = newId(),
    mine = stops;
  push({
    kind: 'user',
    id: run,
    text: note.trim(),
    files: sent,
    via: mode,
    ...(picked.length > 0 ? { picked: [...picked] } : {}),
  });
  intakeDraft.clearInputs();
  intakeDraft.setWorking(true);
  const packed = zipsToJoin(sent) ? await onePack(sent).catch(() => null) : null;
  if (stops !== mine) return;
  const files = packed
    ? [...sent.filter((file) => !packed.from.includes(file.name)), packed.file]
    : sent;
  if (packed)
    say(
      `${packed.from.join(' and ')} are read as one pack: each drawing is paired with the 3D model of its name, and what the drawings state goes into the questions.`,
    );
  const parts: PlanPart[] = [];
  const told: string[] = [];
  const reads: Record<string, DrawingReading['process']> = {};
  const drawingFiles = files.filter((f) => intakeFileKind(f.name) === 'drawing');
  const readings: (Promise<DrawingReading> | undefined)[] = [];
  const left = new AbortController();
  endReads = () => {
    left.abort();
  };
  let nextRead = 0;
  const startRead = (): void => {
    if (stops !== mine) return;
    const at = nextRead++;
    const file = drawingFiles[at];
    if (!file) return;
    const key = `read:${run}:${file.name}`;
    step(key, `Reading ${file.name}`, 'running', 'About a quarter of a minute');
    thinkStep(key, '');
    const reading = deps.read(
      file,
      note,
      (text) => {
        if (stops === mine) thinkStep(key, text);
      },
      left.signal,
    );
    readings[at] = reading;
    void reading.then(startRead, startRead);
  };
  for (let i = 0; i < DRAWINGS_READ_AT_ONCE; i++) startRead();
  for (const [at, file] of drawingFiles.entries()) {
    const key = `read:${run}:${file.name}`;
    try {
      const reading = await (readings[at] ?? Promise.reject(new Error('not read')));
      if (stops !== mine) return;
      step(key, `Reviewed ${file.name}`, 'done', '');
      told.push(narrative(reading, file.name));
      say(told.at(-1) ?? '', narrativePoints(reading, file.name));
      const part = planPart(file.name, reading, deps.groups);
      if (part) {
        parts.push(part);
        reads[file.name] = reading.process;
      }
    } catch (error) {
      if (stops !== mine) return;
      step(key, `Could not read ${file.name}`, 'failed', messageOf(error));
    }
  }
  let cadFiles = files.filter((f) => intakeFileKind(f.name) === 'cad').map((f) => f.name);
  if (parts.length > 0 && cadFiles.length > 0 && deps.onePartStep) {
    const single = new Set<string>();
    for (const file of files.filter((f) => /\.(step|stp)$/i.test(f.name))) {
      if (await deps.onePartStep(file).catch(() => false)) single.add(file.name);
      if (stops !== mine) return;
    }
    const paired = pairWithModels(parts, cadFiles, (name) => single.has(name));
    for (const part of paired.parts.filter((p) => p.model !== undefined)) {
      say(
        `${part.model ?? ''} is the 3D model of ${part.name}: the part is analysed and costed from it, and ${part.file} is kept with it as its drawing.`,
      );
    }
    parts.splice(0, parts.length, ...paired.parts);
    const alone = modelOnlyParts(paired.cadFiles, (name) => single.has(name));
    for (const part of alone.parts)
      say(
        `${part.file} has no drawing of its own: it is a part of its own, ${part.name}, analysed and costed from its 3D model.`,
      );
    parts.push(...alone.parts);
    cadFiles = alone.cadFiles;
    for (const [at, part] of parts.entries()) {
      const model = deps.stepMaterial
        ? files.find((f) => f.name === (part.model ?? part.file) && single.has(f.name))
        : undefined;
      const stated = model ? await deps.stepMaterial?.(model).catch(() => null) : null;
      if (stops !== mine) return;
      if (!stated) continue;
      if (!part.materialRead) {
        parts[at] = { ...part, materialRead: stated };
        say(`The 3D model of ${part.name} states its material: ${stated}.`);
      } else if (!sameMaterialText(part.materialRead, stated)) {
        say(
          `The drawing of ${part.name} says "${part.materialRead}" and its 3D model says "${stated}". The drawing's is used: say so if the model's is the right one.`,
        );
      }
    }
  }
  const flatFiles = files
    .filter((f) => intakeFileKind(f.name) === 'flat')
    .map((f) => f.name);
  if (flatFiles.length > 0) {
    const flats = pairWithFlats(parts, flatFiles, deps.groups);
    parts.splice(0, parts.length, ...flats.parts);
    for (const part of flats.parts.filter((p) => p.flatDxf !== undefined))
      say(
        `${part.flatDxf ?? ''} is the flat pattern of ${part.name}: its blank, holes, cut length and bend lines are read from it, and its material and thickness from ${part.file}.`,
      );
    for (const name of flats.flatFiles)
      say(
        `${name} has no drawing with it: a flat pattern DXF states no material or thickness, so it is not costed alone. Add the part's PDF drawing with it (the same name or part number).`,
      );
  }
  let earlier: { parts: EarlierPart[]; attach: boolean } | null = null;
  if (parts.some((part) => !hasOwnCad(part)) && deps.earlierParts && !keepsApart(note)) {
    const before = await deps.earlierParts().catch((): EarlierPart[] => []);
    if (stops !== mine) return;
    const matched = matchModelled(parts, before);
    const added = matched.filter((part) => part.inBom?.addDrawing);
    if (added.length > 0) {
      parts.splice(0, parts.length, ...matched);
      earlier = {
        parts: before.filter((was) =>
          added.some((part) => part.inBom?.itemId === was.itemId),
        ),
        attach: true,
      };
      for (const part of added) {
        const other =
          part.materialRead &&
          part.grade &&
          !sameMaterialText(part.materialRead, part.grade)
            ? ` The drawing writes its material as "${part.materialRead}"; it stays costed with ${part.grade}: say so if the material is another.`
            : '';
        say(
          `${part.file} is the drawing of ${part.name}, which this chat made from its 3D model: it is added to that part, and the part is costed again from its 3D model.${other} To make it a part of its own instead, send it again with "as a separate part".`,
        );
      }
    }
  }
  if (
    parts.length === 0 &&
    cadFiles.length > 0 &&
    deps.onePartStep &&
    deps.earlierParts
  ) {
    const before = await deps.earlierParts().catch((): EarlierPart[] => []);
    if (stops !== mine) return;
    if (before.length > 0) {
      const single = new Set<string>();
      for (const file of files.filter((f) => /\.(step|stp)$/i.test(f.name))) {
        if (await deps.onePartStep(file).catch(() => false)) single.add(file.name);
        if (stops !== mine) return;
      }
      const alone = modelOnlyParts(cadFiles, (name) => single.has(name));
      if (alone.parts.length > 0) {
        earlier = { parts: before, attach: addsToDrawn(note) };
        const matched = matchEarlier(alone.parts, before, earlier.attach);
        parts.push(...matched);
        cadFiles = alone.cadFiles;
        sayEarlier(matched, earlier.attach);
      }
    }
  }
  const naming = nameChat(
    deps.title,
    note.trim(),
    told.length > 0 ? told.join(' ') : files.map((f) => f.name).join(', '),
  );
  if (parts.length === 0 && cadFiles.length === 0) {
    say('Nothing here can be made into a part, so nothing was created.');
    intakeDraft.setWorking(false);
    return;
  }
  const measured = parts.filter((part) => fromDrawing(part));
  if (measured.length > 0) {
    say(
      `${measured.length === 1 ? `${measured[0]?.name ?? 'The part'} has` : `${measured.length} parts have`} no CAD file, so ${measured.length === 1 ? 'it is' : 'they are'} costed from the drawing: the volume and surface area are worked out from the sizes and holes it states, and the mass from the material's density. No 3D model is made. The pockets, slots and steps the drawing sizes are taken out; fillets, chamfers and anything it does not size are not: add the STEP file for a firmer cost.`,
    );
  }
  const drawn = parts.filter((part) => !sized(part));
  if (drawn.length === 1) {
    say(
      `${drawn[0]?.name ?? 'The part'} has no CAD file and its drawing does not settle its overall size. Its likely size is worked out from the dimensions the drawing does state and offered below: take it, or type the right one. It is then costed from the drawing like a part whose drawing states its size.`,
    );
  } else if (drawn.length > 1) {
    say(
      `${drawn.length} parts have no CAD file and drawings that do not settle their overall size (${drawn.map((part) => part.name).join(', ')}), so the likely size of each is worked out from its drawing and offered below: take it, or type the right one. Each is then costed from its drawing.`,
    );
  }
  let cad: BuildState['cad'];
  const cadFile =
    parts.length === 0 && cadFiles.length === 1
      ? files.find((f) => f.name === cadFiles[0])
      : undefined;
  if (mode === 'plan' && deps.planner !== undefined && cadFile) {
    cad = await readCad(cadFile, deps, run);
    if (stops !== mine) return;
  }
  const projectName = parts[0]?.name ?? files[0]?.name.replace(/\.[^.]+$/, '') ?? '';
  const start = deps.startIn
    ? await deps.startIn().catch((): StartIn => NOWHERE)
    : NOWHERE;
  if (stops !== mine) return;
  const startPlace = {
    location: start.location,
    ...(start.region ? { region: start.region, regionName: start.regionName } : {}),
  };
  const projectDescription = note.trim();
  let made: Made | undefined;
  if (
    mode === 'build' &&
    deps.planner !== undefined &&
    cadFile &&
    deps.begin &&
    deps.importCad &&
    deps.cadUpload
  ) {
    const first = await importFirst(
      cadFile,
      deps,
      run,
      mine,
      {
        projectName,
        ...(projectDescription ? { projectDescription } : {}),
        bomName: 'Imported parts',
        ...startPlace,
        annualVolume: null,
        productionLifeYears: null,
        batchSize: null,
        parts: [],
        cadFiles,
      },
      naming,
    );
    if (stops !== mine || first === 'ended') return;
    if (first) ({ cad, made } = first);
  }
  let stated: IntakeBrief = NO_BRIEF;
  if ((parts.length > 0 || cad) && note.trim() !== '') {
    const key = `brief:${run}`;
    step(key, 'Reading what you wrote', 'running', '');
    stated = await deps
      .brief(note.trim(), [...deps.locations])
      .catch((): IntakeBrief => NO_BRIEF);
    if (stops !== mine) return;
    dropStep(key);
  }
  const called = await Promise.race([
    naming,
    new Promise<null>((resolve) => {
      setTimeout(() => {
        resolve(null);
      }, NAME_WAIT_MS);
    }),
  ]);
  if (stops !== mine) return;
  const { plan: stated_, taken } = withBrief(
    namedAfter(
      {
        projectName,
        ...(projectDescription ? { projectDescription } : {}),
        bomName: parts.length > 0 ? 'Parts from drawings' : 'Imported parts',
        ...startPlace,
        annualVolume: null,
        productionLifeYears: null,
        batchSize: null,
        parts,
        cadFiles,
        ...(cad && cadFile
          ? { assembly: { file: cadFile.name, uploadId: cad.uploadId, plan: null } }
          : {}),
      },
      called,
    ),
    stated,
    deps.locations,
    deps.groups,
  );
  const placed = earlier ? asBefore(stated_, earlier.parts, stated) : stated_;
  const briefed =
    placed.location === start.location
      ? placed
      : (({ region: _region, regionName: _regionName, ...rest }) => rest)(placed);
  if (taken.length > 0 && !approved) say(`From what you wrote: ${taken.join(', ')}.`);
  if (
    start.location !== '' &&
    briefed.location === start.location &&
    (parts.length > 0 || cad) &&
    !approved
  ) {
    say(
      `Costing in ${placeSaid(start.location, start.regionName)}${start.currency ? `, in ${start.currency}` : ''}. Tell me if the parts are made somewhere else.`,
    );
  }
  const wanted = approved?.removed
    ? planWithout(briefed, approved.removed.review, approved.removed.gone)
    : briefed;
  const plan = approved
    ? withApproved(wanted, approved.review, approved.approved).plan
    : wanted;
  const asDrawn =
    earlier !== null &&
    plan.parts.filter(sized).every((part) => part.earlier !== undefined);
  const planned =
    deps.planner !== undefined &&
    (mode === 'plan'
      ? plannerFits(plan) || cad !== undefined
      : made !== undefined && cad !== undefined);
  intakeDraft.setBuild({
    plan,
    files,
    reads,
    closed: [],
    stated,
    ...(mode === 'plan' ? { review: 'asking' as const } : {}),
    ...(planned ? { planner: { searchesUsed: 0, sources: [] } } : {}),
    ...(cad ? { cad } : {}),
    ...(made ? { made } : {}),
    ...(approved || asDrawn ? { reviewed: true as const } : {}),
  });
  if (planned) {
    if (made)
      say(
        'Now the questions a cost needs. Each has a recommended answer; every part is costed as soon as they are answered.',
      );
    await planTurn(plannerDeps(deps));
    await carryOut(deps);
    return;
  }
  await advance(deps);
}

const MOST_MODELS_NAMED = 6;
const MOST_QUESTION_LETTERS = 2000;

function sayEarlier(parts: readonly PlanPart[], attach: boolean): void {
  const matched = parts.filter((part) => part.earlier !== undefined),
    left = parts.filter((part) => part.earlier === undefined);
  if (matched.length > 0) {
    const pairs = matched
      .slice(0, MOST_MODELS_NAMED)
      .map((part) => `${part.file} is ${part.earlier?.name ?? ''}`);
    const more =
      matched.length > MOST_MODELS_NAMED
        ? `, and ${matched.length - MOST_MODELS_NAMED} more`
        : '';
    say(
      `${matched.length === parts.length ? (parts.length === 1 ? 'The 3D model is' : `All ${parts.length} 3D models are`) : `${matched.length} of the ${parts.length} 3D models are`} of parts drawn earlier in this chat (${pairs.join('; ')}${more}): each is costed from its model with its drawn part's material and process, place and quantities.`,
    );
    say(
      attach
        ? 'Each is added to its drawn part as its 3D model, and the part is costed again from the model: its cost from the drawing is replaced.'
        : `They are added to this chat's BOM as parts of their own, so the costs from the drawings stay as they are. To add each model to its drawn part instead, say "add these 3D models to the 2D parts" with the files.`,
    );
  }
  if (left.length > 0) {
    say(
      `${left.map((part) => part.file).join(', ')} ${left.length === 1 ? 'is of no part' : 'are of no part'} drawn in this chat: ${left.length === 1 ? 'it is a part of its own, and its' : 'each is a part of its own, and its'} process and material are asked.`,
    );
  }
}

function asBefore(
  plan: IntakePlan,
  before: readonly EarlierPart[],
  stated: IntakeBrief,
): IntakePlan {
  const first = <T>(pick: (part: EarlierPart) => T | null): T | null =>
    before.map(pick).find((value): value is T => value != null) ?? null;
  const location = stated.location
    ? plan.location
    : (first((part) => part.location) ?? plan.location);
  return {
    ...plan,
    location,
    annualVolume:
      stated.annualVolume ?? first((part) => part.annualVolume) ?? plan.annualVolume,
    productionLifeYears:
      stated.productionLifeYears ??
      first((part) => part.productionLifeYears) ??
      plan.productionLifeYears ??
      null,
  };
}

async function readPackDrawings(
  held: HeldCad,
  deps: BuildDeps,
  run: number,
  stopped: () => boolean,
): Promise<CadUploadDrawing[]> {
  const drawings = held.drawings ?? [];
  const kept = drawings.filter((drawing) => drawing.attached).length;
  if (kept === 0 || !deps.readDrawings) return drawings;
  const key = `drawings:${run}:${held.id}`,
    what = `${kept} ${kept === 1 ? 'drawing' : 'drawings'} of the pack`;
  step(
    key,
    `Reading ${what}`,
    'running',
    'What each states of its part: material, finish, weight',
  );
  try {
    const read = await deps.readDrawings(held.id);
    if (stopped()) return drawings;
    const stating = read.drawings.filter((drawing) => drawing.states).length;
    const failed = read.drawings.filter((drawing) => drawing.readError).length;
    const detail = [
      `${stating} of ${kept} ${stating === 1 ? 'states' : 'state'} something of ${stating === 1 ? 'its part' : 'their parts'}`,
      ...(failed > 0 ? [`${failed} could not be read`] : []),
      ...(read.note ? [read.note] : []),
    ].join('. ');
    step(
      key,
      `Read ${what}`,
      stating === 0 && (failed > 0 || read.note) ? 'failed' : 'done',
      detail,
    );
    return read.drawings;
  } catch (error) {
    if (!stopped())
      step(
        key,
        `Could not read ${what}`,
        'failed',
        `${messageOf(error)} The pack is planned from its parts.`,
      );
    return drawings;
  }
}

const CAD_READ_WAIT_MS = 6 * 60_000;
const CAD_READ_POLL_MS = 3_000;

async function readCad(
  file: File,
  deps: BuildDeps,
  run: number,
  bomId?: string,
  onStarted?: (uploadId: string) => void,
): Promise<BuildState['cad']> {
  const send =
    bomId === undefined
      ? deps.holdCad?.bind(deps)
      : (cad: File) =>
          deps.importCad?.(bomId, cad) ??
          Promise.reject(new Error('This page cannot import a CAD file.'));
  if (!send || !deps.cadUpload) return undefined;
  const ask: (uploadId: string) => Promise<HeldCad> = deps.cadUpload.bind(deps);
  const importing = bomId !== undefined,
    ended = importing ? 'done' : 'analysed';
  const mine = stops;
  const key = `cad:${run}:${file.name}`;
  const pause = (ms: number): Promise<void> =>
    deps.pause
      ? deps.pause(ms)
      : new Promise<void>((resolve) => {
          setTimeout(resolve, ms);
        });
  const doing = importing ? `Importing ${file.name}` : `Reading ${file.name}`;
  step(
    key,
    doing,
    'running',
    importing
      ? 'Reading its parts from the CAD'
      : 'Its parts, their quantities and true sizes, from the CAD',
  );
  try {
    let held: HeldCad = await send(file);
    onStarted?.(held.id);
    for (
      const until = Date.now() + CAD_READ_WAIT_MS;
      held.status !== ended && held.status !== 'failed';
    ) {
      if (Date.now() > until) {
        step(
          key,
          importing ? `Still importing ${file.name}` : `Still reading ${file.name}`,
          'failed',
          importing
            ? 'Its parts appear in the BOM as it finishes.'
            : 'It is imported as it is when you create the project.',
        );
        return undefined;
      }
      await pause(CAD_READ_POLL_MS);
      if (stops !== mine) return undefined;
      const was: HeldCad = held;
      held = await ask(was.id).catch(() => was);
      const inBom = held.createdItemIds?.length ?? 0;
      if (importing && inBom > 0 && held.status !== ended)
        step(
          key,
          doing,
          'running',
          `${inBom} ${inBom === 1 ? 'item' : 'items'} in the BOM so far`,
        );
    }
    if (stops !== mine) return undefined;
    if (held.status === 'failed' || !held.result) {
      step(
        key,
        importing ? `Could not import ${file.name}` : `Could not read ${file.name}`,
        'failed',
        held.errorDetail ?? 'The file could not be read.',
      );
      return undefined;
    }
    const drawings = await readPackDrawings(held, deps, run, () => stops !== mine);
    if (stops !== mine) return undefined;
    const context = assemblyContext(file.name, held.result.report, drawings);
    step(
      key,
      importing ? `Imported ${file.name}` : `Read ${file.name}`,
      'done',
      `${context.partsTotal} distinct ${context.partsTotal === 1 ? 'part' : 'parts'}${importing ? ', each with its 3D model, in the BOM beside this chat' : ''}`,
    );
    say(assemblyWords(context));
    for (const part of context.parts) {
      const stated = drawingWords(part);
      if (stated) say(stated);
    }
    return { uploadId: held.id, context };
  } catch (error) {
    if (stops !== mine) return undefined;
    step(
      key,
      importing ? `Could not import ${file.name}` : `Could not read ${file.name}`,
      'failed',
      messageOf(error),
    );
    return undefined;
  }
}

async function importFirst(
  file: File,
  deps: BuildDeps,
  run: number,
  mine: number,
  plan: IntakePlan,
  naming: Promise<string | null>,
): Promise<{ made: Made; cad: NonNullable<BuildState['cad']> } | null | 'ended'> {
  if (!deps.begin) return null;
  const called = await Promise.race([
    naming,
    new Promise<null>((resolve) => {
      setTimeout(() => {
        resolve(null);
      }, NAME_WAIT_MS);
    }),
  ]);
  if (stops !== mine) return 'ended';
  let made: Made;
  creating = true;
  try {
    made = await deps.begin(namedAfter(plan, called), (event) => {
      step(`make:${run}:${event.key}`, event.title, event.state, event.detail);
    });
  } catch {
    return null;
  } finally {
    creating = false;
  }
  const ends = (why?: string): 'ended' => {
    if (made.cad) leaveMade('', why);
    else say(why ?? 'Stopped. The project and its BOM were created and are empty.');
    intakeDraft.setBuild(null);
    intakeDraft.setStopping(false);
    intakeDraft.setWorking(false);
    return 'ended';
  };
  const hold = (now: Made): void => {
    intakeDraft.setBuild({ plan, files: [file], reads: {}, closed: [], made: now });
  };
  hold(made);
  if (intakeDraft.get().stopping) return ends();
  const cad = await readCad(file, deps, run, made.bomId, (uploadId) => {
    made = { ...made, cad: { file: file.name, uploadId } };
    hold(made);
  });
  if (stops !== mine) return 'ended';
  if (!cad)
    return ends(
      `Nothing was costed: the questions for a cost need the parts of ${file.name}, and they are not all in the BOM. The project and its BOM stay as they are.`,
    );
  return { made, cad };
}

async function carryOut(deps: BuildDeps): Promise<void> {
  const { build, working } = intakeDraft.get();
  if (
    !build?.made?.cad ||
    build.review !== undefined ||
    working ||
    !build.plan.assembly?.plan
  )
    return;
  say(
    'The plan is written. Each part is now costed with it: its cost appears in the BOM beside this chat as it is done.',
  );
  await create(deps);
}

function plannerDeps(deps: BuildDeps): PlannerDeps {
  if (!deps.planner) throw new Error('This page has no planner.');
  return {
    turn: deps.planner,
    groups: deps.groups,
    locations: deps.locations,
    webResearch: deps.webResearch !== false,
  };
}

export async function tellPlan(text: string, deps: BuildDeps): Promise<void> {
  if (!deps.planner) return;
  await tellPlanner(text, plannerDeps(deps));
  await carryOut(deps);
}

export async function createPlanned(deps: BuildDeps): Promise<void> {
  const { build, working } = intakeDraft.get();
  if (build?.review !== 'ready' || working) return;
  intakeDraft.setBuild({ ...build, review: 'asking' });
  await create(deps);
}

export function processSaid(
  build: Pick<BuildState, 'plan' | 'stated'>,
  groups: readonly string[],
): boolean {
  const said = build.stated?.process
    ? processGroupFor(build.stated.process, groups)
    : null;
  const parts = build.plan.parts.filter(sized);
  return (
    said !== null && parts.length > 0 && parts.every((part) => part.processGroup === said)
  );
}

async function reviewProcesses(deps: BuildDeps, build: BuildState): Promise<boolean> {
  const parts = build.plan.parts.filter(
    (part) => sized(part) && part.earlier === undefined && part.inBom === undefined,
  );
  if (!deps.processOptions || parts.length === 0) return false;
  const run = newId(),
    key = `review:${run}`,
    mine = stops;
  const names = new Set(
    parts.flatMap((part) => [part.file, ...(part.model ? [part.model] : [])]),
  );
  step(
    key,
    parts.length === 1
      ? `Understanding ${parts[0]?.name ?? 'the part'} and how it could be made`
      : `Understanding ${parts.length} parts and how they could be made`,
    'running',
    "The drawings and the 3D models are read, each process is checked against what the drawing asks (the capability tables), and the web is searched where a part's kind is not plain",
  );
  const note =
    intakeDraft
      .get()
      .thread.filter((e) => e.kind === 'user')
      .at(-1)?.text ?? '';
  const known = parts
    .map((part) =>
      [
        `${[part.file, ...(part.model && part.model !== part.file ? [part.model] : [])].join(' + ')}: ${part.name}.`,
        `Material on the drawing: ${part.materialRead ?? 'none stated'}.`,
        ...(part.shape
          ? [`Size the drawing states: ${shapeSummary(part.shape, part.holes)}.`]
          : []),
        ...(build.reads[part.file]?.reason
          ? [`The reader saw: ${build.reads[part.file]?.reason ?? ''}`]
          : []),
        ...(part.flatDxf
          ? [
              `The person gave its flat pattern DXF (${part.flatDxf}): it is cut and bent from sheet.`,
            ]
          : []),
      ].join(' '),
    )
    .join('\n');
  const readings: PartReadingForReview[] = parts
    .filter(
      (part) =>
        part.materialRead !== null ||
        part.shape !== null ||
        part.holes.length > 0 ||
        (part.tolerances ?? []).length > 0,
    )
    .map((part) => ({
      ref: part.file,
      reading: {
        material: part.materialRead,
        shape: part.shape,
        holes: part.holes,
        tolerances: part.tolerances ?? [],
        generalTolerance: part.generalTolerance ?? null,
        unsure: part.unsure,
      },
    }));
  try {
    const got = await deps.processOptions(
      note,
      known,
      build.files.filter((file) => names.has(file.name)),
      readings,
    );
    if (stops !== mine) return true;
    if (got.review) dfmSteps(run, got.review);
    got.lookups.forEach((looked, i) => {
      step(`looked:${run}:${i}`, `Looked up ${looked}`, 'done', '');
    });
    (got.notRead ?? []).forEach((line, i) => {
      step(`notread:${run}:${i}`, `Could not read ${line}`, 'failed', '');
    });
    if (!got.review) return fromReadings('The AI gave no suggestion.');
    dropStep(key);
    push({
      kind: 'processes',
      id: newId(),
      review: withFlatPatterns(got.review, parts, deps.groups),
      from: 'build',
    });
    intakeDraft.setWorking(false);
    return true;
  } catch (error) {
    if (stops !== mine) return true;
    return fromReadings(messageOf(error));
  }

  function fromReadings(why: string): boolean {
    const read = reviewFromReadings(parts, deps.groups);
    const review = read ? withFlatPatterns(read, parts, deps.groups) : null;
    if (!review) {
      dropStep(key);
      return false;
    }
    step(
      key,
      'Processes suggested without the AI',
      'done',
      `${why} Each part is offered the common processes, the one its drawing was read as first: choose the one it is made by and approve.`,
    );
    push({ kind: 'processes', id: newId(), review, from: 'build' });
    intakeDraft.setWorking(false);
    return true;
  }
}

function dfmSteps(run: number, review: ProcessReview): void {
  const options = review.suggestions.flatMap((s) =>
    s.options.flatMap((o) =>
      o.dfm ? [{ part: s.part, first: s.options[0] === o, option: o, dfm: o.dfm }] : [],
    ),
  );
  if (options.length === 0) return;
  const critical = options.filter((o) => o.dfm.critical > 0).length,
    major = options.filter((o) => o.dfm.critical === 0 && o.dfm.major > 0).length;
  const detail =
    critical + major === 0
      ? `No process suggested falls short of what the drawing asks (${options.length} checked)`
      : [
          critical > 0
            ? `${critical} of ${options.length} process${options.length === 1 ? '' : 'es'} cannot hold a requirement of the drawing`
            : '',
          major > 0 ? `${major} need${major === 1 ? 's' : ''} an operation more` : '',
        ]
          .filter(Boolean)
          .join('; ');
  const key = `dfm:${run}`;
  step(key, 'Checked each process against the drawing', 'done', detail);
  const thought = options
    .filter((x) => x.dfm.issues.length > 0)
    .map(
      (o) =>
        `${o.part}, ${processName(o.option.processGroup)}${o.first ? ' (recommended)' : ''}: ${o.dfm.issues.map((issue) => `${issue.severity}: ${issue.title}`).join('; ')}`,
    )
    .join('\n');
  if (thought)
    intakeDraft.setThread((thread) =>
      thread.map((e) => (e.kind === 'step' && e.key === key ? { ...e, thought } : e)),
    );
}

export async function approveProcesses(
  entryId: number,
  picked: readonly (string | null)[],
  deps: BuildDeps,
  typed: readonly (string | null)[] = [],
  removed: readonly boolean[] = [],
): Promise<string | null> {
  const { thread, working, build: open } = intakeDraft.get();
  const at = thread.findIndex(
    (e) => e.kind === 'processes' && e.id === entryId && !e.approved,
  );
  const shown = thread[at];
  if (shown?.kind !== 'processes') return null;
  if (working)
    return 'Something is under way in this chat. Wait for it, or stop it first.';
  const gone = shown.review.suggestions.map(
    (_, i) => shown.from !== 'planner' && removed[i] === true,
  );
  if (gone.length > 0 && gone.every(Boolean))
    return 'Every part is removed from this list. Put back the ones to cost, or stop.';
  const kept = <T>(values: readonly T[]): T[] =>
    values.filter((_, i) => gone[i] !== true);
  const without = withoutRemoved(shown.review, gone);
  const asked =
    shown.from === 'ask'
      ? thread
          .slice(0, at)
          .reverse()
          .find((e) => e.kind === 'user' && e.via === 'ask')
      : undefined;
  const files = asked?.kind === 'user' ? asked.files.filter((file) => file.size > 0) : [];
  if (shown.from === 'ask') {
    if (open) return 'Something is under way in this chat. Finish it or stop it first.';
    if (files.length === 0)
      return 'The files of these parts are not in this chat any more. Add them again and send them in Build.';
    const inPack = shown.review.suggestions.find(
      (part, i) => gone[i] === true && !files.some((file) => fromFile(part, file.name)),
    );
    if (inPack)
      return `${inPack.part} cannot be left out here: it came in a file that holds other parts too. Approve, then remove it in the list of parts beside the chat.`;
  }
  const read = await typedProcesses(without.review, kept(picked), kept(typed), deps);
  if (typeof read === 'string') return read;
  const entry = { ...shown, review: read.review },
    chosen = read.chosen;
  if (read.review !== shown.review) {
    intakeDraft.setThread((entries) =>
      entries.map((e) =>
        e.kind === 'processes' && e.id === entryId
          ? {
              ...e,
              review: read.review,
              ...(without.names.length > 0 ? { removed: without.names } : {}),
            }
          : e,
      ),
    );
  }
  const build =
    open && shown.from === 'build' && without.names.length > 0
      ? { ...open, plan: planWithout(open.plan, shown.review, gone) }
      : open;
  if (entry.from === 'planner') {
    if (!deps.planner || !build?.planner)
      return 'This plan is no longer open. Send the files again to plan them.';
    await approvePlanner(entryId, chosen, plannerDeps(deps));
    await carryOut(deps);
    return null;
  }
  const approved = approvedFrom(entry.review, chosen);
  const mark = (): void => {
    intakeDraft.setThread((entries) =>
      entries.map((e) =>
        e.kind === 'processes' && e.id === entryId ? { ...e, approved } : e,
      ),
    );
  };
  if (entry.from === 'ask') {
    mark();
    await startBuild(approvedInWords(entry.review, approved), files, deps, 'build', [], {
      review: entry.review,
      approved,
      ...(without.names.length > 0 ? { removed: { review: shown.review, gone } } : {}),
    });
    return null;
  }
  if (!build) return 'This build is no longer open. Send the files again to build them.';
  const { plan, left } = withApproved(build.plan, entry.review, approved);
  mark();
  intakeDraft.setBuild({
    ...build,
    plan,
    closed: [
      ...build.closed,
      ...left.map((part) => needKey({ kind: 'process', part: part.file })),
    ],
  });
  for (const part of left)
    say(
      `${part.name} is created without a cost: none of the processes that could make it is costed in this installation.`,
    );
  if (without.names.length > 0)
    say(
      `Left out, as you removed ${without.names.length === 1 ? 'it' : 'them'}: ${without.names.join(', ')}. ${without.names.length === 1 ? 'It is' : 'They are'} not costed now.`,
    );
  intakeDraft.setWorking(true);
  await advance(deps);
  return null;
}

async function typedProcesses(
  review: ProcessReview,
  chosen: readonly (string | null)[],
  typed: readonly (string | null)[],
  deps: BuildDeps,
): Promise<{ review: ProcessReview; chosen: (string | null)[] } | string> {
  let now = review;
  const taken = [...chosen];
  for (const [at, suggestion] of review.suggestions.entries()) {
    const said = typed[at]?.trim() ?? '';
    if (said === '') continue;
    let group = processNamed(said, deps.groups);
    if (group === null) {
      const meant = await deps
        .pick({
          purpose: 'answer',
          question: `Which process is ${suggestion.part} made by?`,
          said,
          choices: [...deps.groups],
        })
        .catch((): IntakePick[] => []);
      const named = meant
        .map((pick) => pick.choice)
        .filter((choice) => deps.groups.includes(choice));
      if (named.length > 1)
        return `"${said}" could be ${named.slice(0, 4).join(' or ')} for ${suggestion.part}: type the one you mean.`;
      group = named[0] ?? null;
    }
    if (group === null)
      return `"${said}" is not a process that is costed here, for ${suggestion.part}. The processes costed here: ${deps.groups.join(', ')}.`;
    now = withProcess(now, at, group);
    taken[at] = group;
  }
  return { review: now, chosen: taken };
}

async function advance(deps: BuildDeps): Promise<void> {
  const mine = stops;
  const first = intakeDraft.get().build;
  if (first && !first.reviewed) {
    intakeDraft.setBuild({ ...first, reviewed: true });
    if (!processSaid(first, deps.groups) && (await reviewProcesses(deps, first))) return;
    if (stops !== mine) return;
  }
  for (;;) {
    const build = intakeDraft.get().build;
    if (!build) return;
    const need = nextNeed(build.plan, build.closed);
    if (!need) break;
    const part = build.plan.parts.find((p) => p.file === need.part);
    const read = need.part ? build.reads[need.part] : null;
    let grades: string[] = [];
    let suggested: IntakePick[] = [];
    let stated: string | undefined;
    if (need.kind === 'overall' && part) {
      suggested = await suggestSizes(deps, build, part);
      if (stops !== mine) return;
    }
    if (need.kind === 'process' && part) {
      suggested = await suggest(
        deps,
        'process',
        `Looking for the process that makes ${part.name}`,
        [...deps.groups],
        part,
        read?.reason ?? '',
      );
      if (stops !== mine) return;
    }
    if (need.kind === 'volume' || need.kind === 'life') {
      const subject = build.plan.parts.find((p) => sized(p) && p.processGroup && p.grade);
      if (subject) {
        const seen =
          `${build.reads[subject.file]?.reason ?? ''} Material: ${subject.grade ?? ''}.${build.plan.location ? ` Made in ${build.plan.location}.` : ''}`.trim();
        suggested =
          need.kind === 'volume'
            ? await suggest(
                deps,
                'volume',
                'Looking at how many are likely made a year',
                VOLUMES,
                subject,
                seen,
              )
            : await suggest(
                deps,
                'life',
                'Looking at how long it is likely made',
                LIVES,
                subject,
                `${seen}${build.plan.annualVolume != null ? ` ${build.plan.annualVolume.toLocaleString('en-US')} are made a year.` : ''}`,
              );
        if (stops !== mine) return;
      }
    }
    if (need.kind === 'grade' && part?.processGroup) {
      grades = await deps.grades(part.processGroup).catch((): string[] => []);
      if (stops !== mine) return;
      const match = part.materialRead
        ? await deps.matchMaterial(part.materialRead, part.processGroup).catch(() => null)
        : null;
      if (stops !== mine) return;
      const named =
        match?.material && grades.includes(match.material) ? match.material : null;
      if (named) {
        intakeDraft.setBuild({
          ...build,
          plan: {
            ...build.plan,
            parts: build.plan.parts.map((p) =>
              p.file === part.file ? { ...p, grade: named } : p,
            ),
          },
        });
        say(
          `Material for ${part.name}: ${named}, as the drawing says (${part.materialRead ?? ''}). ${match?.reason ?? ''}`.trim(),
        );
        continue;
      }
      const offered = (match?.options ?? []).filter((o) => grades.includes(o.material));
      if (offered.length > 0) {
        suggested = offered.map((o) => ({ choice: o.material, why: o.why }));
        stated = match?.reason;
      } else {
        const ours = await chatGrades(deps, build.plan, part, grades);
        if (stops !== mine) return;
        const guessed = await suggestGrades(deps, part, grades, read?.reason ?? '');
        if (stops !== mine) return;
        suggested = [
          ...ours,
          ...guessed.filter((g) => !ours.some((o) => o.choice === g.choice)),
        ];
        stated = match
          ? `${match.reason} ${suggested.length > 0 ? 'These are suggested from what the part is: choose one, or type a grade to search.' : 'Type a grade to search.'}`
          : undefined;
      }
    }
    if (need.kind === 'location' && deps.madeIn)
      suggested = [{ choice: deps.madeIn, why: 'Where your last parts were made.' }];
    const question = questionFor(
      need,
      build.plan,
      {
        groups: deps.groups,
        grades,
        locations: deps.locations,
        ...(stated ? { stated } : {}),
      },
      read,
      suggested,
    );
    push({ kind: 'question', id: newId(), question, answer: null });
    intakeDraft.setWorking(false);
    return;
  }
  const build = intakeDraft.get().build;
  if (build?.review) {
    intakeDraft.setBuild({ ...build, review: 'ready' });
    say(
      'The plan is below. Check it and correct what is wrong: nothing is created until you click Create project.',
    );
    intakeDraft.setWorking(false);
    return;
  }
  await create(deps);
}

async function suggest(
  deps: BuildDeps,
  purpose: 'process' | 'volume' | 'life',
  title: string,
  choices: readonly string[],
  part: PlanPart,
  seen: string,
): Promise<IntakePick[]> {
  if (choices.length === 0) return [];
  const key = `suggest:${newId()}`,
    mine = stops;
  step(key, title, 'running', '');
  const note =
    intakeDraft
      .get()
      .thread.filter((e) => e.kind === 'user')
      .at(-1)?.text ?? '';
  const size = part.shape ? shapeSummary(part.shape, []) : '';
  const picks = await deps
    .pick({
      purpose,
      choices: [...choices],
      part: {
        name: part.name,
        processGroup: part.processGroup ?? '',
        materialRead: part.materialRead ?? '',
        seen,
        note,
        size,
      },
    })
    .catch((): IntakePick[] => []);
  if (stops === mine) dropStep(key);
  return picks;
}

async function suggestSizes(
  deps: BuildDeps,
  build: BuildState,
  part: PlanPart,
): Promise<IntakePick[]> {
  const sent = build.files.find((file) => file.name === part.file && file.size > 0);
  const drawing = part.inBom ? { itemId: part.inBom.itemId } : sent;
  if (!deps.sizes || !drawing) return [];
  const key = `suggest:${newId()}`,
    mine = stops;
  step(
    key,
    `Working out the likely size of ${part.name} from its drawing`,
    'running',
    'From the dimensions the drawing does state',
  );
  const note =
    intakeDraft
      .get()
      .thread.filter((e) => e.kind === 'user')
      .at(-1)?.text ?? '';
  const sizes = await deps.sizes(drawing, note).catch((): DrawingSizeEstimate[] => []);
  if (stops === mine) dropStep(key);
  return sizes.map(({ size, why }) => ({ choice: size, why }));
}

function sameMaterialText(a: string, b: string): boolean {
  const plain = (text: string) =>
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  const numbers = (text: string): string[] => text.match(/\d{3,}/g) ?? [];
  return plain(a) === plain(b) || numbers(a).some((n) => numbers(b).includes(n));
}

async function chatGrades(
  deps: BuildDeps,
  plan: IntakePlan,
  part: PlanPart,
  grades: readonly string[],
): Promise<IntakePick[]> {
  const before = await (deps.earlierParts?.() ?? Promise.resolve([])).catch(
    (): EarlierPart[] => [],
  );
  const others = [
    ...plan.parts
      .filter((p) => p.file !== part.file)
      .map((p) => ({ name: p.name, grade: p.grade, processGroup: p.processGroup })),
    ...before.map((p) => ({
      name: p.name,
      grade: p.grade,
      processGroup: p.processGroup,
    })),
  ].filter(
    (p): p is { name: string; grade: string; processGroup: string | null } =>
      p.grade !== null &&
      p.processGroup === part.processGroup &&
      grades.includes(p.grade),
  );
  const picks: IntakePick[] = [];
  for (const other of others) {
    const known = picks.find((p) => p.choice === other.grade);
    if (!known)
      picks.push({
        choice: other.grade,
        why: `The material of ${other.name}, costed in this chat.`,
      });
  }
  return picks;
}

async function suggestGrades(
  deps: BuildDeps,
  part: PlanPart,
  grades: string[],
  seen: string,
): Promise<IntakePick[]> {
  if (grades.length === 0) return [];
  const key = `suggest:${newId()}`,
    mine = stops;
  step(key, `Looking for the likely material of ${part.name}`, 'running', '');
  const note =
    intakeDraft
      .get()
      .thread.filter((e) => e.kind === 'user')
      .at(-1)?.text ?? '';
  const picks = await deps
    .pick({
      purpose: 'material',
      choices: grades,
      part: {
        name: part.name,
        processGroup: part.processGroup ?? '',
        materialRead: part.materialRead ?? '',
        seen,
        note,
      },
    })
    .catch((): IntakePick[] => []);
  if (stops === mine) dropStep(key);
  return picks;
}

async function create(deps: BuildDeps): Promise<void> {
  const build = intakeDraft.get().build;
  if (!build) return;
  intakeDraft.setWorking(true);
  const blocker = planBlockers(build.plan)[0];
  if (blocker) {
    leaveMade(`Nothing was created. ${blocker}`);
  } else {
    const run = newId();
    creating = true;
    try {
      const chat = intakeChats.get().find((c) => c.id === intakeChats.openId());
      let kept: number | null = null;
      const keep = (result: IntakeResult): void => {
        if (kept === null) {
          kept = newId();
          push({ kind: 'result', id: kept, result });
          return;
        }
        const id = kept;
        intakeDraft.setThread((thread) =>
          thread.map((e) => (e.kind === 'result' && e.id === id ? { ...e, result } : e)),
        );
      };
      const result = await deps.create(
        namedAfter(build.plan, chat?.named ? chat.title : null),
        new Map(build.files.map((file) => [file.name, file])),
        (event) => {
          step(`make:${run}:${event.key}`, event.title, event.state, event.detail);
        },
        () => intakeDraft.get().stopping,
        build.made,
        keep,
      );
      keep(result);
      if (result.stopped) say('Stopped. What was made so far is kept.');
    } catch (error) {
      say(`Stopped: ${messageOf(error)}`);
    } finally {
      creating = false;
    }
  }
  intakeDraft.setBuild(null);
  intakeDraft.setStopping(false);
  intakeDraft.setWorking(false);
}

function heldFacts(part: HeldPart & { last: string | null }): string {
  return [
    `files: ${part.hasFile ? 'attached' : 'none'}`,
    `process: ${part.processGroup ?? 'not set'}`,
    `material: ${part.grade ?? 'not set'}`,
    `made in: ${part.location ?? 'not set'}`,
    `a year: ${part.annualVolume ?? 'not set'}`,
    `years: ${part.productionLifeYears ?? 'not set'}`,
    ...(part.drawingOnly && !part.drawingOnly.shape
      ? [
          'overall size: not stated on its drawing, which is its only file (it is asked next, with the sizes the drawing points to)',
        ]
      : []),
    ...(part.last ? [`last: ${part.last}`] : []),
  ].join('; ');
}

function lastSaidOf(itemId: string): string | null {
  const results = intakeDraft
    .get()
    .thread.filter((e): e is Extract<Entry, { kind: 'result' }> => e.kind === 'result');
  for (const entry of [...results].reverse()) {
    const part = entry.result.parts.find((p) => p.itemId === itemId);
    if (part) return part.detail || null;
  }
  return null;
}

function lastJobOf(itemIds: readonly string[]): Job | null {
  const results = intakeDraft
    .get()
    .thread.filter((e): e is Extract<Entry, { kind: 'result' }> => e.kind === 'result');
  return (
    [...results]
      .reverse()
      .find(
        (entry) =>
          entry.result.job &&
          entry.result.parts.some((p) => p.itemId !== null && itemIds.includes(p.itemId)),
      )?.result.job ?? null
  );
}

export async function costPartsAgain(
  chosen: readonly PickedWork[],
  made: Made,
  deps: BuildDeps,
): Promise<void> {
  const readPart = deps.readPart?.bind(deps);
  if (!readPart || chosen.length === 0 || intakeDraft.get().working) return;
  const run = newId(),
    mine = stops;
  const picked = chosen.map((part) => ({ id: `part:${part.id}`, name: part.name }));
  const names =
    chosen.length <= MOST_MODELS_NAMED
      ? chosen.map((part) => part.name).join(', ')
      : `${chosen
          .slice(0, MOST_MODELS_NAMED)
          .map((part) => part.name)
          .join(', ')} and ${chosen.length - MOST_MODELS_NAMED} more`;
  push({
    kind: 'user',
    id: run,
    text: `Cost again: ${names}`,
    files: [],
    picked,
    via: 'build',
  });
  intakeDraft.setWorking(true);
  const key = `again:${run}`;
  step(
    key,
    chosen.length === 1
      ? `Reading ${chosen[0]?.name ?? 'the part'}`
      : `Reading the ${chosen.length} parts`,
    'running',
    'What each holds, and why it has no cost',
  );
  const held = (
    await Promise.all(
      chosen.map((part) =>
        readPart(part.id)
          .then((read) => ({ ...read, itemId: part.id, last: lastSaidOf(part.id) }))
          .catch(() => null),
      ),
    )
  ).filter(
    (part): part is HeldPart & { itemId: string; last: string | null } => part !== null,
  );
  if (stops !== mine) return;
  if (held.length === 0) {
    step(key, 'Could not read the parts', 'failed', 'Open each on its page to cost it.');
    intakeDraft.setWorking(false);
    return;
  }
  const facts = held
    .map((part) => `- ${part.name} [part:${part.itemId}]: ${heldFacts(part)}`)
    .join('\n');
  let summary: string | null = null;
  if (deps.summarize) {
    step(
      key,
      'Looking at why they have no cost',
      'running',
      "The AI reads each part's records",
    );
    const ask =
      'These parts of my BOM have no cost yet. In a few short lines for each: why it has no cost, what it still needs, and the process group and material grade you recommend to cost it with, and why. Read each with read_your_work. Create nothing.';
    const withFacts = `${ask}\n\nWhat each holds:\n${facts}`;
    const question =
      withFacts.length <= MOST_QUESTION_LETTERS
        ? withFacts
        : `${ask}\n\nThe parts:\n${held.map((part) => `- ${part.name} [part:${part.itemId}]`).join('\n')}`.slice(
            0,
            MOST_QUESTION_LETTERS,
          );
    summary = await deps.summarize(question, picked).catch(() => null);
    if (stops !== mine) return;
  }
  dropStep(key);
  const answered = summary?.trim() ?? '';
  say(
    answered !== ''
      ? answered
      : `${held.length === 1 ? 'This part has' : `These ${held.length} parts have`} no cost yet. What each holds:\n${held.map((part) => `- ${part.name}: ${heldFacts(part)}`).join('\n')}`,
  );
  const first = <T>(pick: (part: HeldPart) => T | null): T | null =>
    held.map(pick).find((value): value is T => value != null) ?? null;
  const taken = new Set<string>();
  const keyOf = (name: string): string => {
    let key = name,
      n = 2;
    while (taken.has(key)) key = `${name} (${n++})`;
    taken.add(key);
    return key;
  };
  const parts: PlanPart[] = held.map((part) => ({
    file: keyOf(part.name),
    name: part.name,
    partNumber: part.name,
    quantity: 1,
    materialRead: null,
    grade: part.grade,
    processGroup: part.processGroup,
    processReason: null,
    shape: part.drawingOnly?.shape ?? null,
    holes: part.drawingOnly?.holes ?? [],
    unsure: part.drawingOnly?.unsure ?? [],
    ...(part.drawingOnly
      ? {
          tolerances: part.drawingOnly.tolerances,
          generalTolerance: part.drawingOnly.generalTolerance,
        }
      : {}),
    inBom: { itemId: part.itemId, ...(part.drawingOnly ? { drawingOnly: true } : {}) },
  }));
  const job = lastJobOf(held.map((part) => part.itemId));
  const location = first((part) => part.location) ?? job?.location ?? '';
  const region =
    first((part) => part.costRegion) ??
    (location === job?.location ? job.region : undefined);
  const plan: IntakePlan = {
    projectName: 'Cost again',
    bomName: 'Cost again',
    location,
    ...(region
      ? {
          region,
          ...(region === job?.region && job.regionName
            ? { regionName: job.regionName }
            : {}),
        }
      : {}),
    annualVolume: first((part) => part.annualVolume) ?? job?.annualVolume ?? null,
    productionLifeYears:
      first((part) => part.productionLifeYears) ?? job?.productionLifeYears ?? null,
    batchSize: first((part) => part.batchSize) ?? job?.batchSize ?? null,
    parts,
    cadFiles: [],
  };
  intakeDraft.setBuild({
    plan,
    files: [],
    reads: {},
    closed: [],
    stated: NO_BRIEF,
    made,
  });
  await advance(deps);
}

export async function answerQuestion(
  entryId: number,
  answer: Answer,
  deps: BuildDeps,
): Promise<string | null> {
  const { build, thread } = intakeDraft.get();
  const entry = thread.find(
    (e) => e.kind === 'question' && e.id === entryId && e.answer === null,
  );
  if (!build || entry?.kind !== 'question') return null;
  if (entry.question.need.kind === 'ask') {
    if (!deps.planner) return null;
    const why = await answerPlanner(entryId, answer, plannerDeps(deps));
    await carryOut(deps);
    return why;
  }
  const mine = stops;
  const { need, pick } = entry.question;
  const skipped = answer.action === 'skip';
  const taken: Answer =
    skipped && pick !== null ? { action: 'accept', value: pick } : answer;
  let given = taken;
  if (taken.action === 'skip') {
    intakeDraft.setBuild({ ...build, closed: [...build.closed, needKey(need)] });
  } else {
    let applied = applyAnswer(build.plan, entry.question, taken.value);
    let from = '';
    if (
      'error' in applied &&
      answeredFromList(entry.question) &&
      matchesNone(taken.value, entry.question.choices)
    ) {
      const said = taken.value.trim();
      intakeDraft.setWorking(true);
      const meant = await deps
        .pick({
          purpose: 'answer',
          question: entry.question.text,
          said,
          choices: entry.question.choices,
          ...(pick ? { recommended: pick } : {}),
        })
        .catch((): IntakePick[] => []);
      if (stops !== mine) return null;
      intakeDraft.setWorking(false);
      const now = intakeDraft.get();
      if (now.build !== build || !now.thread.some((e) => e === entry)) return null;
      if (meant.length > 1) {
        const options = meant.map((p) => ({
          value: p.choice,
          ...(p.why ? { why: p.why } : {}),
        }));
        const hint = `These are the answers "${said}" could mean. Choose one, or type more of the name.`;
        intakeDraft.setThread((current) =>
          current.map((e) =>
            e === entry
              ? { ...entry, question: { ...entry.question, options, pick: null, hint } }
              : e,
          ),
        );
        return `"${said}" could be one of these. Choose one, or type more of the name.`;
      }
      if (meant[0]) {
        applied = applyAnswer(build.plan, entry.question, meant[0].choice);
        from = ` (from "${said}")`;
      }
    }
    const form = answerForm(entry.question);
    if ('error' in applied && form !== null) {
      const said = taken.value.trim();
      intakeDraft.setWorking(true);
      const meant = await deps
        .pick({
          purpose: 'meant',
          question: entry.question.text,
          said,
          choices: entry.question.options.map((option) => option.value),
          ...(pick ? { recommended: pick } : {}),
          form,
        })
        .catch((): IntakePick[] => []);
      if (stops !== mine) return null;
      intakeDraft.setWorking(false);
      const now = intakeDraft.get();
      if (now.build !== build || !now.thread.some((e) => e === entry)) return null;
      const read = meant[0]
        ? applyAnswer(build.plan, entry.question, meant[0].choice)
        : applied;
      if (!('error' in read)) {
        applied = read;
        from = ` (from "${said}")`;
      }
    }
    if ('error' in applied) return applied.error;
    intakeDraft.setBuild({ ...build, plan: applied.plan });
    given = {
      action: 'accept',
      value: `${applied.said}${from}${skipped ? ' (recommended, used as you skipped)' : ''}`,
    };
  }
  intakeDraft.setThread((current) =>
    current.map((e) =>
      e.kind === 'question' && e.id === entryId ? { ...e, answer: given } : e,
    ),
  );
  intakeDraft.setWorking(true);
  await advance(deps);
  return null;
}

export async function askQuestion(
  question: string,
  files: readonly File[],
  ask: (
    question: string,
    files?: readonly File[],
    picked?: readonly PickedWork[],
  ) => Promise<{
    answer: string;
    lookups: string[];
    notRead?: string[];
    report?: AskReport;
    processes?: ProcessReview;
  }>,
  title?: BuildDeps['title'],
  picked: readonly PickedWork[] = [],
): Promise<void> {
  const run = newId(),
    mine = stops;
  push({
    kind: 'user',
    id: run,
    text: question,
    files: [...files],
    via: 'ask',
    ...(picked.length > 0 ? { picked: [...picked] } : {}),
  });
  if (title) void nameChat(title, question, files.map((file) => file.name).join(', '));
  intakeDraft.setNote('');
  intakeDraft.setWorking(true);
  const key = `ask:${run}`;
  step(key, 'Answering', 'running', '');
  try {
    const {
      answer,
      lookups,
      notRead = [],
      report,
      processes,
    } = picked.length > 0
      ? await ask(question, files, picked)
      : await ask(question, files);
    if (stops !== mine) return;
    dropStep(key);
    lookups.forEach((looked, i) => {
      step(`looked:${run}:${i}`, `Looked up ${looked}`, 'done', '');
    });
    notRead.forEach((line, i) => {
      step(`notread:${run}:${i}`, `Could not read ${line}`, 'failed', '');
    });
    say(answer);
    if (report) push({ kind: 'report', id: newId(), report });
    if (processes)
      push({ kind: 'processes', id: newId(), review: processes, from: 'ask' });
  } catch (error) {
    if (stops !== mine) return;
    step(key, 'Could not answer', 'failed', messageOf(error));
  }
  intakeDraft.setWorking(false);
}
