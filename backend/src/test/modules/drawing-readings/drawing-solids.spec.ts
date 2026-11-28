import { BadRequestException, ServiceUnavailableException, UnprocessableEntityException } from '@nestjs/common';

import { DrawingSolidsService, engineSolidRequest, solidFileName } from '../../../modules/drawing-readings/drawing-solids.service';

const mockPost = jest.fn();
jest.mock('../../../common/resilience/engine-http', () => ({ cadEngineHttp: { post: (...args: unknown[]): unknown => mockPost(...args) } }));
const post = mockPost;

const block = { kind: 'block', lengthMm: 120, widthMm: 60, heightMm: 12 };
const holes = [{ diameterMm: 6.6, depthMm: null, count: 4, thread: null }, { diameterMm: 6, depthMm: 10, count: 2, thread: 'M6x1' }];
const built = { step_base64: 'SVNP', volume_mm3: 84192.34, surface_area_mm2: 19818.55, bounding_box: { length: 120, width: 60, height: 12, diagonal: 134.7 }, holes_placed: 6, holes_left_out: 0 };

describe('engineSolidRequest', () => {
  it('gives the CAD engine each form in its own words, and holes without their thread callout', () => {
    expect(engineSolidRequest({ kind: 'block', lengthMm: 120, widthMm: 60, heightMm: 12 }, holes)).toEqual({
      shape: { kind: 'block', length_mm: 120, width_mm: 60, height_mm: 12 },
      holes: [{ diameter_mm: 6.6, depth_mm: null, count: 4 }, { diameter_mm: 6, depth_mm: 10, count: 2 }],
    });
    expect(engineSolidRequest({ kind: 'sheet', lengthMm: 300, widthMm: 200, thicknessMm: 2 }, []).shape).toEqual({ kind: 'sheet', length_mm: 300, width_mm: 200, thickness_mm: 2 });
    expect(engineSolidRequest({ kind: 'turned', segments: [{ diameterMm: 80, lengthMm: 15 }], boreDiameterMm: 20 }, []).shape)
      .toEqual({ kind: 'turned', segments: [{ diameter_mm: 80, length_mm: 15 }], bore_diameter_mm: 20 });
    expect(engineSolidRequest({ kind: 'shell', lengthMm: 250, widthMm: 120, heightMm: 90, wallMm: 2.5 }, []).shape)
      .toEqual({ kind: 'shell', length_mm: 250, width_mm: 120, height_mm: 90, wall_mm: 2.5 });
  });
});

describe('solidFileName', () => {
  it('names the file after the part and says where the model came from', () => {
    expect(solidFileName('TEST-BRKT-100')).toBe('TEST-BRKT-100 (from drawing).step');
    expect(solidFileName('Bracket/../../etc "x"')).toBe('Bracket .. .. etc x (from drawing).step');
    expect(solidFileName(undefined)).toBe('part (from drawing).step');
  });
});

describe('DrawingSolidsService', () => {
  const solids = new DrawingSolidsService();
  beforeEach(() => { post.mockReset(); });

  it('asks the CAD engine for the solid and hands back the STEP with what was built', async () => {
    post.mockResolvedValue({ data: built });
    await expect(solids.build({ shape: block, holes, name: 'TEST-BRKT-100' })).resolves.toEqual({
      fileName: 'TEST-BRKT-100 (from drawing).step', stepBase64: 'SVNP', volumeMm3: 84192.34, surfaceAreaMm2: 19818.55,
      boundingBox: { length: 120, width: 60, height: 12, diagonal: 134.7 }, holesPlaced: 6, holesLeftOut: 0,
    });
    const [url, body] = post.mock.calls[0] as [string, unknown];
    expect(url).toMatch(/\/build\/drawing-solid$/);
    expect(body).toEqual(engineSolidRequest({ kind: 'block', lengthMm: 120, widthMm: 60, heightMm: 12 }, holes));
  });

  it('refuses a form with a size missing, or holes that are not holes, before the engine is asked', async () => {
    await expect(solids.build({ shape: { kind: 'block', lengthMm: 120, widthMm: 60 }, holes: [] })).rejects.toBeInstanceOf(BadRequestException);
    await expect(solids.build({ shape: null })).rejects.toBeInstanceOf(BadRequestException);
    await expect(solids.build({ shape: block, holes: [{ diameterMm: 0, count: 1 }] })).rejects.toBeInstanceOf(BadRequestException);
    expect(post).not.toHaveBeenCalled();
  });

  it('answers an engine that refuses the sizes with 422, and one that is down or busy with 503', async () => {
    post.mockRejectedValueOnce({ response: { status: 422, data: { detail: 'The bore is not smaller than the smallest diameter of the turned part.' } }, message: 'x' });
    await expect(solids.build({ shape: block })).rejects.toBeInstanceOf(UnprocessableEntityException);
    for (const failure of [{ message: 'ECONNREFUSED' }, { response: { status: 429, data: {} }, message: 'busy' }, { response: { status: 500, data: {} }, message: 'boom' }]) {
      post.mockRejectedValueOnce(failure);
      await expect(solids.build({ shape: block })).rejects.toBeInstanceOf(ServiceUnavailableException);
    }
  });

  describe('a body whose picture shows more than a box', () => {
    const shell = { kind: 'shell', lengthMm: 250, widthMm: 120, heightMm: 90, wallMm: 2.5 };
    const cover = { corners: 'rounded', top: 'domed', topEdge: 'rounded', taper: 'slight', open: null };
    const shaped = { ...built, holes_placed: undefined, holes_left_out: undefined, volume_mm3: 204042.4, extent_mm: [250, 120, 90], bounding_box: { length: 250, width: 120, height: 90, diagonal: 291.72 },
      stages: [{ id: 'base', status: 'applied', why: '' }, { id: 'rounding.top', status: 'adjusted', why: 'Rounded at 2.9 mm: 5.8 mm does not fit this body.' }, { id: 'shell', status: 'applied', why: '' }] };

    it('is built from its recipe, with what was assumed and what could not be built as asked', async () => {
      post.mockResolvedValue({ data: shaped });
      const solid = await solids.build({ shape: shell, holes: [], name: 'cover', form: cover });
      const [url, body] = post.mock.calls[0] as [string, Record<string, unknown>];
      expect(url).toMatch(/\/build\/part-program$/);
      expect(body).toEqual({ version: 1, envelope_mm: [250, 120, 90], base: 'box', draft_deg: 2, rounding: { vertical_mm: 14.4, top_mm: 5.8 }, crown_mm: 13.5, shell: { wall_mm: 2.5, open: 'bottom' } });
      expect(post).toHaveBeenCalledTimes(1);
      expect(solid).toMatchObject({ fileName: 'cover (from drawing).step', volumeMm3: 204042.4, holesPlaced: 0, holesLeftOut: 0 });
      expect(solid.form?.assumptions).toEqual([
        'Corners rounded at 14.4 mm (the picture shows rounded corners; the radius is assumed).',
        'Top domed by 13.5 mm (the picture shows a domed top; its depth is assumed).',
        'Top edge rounded at 5.8 mm (the picture shows a rounded edge; the radius is assumed).',
        'Walls leaning in by 2 degrees (the picture shows tapered walls; the angle is assumed).',
        'Open at the bottom (the picture does not show which side is open).',
      ]);
      expect(solid.form?.notes).toEqual(['Rounded at 2.9 mm: 5.8 mm does not fit this body.']);
    });

    it('is built plain, as before, when the engine refuses the recipe or does not know it', async () => {
      for (const failure of [{ response: { status: 422, data: { detail: 'bad recipe' } }, message: 'x' }, { response: { status: 404, data: {} }, message: 'Not Found' }, { message: 'ECONNREFUSED' }]) {
        post.mockReset();
        post.mockRejectedValueOnce(failure).mockRejectedValueOnce(failure).mockResolvedValueOnce({ data: built });
        const solid = await solids.build({ shape: shell, holes: [], form: cover });
        expect((post.mock.calls.map(call => call[0]) as string[]).map(url => url.replace(/^.*\/build\//, ''))).toEqual(['part-program', 'part-program', 'drawing-solid']);
        expect(post.mock.calls[2]?.[1]).toEqual(engineSolidRequest({ kind: 'shell', lengthMm: 250, widthMm: 120, heightMm: 90, wallMm: 2.5 }, []));
        expect(solid.form).toBeUndefined();
      }
    });

    it('is built plain when the recipe came back without its hollow: a solid body would be costed many times too heavy', async () => {
      const solidBody = { data: { ...shaped, stages: [{ id: 'base', status: 'applied', why: '' }, { id: 'shell', status: 'left_out', why: 'The hollow could not be cut out of this body.' }] } };
      post.mockResolvedValueOnce(solidBody).mockResolvedValueOnce(solidBody).mockResolvedValueOnce({ data: built });
      const solid = await solids.build({ shape: shell, holes: [], form: cover });
      expect(post).toHaveBeenCalledTimes(3);
      expect(solid.form).toBeUndefined();
    });

    it('is built with a flat top when the analysis would measure the domed body larger than it is, and says what was left out', async () => {
      const loose = { ...shaped, bounding_box: { length: 251.8354, width: 251.8354, height: 90.2913, diagonal: 367.4 } };
      const flat = { ...shaped, volume_mm3: 221000, stages: [{ id: 'base', status: 'applied', why: '' }, { id: 'shell', status: 'applied', why: '' }] };
      post.mockResolvedValueOnce({ data: loose }).mockResolvedValueOnce({ data: flat });
      const solid = await solids.build({ shape: shell, holes: [], form: cover });
      expect((post.mock.calls.map(call => call[0]) as string[]).map(url => url.replace(/^.*\/build\//, ''))).toEqual(['part-program', 'part-program']);
      expect(post.mock.calls[1]?.[1]).toMatchObject({ crown_mm: 0, rounding: { vertical_mm: 14.4, top_mm: 0 }, draft_deg: 2, shell: { wall_mm: 2.5, open: 'bottom' } });
      expect(solid.volumeMm3).toBe(221000);
      expect(solid.form?.assumptions).toEqual([
        'Corners rounded at 14.4 mm (the picture shows rounded corners; the radius is assumed).',
        'Walls leaning in by 2 degrees (the picture shows tapered walls; the angle is assumed).',
        'Open at the bottom (the picture does not show which side is open).',
      ]);
      expect(solid.form?.notes).toEqual(['The domed top and the rounded top edge the picture shows are not in the model: the cost analysis would measure such a body larger than it is.']);
    });

    it('is built plain when even the flat-topped body does not measure as stated', async () => {
      const loose = { ...shaped, bounding_box: { length: 262, width: 131, height: 90, diagonal: 306 } };
      post.mockResolvedValueOnce({ data: loose }).mockResolvedValueOnce({ data: loose }).mockResolvedValueOnce({ data: built });
      const solid = await solids.build({ shape: shell, holes: [], form: cover });
      expect((post.mock.calls.map(call => call[0]) as string[]).map(url => url.replace(/^.*\/build\//, ''))).toEqual(['part-program', 'part-program', 'drawing-solid']);
      expect(solid.form).toBeUndefined();
    });

    it('is not used for a block with holes (the recipe places none), for a form that says no more than a box, or for a turned part', async () => {
      post.mockResolvedValue({ data: built });
      await solids.build({ shape: block, holes, form: cover });
      await solids.build({ shape: shell, holes: [], form: { corners: 'sharp', top: 'flat', topEdge: 'sharp', taper: 'none', open: 'top' } });
      await solids.build({ shape: shell, holes: [], form: 'rounded' });
      await solids.build({ shape: { kind: 'turned', segments: [{ diameterMm: 80, lengthMm: 15 }], boreDiameterMm: null }, holes: [], form: cover });
      expect((post.mock.calls.map(call => call[0]) as string[]).every(url => /\/build\/drawing-solid$/.test(url))).toBe(true);
    });

    it('counts the holes of a shell as left out, as the plain shell does', async () => {
      post.mockResolvedValue({ data: shaped });
      expect(await solids.build({ shape: shell, holes, form: cover })).toMatchObject({ holesPlaced: 0, holesLeftOut: 6 });
    });
  });
});
