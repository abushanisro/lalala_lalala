/**
 * The recipe of a part's 3D model, when the application built that model (from a drawing or a picture): the overall form with its
 * sizes, the holes, how the outside looks, and (for a part that was seen to be put together from bodies and cuts) its sketch. It is kept with the part's scenario settings, so a checkpoint keeps it and a later
 * change starts from it. Changing the model from the chat is changing this recipe and building it again.
 *
 * Pure: no database, no engine.
 */
import { holesFrom, shapeFrom, type DrawingHole, type DrawingShape } from '../drawing-readings/drawing-reading';
import { CORNERS, OPEN_SIDES, TAPERS, TOPS, TOP_EDGES, outerFormFrom, type OuterForm } from '../drawing-readings/part-program';
import { sketchFrom, sketchSummary, type PartSketch } from '../drawing-readings/part-sketch';

type Row = Record<string, unknown>;

/** The key of the recipe inside the part's scenario settings. */
export const MODEL_RECIPE_KEY = 'modelRecipe';

export interface ModelRecipe {
  shape: DrawingShape; holes: DrawingHole[]; form: OuterForm;
  /** How the part is put together, when that was seen (part-sketch.ts): it is fitted to the size again whenever the model is built. */
  sketch?: PartSketch;
}

/** What a rebuild asks for. Anything left out stays as the recipe has it. */
export interface ModelChange {
  /** How the outside looks. A field left out, or null, is not changed. */
  look?: Partial<Record<keyof OuterForm, string | null>>;
  /** The overall size, mm. */
  sizeMm?: { length: number; width: number; height: number } | null;
  /** The wall of a hollow part, mm. */
  wallMm?: number | null;
}

/** The words each part of the look may be, for the tool's schema and its refusals. */
export const LOOK_WORDS = { corners: CORNERS, top: TOPS, topEdge: TOP_EDGES, taper: TAPERS, open: OPEN_SIDES } as const;

const NO_LOOK: OuterForm = { corners: null, top: null, topEdge: null, taper: null, open: null };
const row = (value: unknown): Row => (typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Row : {});

/** A stored recipe, checked. Null when the part has none, or what is stored is not one. */
export function recipeFrom(raw: unknown): ModelRecipe | null {
  const stored = row(raw), shape = shapeFrom(stored['shape']);
  if (!shape) return null;
  const sketch = sketchFrom(stored['sketch']);
  return { shape, holes: holesFrom(stored['holes']).holes, form: outerFormFrom(stored['form']) ?? NO_LOOK, ...(sketch ? { sketch } : {}) };
}

/**
 * Whether the application built the part's 3D model: its model file is one the application names (a model built from a drawing is
 * called "... (from drawing)", stored as "..._from_drawing_"). A recipe on file does not say so: a person may have uploaded their own
 * CAD file since the recipe was kept, and a model a person uploaded is theirs: it is never rebuilt.
 */
export function builtByTheApplication(item: { file3dPath?: string | null; fileStepPath?: string | null }): boolean {
  const named = (path: string | null | undefined): boolean => /[ _(]from[ _]drawing[)_]?\.[a-z0-9]+$/i.test(path ?? '');
  // The file the analysis reads decides; a part with no STEP on file is judged by the file it shows.
  return named(item.fileStepPath ?? item.file3dPath);
}

/**
 * The recipe after a change: the size, the wall and each part of the look that was asked for, the rest as it was. A part with no
 * recipe on file (its model was built before recipes were kept) needs its size and its wall given. Only a block or a hollow body is
 * rebuilt: a turned part and a sheet have no look to change.
 */
export function changedRecipe(current: ModelRecipe | null, change: ModelChange): { recipe: ModelRecipe } | { refused: string } {
  if (current && current.shape.kind !== 'block' && current.shape.kind !== 'shell') {
    return { refused: `The model is a ${current.shape.kind === 'turned' ? 'turned part' : 'sheet'}: only a block or a hollow body is rebuilt from the chat.` };
  }
  const was = current?.shape.kind === 'block' || current?.shape.kind === 'shell' ? current.shape : null;
  const size = change.sizeMm ?? (was ? { length: was.lengthMm, width: was.widthMm, height: was.heightMm } : null);
  if (!size) return { refused: "This part's model has no recipe on file. Give its overall size (length, width, height) with the change." };
  const wall = change.wallMm ?? (was?.kind === 'shell' ? was.wallMm : null);
  if (!was && wall === null) return { refused: "This part's model has no recipe on file. Give its wall thickness with the change." };
  const shape = shapeFrom(wall === null
    ? { kind: 'block', lengthMm: size.length, widthMm: size.width, heightMm: size.height }
    : { kind: 'shell', lengthMm: size.length, widthMm: size.width, heightMm: size.height, wallMm: wall });
  // A wall of half the smallest size or more leaves nothing hollow.
  if (!shape || (wall !== null && wall * 2 >= Math.min(size.length, size.width, size.height))) {
    return { refused: 'The size and the wall do not make a body: each size must be above zero, and the wall less than half the smallest size.' };
  }

  // A part put together from the bodies and cuts that were seen is built from that sketch while it is solid: the words for how a
  // moulded body looks say nothing of it, and a change of them would build the same model again.
  const sketched = current?.sketch !== undefined && wall === null;
  const form: OuterForm = { ...(current?.form ?? NO_LOOK) };
  for (const key of Object.keys(LOOK_WORDS) as (keyof OuterForm)[]) {
    const asked = change.look?.[key];
    if (asked === undefined || asked === null) continue;
    if (sketched) return { refused: 'This model is put together from the bodies and holes seen in the picture, so the look of a moulded body does not apply to it. Its overall size can be changed; its bodies and holes are corrected on the part\'s own page for now.' };
    if (!(LOOK_WORDS[key] as readonly string[]).includes(asked)) return { refused: `${key} is one of: ${LOOK_WORDS[key].join(', ')}.` };
    (form as Record<keyof OuterForm, string | null>)[key] = asked;
  }
  return { recipe: { shape, holes: current?.holes ?? [], form, ...(current?.sketch ? { sketch: current.sketch } : {}) } };
}

/** A recipe as the chat is shown it: a sketch by what it is made of ("flange plate, boss, bore, 4 × corner hole"), not by its numbers. */
export function shownRecipe(recipe: ModelRecipe | null): (Omit<ModelRecipe, 'sketch'> & { putTogetherFrom?: string }) | null {
  if (!recipe) return null;
  const { sketch, ...plain } = recipe;
  return sketch ? { ...plain, putTogetherFrom: sketchSummary(sketch) } : plain;
}

/** True when two recipes build the same model. */
export const sameRecipe = (a: ModelRecipe | null, b: ModelRecipe | null): boolean => JSON.stringify(a) === JSON.stringify(b);
