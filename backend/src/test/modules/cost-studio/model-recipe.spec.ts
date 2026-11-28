import { MODEL_RECIPE_KEY, builtByTheApplication, changedRecipe, recipeFrom, sameRecipe, type ModelRecipe } from '../../../modules/cost-studio/model-recipe';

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
