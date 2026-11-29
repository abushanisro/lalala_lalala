import { MODEL_RECIPE_KEY, builtByTheApplication, changedRecipe, recipeFrom, sameRecipe, shownRecipe, type ModelRecipe } from '../../../modules/cost-studio/model-recipe';

const NO_LOOK = { corners: null, top: null, topEdge: null, taper: null, open: null };
/** A cover as the New page builds it from a picture: hollow, rounded, domed, open underneath. */
const cover: ModelRecipe = {
  shape: { kind: 'shell', lengthMm: 250, widthMm: 120, heightMm: 90, wallMm: 2.5 }, holes: [{ diameterMm: 6.6, depthMm: null, count: 4, thread: null }],
  form: { corners: 'rounded', top: 'domed', topEdge: 'rounded', taper: 'slight', open: 'bottom' },
};

describe('a stored recipe', () => {
  it('is read back as it was kept, and is nothing when it is not a recipe', () => {
    expect(recipeFrom(JSON.parse(JSON.stringify(cover)))).toEqual(cover);
    expect(recipeFrom(undefined)).toBeNull();
    expect(recipeFrom({ shape: { kind: 'shell', lengthMm: 250 } })).toBeNull();
    // A plain body has no look, and holes that are not holes are not kept.
    expect(recipeFrom({ shape: { kind: 'block', lengthMm: 10, widthMm: 5, heightMm: 2 }, holes: [{ diameterMm: 'x' }] })).toEqual({ shape: { kind: 'block', lengthMm: 10, widthMm: 5, heightMm: 2 }, holes: [], form: NO_LOOK });
  });
});

describe('whether the application built the model', () => {
  it('is true for a model file the application names; a person\'s own file is theirs', () => {
    expect(builtByTheApplication({ file3dPath: 'u/p/bom-items/I1/3d/1795896413198_pasted_image_1__from_drawing_.stl', fileStepPath: 'u/p/bom-items/I1/3d/1795896413000_pasted_image_1__from_drawing_.step' })).toBe(true);
    expect(builtByTheApplication({ file3dPath: 'u/p/bom-items/I1/3d/1_cover (from drawing).stl' })).toBe(true);
    expect(builtByTheApplication({ file3dPath: 'u/p/bom-items/I1/3d/1_housing_rev_b.stl', fileStepPath: 'u/p/bom-items/I1/3d/1_housing_rev_b.step' })).toBe(false);
    expect(builtByTheApplication({ file3dPath: 'u/p/bom-items/I1/3d/1_part_from_drawing_office.stl' })).toBe(false);
    expect(builtByTheApplication({})).toBe(false);
  });

  it('is false once a person uploaded their own CAD file, even with the recipe of the earlier model still on file', () => {
    const uploaded = { file3dPath: 'u/p/bom-items/I1/3d/2_bracket_rev_c.stl', fileStepPath: 'u/p/bom-items/I1/3d/2_bracket_rev_c.step', scenarioOverrides: { [MODEL_RECIPE_KEY]: cover } };
    expect(recipeFrom(uploaded.scenarioOverrides[MODEL_RECIPE_KEY])).toEqual(cover);
    expect(builtByTheApplication(uploaded)).toBe(false);
    // The STEP is the file the analysis reads: it decides, not the file that is shown.
    expect(builtByTheApplication({ file3dPath: 'u/p/bom-items/I1/3d/1_cover__from_drawing_.stl', fileStepPath: 'u/p/bom-items/I1/3d/2_cover_final.step' })).toBe(false);
  });
});

describe('the recipe after a change', () => {
  it('changes only what was asked: one part of the look, the wall, or the size', () => {
    expect(changedRecipe(cover, { look: { top: 'flat' } })).toEqual({ recipe: { ...cover, form: { ...cover.form, top: 'flat' } } });
    expect(changedRecipe(cover, { look: { corners: null, taper: 'none' }, wallMm: 3 })).toEqual({ recipe: { ...cover, shape: { ...cover.shape, wallMm: 3 }, form: { ...cover.form, taper: 'none' } } });
    expect(changedRecipe(cover, { sizeMm: { length: 260, width: 130, height: 95 } })).toEqual({ recipe: { ...cover, shape: { kind: 'shell', lengthMm: 260, widthMm: 130, heightMm: 95, wallMm: 2.5 } } });
    // Nothing asked for is the same recipe: the caller then changes nothing.
    const same = changedRecipe(cover, { look: {}, sizeMm: null, wallMm: null });
    expect('recipe' in same && sameRecipe(same.recipe, cover)).toBe(true);
    expect(sameRecipe(cover, null)).toBe(false);
  });

  it('keeps a solid body solid, and makes it hollow when a wall is given', () => {
    const block: ModelRecipe = { shape: { kind: 'block', lengthMm: 120, widthMm: 60, heightMm: 12 }, holes: [], form: NO_LOOK };
    expect(changedRecipe(block, { look: { corners: 'rounded' } })).toEqual({ recipe: { ...block, form: { ...NO_LOOK, corners: 'rounded' } } });
    expect(changedRecipe(block, { wallMm: 2 })).toEqual({ recipe: { ...block, shape: { kind: 'shell', lengthMm: 120, widthMm: 60, heightMm: 12, wallMm: 2 } } });
  });

  it('builds the first recipe of a model made before recipes were kept from the size and the wall given, and says which is missing', () => {
    expect(changedRecipe(null, { look: { corners: 'rounded', top: 'domed', open: 'bottom' }, sizeMm: { length: 200, width: 150, height: 100 }, wallMm: 2.5 })).toEqual({ recipe: {
      shape: { kind: 'shell', lengthMm: 200, widthMm: 150, heightMm: 100, wallMm: 2.5 }, holes: [], form: { corners: 'rounded', top: 'domed', topEdge: null, taper: null, open: 'bottom' } } });
    expect(changedRecipe(null, { look: { top: 'domed' }, wallMm: 2.5 })).toEqual({ refused: "This part's model has no recipe on file. Give its overall size (length, width, height) with the change." });
    expect(changedRecipe(null, { look: { top: 'domed' }, sizeMm: { length: 200, width: 150, height: 100 } })).toEqual({ refused: "This part's model has no recipe on file. Give its wall thickness with the change." });
  });

  it('refuses a word that is not one of the look\'s, a body that cannot be, and a form that has no look', () => {
    expect(changedRecipe(cover, { look: { top: 'pointed' } })).toEqual({ refused: 'top is one of: flat, domed.' });
    expect(changedRecipe(cover, { look: { open: 'side' } })).toEqual({ refused: 'open is one of: bottom, top.' });
    expect(changedRecipe(cover, { wallMm: 80 })).toEqual({ refused: 'The size and the wall do not make a body: each size must be above zero, and the wall less than half the smallest size.' });
    const turned: ModelRecipe = { shape: { kind: 'turned', segments: [{ diameterMm: 20, lengthMm: 50 }], boreDiameterMm: null }, holes: [], form: NO_LOOK };
    expect(changedRecipe(turned, { look: { top: 'domed' } })).toEqual({ refused: 'The model is a turned part: only a block or a hollow body is rebuilt from the chat.' });
  });
});

describe('a part that was seen to be put together from bodies and cuts', () => {
  const sketch = { solids: [
    { op: 'add' as const, kind: 'box' as const, axis: 'z' as const, lo: [0, 0, 0] as [number, number, number], hi: [100, 60, 10] as [number, number, number], corner: 0, what: 'flange plate' },
    { op: 'add' as const, kind: 'cylinder' as const, axis: 'z' as const, lo: [35, 15, 10] as [number, number, number], hi: [65, 45, 40] as [number, number, number], corner: 0, what: 'boss' },
    { op: 'cut' as const, kind: 'cylinder' as const, axis: 'z' as const, lo: [43, 23, 0] as [number, number, number], hi: [57, 37, 40] as [number, number, number], corner: 0, what: 'bore' },
  ] };
  const none = { corners: null, top: null, topEdge: null, taper: null, open: null };
  const flange: ModelRecipe = { shape: { kind: 'block', lengthMm: 120, widthMm: 80, heightMm: 40 }, holes: [], form: none, sketch };

  it('keeps its sketch on file, and is read back with it', () => {
    expect(recipeFrom({ shape: flange.shape, holes: [], form: null, sketch })).toEqual(flange);
    // What is on file is checked like any sketch: one that says no more than a plain body is no sketch.
    expect(recipeFrom({ shape: flange.shape, holes: [], form: null, sketch: { solids: [sketch.solids[0]] } })).toEqual({ shape: flange.shape, holes: [], form: none });
    expect(recipeFrom({ shape: flange.shape, holes: [], form: null })).not.toHaveProperty('sketch');
  });

  it('keeps its sketch when its size is changed: the sketch is fitted to the new size when the model is built again', () => {
    expect(changedRecipe(flange, { sizeMm: { length: 150, width: 100, height: 50 } })).toEqual({ recipe: { ...flange, shape: { kind: 'block', lengthMm: 150, widthMm: 100, heightMm: 50 } } });
  });

  it('refuses the look of a moulded body, which says nothing of it, and takes it once the part is made hollow', () => {
    const refused = changedRecipe(flange, { look: { corners: 'rounded' } });
    expect(refused).toEqual({ refused: expect.stringMatching(/^This model is put together from the bodies and holes seen in the picture/) as string });
    expect(changedRecipe(flange, { look: { corners: null } })).toEqual({ recipe: flange });                      // nothing asked: nothing refused
    expect(changedRecipe(flange, { wallMm: 3, look: { corners: 'rounded' } })).toMatchObject({ recipe: { shape: { kind: 'shell', wallMm: 3 }, form: { corners: 'rounded' } } });
  });

  it('is shown to the chat by what it is made of, and a part with no sketch as it is', () => {
    expect(shownRecipe(flange)).toEqual({ shape: flange.shape, holes: [], form: none, putTogetherFrom: 'flange plate, boss, bore' });
    const plain: ModelRecipe = { shape: flange.shape, holes: [], form: none };
    expect(shownRecipe(plain)).toEqual(plain);
    expect(shownRecipe(null)).toBeNull();
    expect(sameRecipe(flange, { ...flange })).toBe(true);
    expect(sameRecipe(flange, plain)).toBe(false);
  });
});
