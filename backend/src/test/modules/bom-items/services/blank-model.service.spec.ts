import {
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';

import { cadEngineHttp } from '../../../../common/resilience/engine-http';
import {
  BlankModelService,
  type BlankComparison,
} from '../../../../modules/bom-items/services/blank-model.service';

const COMPARISON: BlankComparison = {
  comparison_version: 'near-net-1',
  aligned: true,
  misalignment: null,
  target_volume_mm3: 320_000,
  source_volume_mm3: 357_120,
  removed_volume_mm3: 37_120,
  allowance_mm: { min: 2, mean: 3.14, max: 6 },
  allowance_volume_mm3: 35_200,
  other_removed_volume_mm3: 1_920,
  faces: [
    {
      face_id: 0,
      stable_face_id: 'a',
      surface: 'plane',
      area_mm2: 8000,
      state: 'allowance',
      allowance_mm: { min: 2, mean: 2, max: 2 },
      stock_mm: null,
    },
    {
      face_id: 1,
      stable_face_id: 'b',
      surface: 'plane',
      area_mm2: 3200,
      state: 'allowance',
      allowance_mm: { min: 6, mean: 6, max: 6 },
      stock_mm: null,
    },
    {
      face_id: 2,
      stable_face_id: 'c',
      surface: 'plane',
      area_mm2: 8000,
      state: 'as_supplied',
      allowance_mm: null,
      stock_mm: null,
    },
    {
      face_id: 3,
      stable_face_id: 'd',
      surface: 'cylinder',
      area_mm2: 1256,
      state: 'cut_from_solid',
      allowance_mm: null,
      stock_mm: 10,
    },
  ],
};
const FILE = {
  fieldname: 'file',
  originalname: 'Forging.STEP',
  mimetype: 'application/octet-stream',
  size: 5,
  buffer: Buffer.from('blank'),
} as Express.Multer.File;

function setup(
  row: Record<string, unknown> = {},
  item: Record<string, unknown> = {
    id: 'item-1',
    bomId: 'bom-1',
    fileStepPath: 'u/p/bom-items/item-1/3d/part.step',
  },
) {
  const state = {
    blank_model_path: null,
    blank_model_name: null,
    blank_comparison: null,
    blank_compared_at: null,
    ...row,
  } as Record<string, unknown>;
  const updates: Record<string, unknown>[] = [];
  let updateError: { message: string } | null = null;
  const table = {
    select: () => ({
      eq: () => ({
        maybeSingle: () => Promise.resolve({ data: { ...state }, error: null }),
      }),
    }),
    update: (values: Record<string, unknown>) => ({
      eq: () => {
        updates.push(values);
        if (!updateError) Object.assign(state, values);
        return Promise.resolve({ error: updateError });
      },
    }),
  };
  const files = {
    download: jest.fn().mockResolvedValue(Buffer.from('part')),
    uploadFile: jest
      .fn()
      .mockResolvedValue({ storagePath: 'u/p/bom-items/item-1/blank/1_forging.step' }),
    deleteFile: jest.fn().mockResolvedValue(undefined),
  };
  const bomItems = {
    findOne: jest.fn().mockResolvedValue(item),
    getProjectIdForBOM: jest.fn().mockResolvedValue('p'),
  };
  const service = new BlankModelService(
    bomItems as never,
    files as never,
    { getUserClient: () => ({ from: () => table }) } as never,
  );
  return {
    service,
    files,
    bomItems,
    updates,
    state,
    failUpdate: (message: string) => {
      updateError = { message };
    },
  };
}

describe('the blank a part is machined from', () => {
  let post: jest.SpyInstance;
  beforeEach(() => {
    post = jest.spyOn(cadEngineHttp, 'post').mockResolvedValue({ data: COMPARISON });
  });
  afterEach(() => jest.restoreAllMocks());

  it('a part with no blank says so with empty fields, not an error', async () => {
    expect(await setup().service.get('item-1', 'user-1', 'token')).toEqual({
      fileName: null,
      comparedAt: null,
      comparison: null,
      faces: null,
    });
  });

  it('keeps the blank beside the part, has the engine compare the two models, and keeps the comparison with the part', async () => {
    const t = setup();
    const result = await t.service.attach('item-1', FILE, 'user-1', 'token');

    const [url, form] = post.mock.calls[0] as [string, { getBuffer(): Buffer }];
    expect(url).toMatch(/\/analyze\/near-net$/);
    const sent = form.getBuffer().toString();
    expect(sent).toContain('name="target"; filename="part.step"');
    expect(sent).toContain('name="source"; filename="Forging.STEP"');

    expect(t.files.uploadFile).toHaveBeenCalledWith(
      expect.objectContaining({ originalname: 'Forging.STEP' }),
      'blank',
      'user-1',
      'p',
      'item-1',
    );
    expect(t.updates[0]).toMatchObject({
      blank_model_path: 'u/p/bom-items/item-1/blank/1_forging.step',
      blank_model_name: 'Forging.STEP',
      blank_comparison: COMPARISON,
    });
    expect(typeof t.updates[0]?.blank_compared_at).toBe('string');
    expect(result).toMatchObject({
      fileName: 'Forging.STEP',
      comparison: COMPARISON,
      faces: { asSupplied: 1, allowance: 2, cutFromSolid: 1, notRead: 0 },
    });
    expect(await t.service.get('item-1', 'user-1', 'token')).toMatchObject({
      fileName: 'Forging.STEP',
      faces: { asSupplied: 1, allowance: 2, cutFromSolid: 1, notRead: 0 },
    });
  });

  it('a part without its own STEP model is refused before anything is stored or sent', async () => {
    const t = setup({}, { id: 'item-1', bomId: 'bom-1', fileStepPath: null });
    await expect(
      t.service.attach('item-1', FILE, 'user-1', 'token'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(post).not.toHaveBeenCalled();
    expect(t.files.uploadFile).not.toHaveBeenCalled();
  });

  it('a blank the engine cannot compare is not kept: nothing is stored and the part is unchanged', async () => {
    post.mockRejectedValue({
      response: { status: 422, data: { detail: 'Reading Forging.STEP failed' } },
    });
    const t = setup();
    await expect(
      t.service.attach('item-1', FILE, 'user-1', 'token'),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(t.files.uploadFile).not.toHaveBeenCalled();
    expect(t.updates).toEqual([]);
  });

  it('an engine that does not answer is "try again", not a fault of the file', async () => {
    post.mockRejectedValue({ message: 'socket hang up' });
    await expect(
      setup().service.attach('item-1', FILE, 'user-1', 'token'),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    post.mockRejectedValue({
      response: { status: 429, data: { detail: 'The CAD engine is busy' } },
    });
    await expect(
      setup().service.attach('item-1', FILE, 'user-1', 'token'),
    ).rejects.toThrow('The CAD engine is busy');
  });

  it('two models that are not in one frame are kept with what the engine said, so the person sees why', async () => {
    const apart: BlankComparison = {
      comparison_version: 'near-net-1',
      aligned: false,
      misalignment: '100% of the finished part lies outside the blank',
      target_volume_mm3: 1,
      source_volume_mm3: 2,
    };
    post.mockResolvedValue({ data: apart });
    const result = await setup().service.attach('item-1', FILE, 'user-1', 'token');
    expect(result.comparison).toEqual(apart);
    expect(result.faces).toBeNull();
  });

  it('a new blank replaces the old one, whose file is removed from the store', async () => {
    const t = setup({
      blank_model_path: 'u/p/bom-items/item-1/blank/0_old.step',
      blank_model_name: 'old.step',
    });
    await t.service.attach('item-1', FILE, 'user-1', 'token');
    expect(t.files.deleteFile).toHaveBeenCalledWith(
      'u/p/bom-items/item-1/blank/0_old.step',
    );
    expect(t.state.blank_model_name).toBe('Forging.STEP');
  });

  it('a blank that could not be written on the part leaves no file behind and the old blank in place', async () => {
    const t = setup({
      blank_model_path: 'u/p/bom-items/item-1/blank/0_old.step',
      blank_model_name: 'old.step',
    });
    t.failUpdate('the database is down');
    await expect(t.service.attach('item-1', FILE, 'user-1', 'token')).rejects.toThrow(
      'could not be kept with the part',
    );
    expect(t.files.deleteFile).toHaveBeenCalledTimes(1);
    expect(t.files.deleteFile).toHaveBeenCalledWith(
      'u/p/bom-items/item-1/blank/1_forging.step',
    );
    expect(t.state.blank_model_path).toBe('u/p/bom-items/item-1/blank/0_old.step');
  });

  it('removing the blank clears the part and removes the file', async () => {
    const t = setup({
      blank_model_path: 'u/p/bom-items/item-1/blank/0_old.step',
      blank_model_name: 'old.step',
      blank_comparison: COMPARISON,
      blank_compared_at: '2026-12-03T00:00:00Z',
    });
    await t.service.remove('item-1', 'user-1', 'token');
    expect(await t.service.get('item-1', 'user-1', 'token')).toEqual({
      fileName: null,
      comparedAt: null,
      comparison: null,
      faces: null,
    });
    expect(t.updates[0]).toEqual({
      blank_model_path: null,
      blank_model_name: null,
      blank_comparison: null,
      blank_compared_at: null,
    });
    expect(t.files.deleteFile).toHaveBeenCalledWith(
      'u/p/bom-items/item-1/blank/0_old.step',
    );
  });

  it('a part of another organization is not found: the part is read as the caller before anything else', async () => {
    const t = setup();
    t.bomItems.findOne.mockRejectedValue(new NotFoundException('BOM item not found'));
    await expect(t.service.get('item-1', 'user-1', 'token')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      t.service.attach('item-1', FILE, 'user-1', 'token'),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(t.service.remove('item-1', 'user-1', 'token')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(post).not.toHaveBeenCalled();
  });
});

describe('trustedComparison', () => {
  const {
    trustedComparison,
    // eslint-disable-next-line @typescript-eslint/no-require-imports
  } = require('../../../../modules/bom-items/services/blank-model.service');
  const aligned = {
    comparison_version: 'near-net-2',
    aligned: true,
    misalignment: null,
    source_volume_mm3: 14347,
    target_volume_mm3: 9000,
  };
  it('keeps a comparison that read both volumes', () => {
    expect(trustedComparison(aligned)).toBe(aligned);
  });
  it('says a comparison without a readable volume is not aligned, and why', () => {
    for (const bad of [
      { source_volume_mm3: undefined },
      { target_volume_mm3: null },
      { source_volume_mm3: NaN },
      { target_volume_mm3: 0 },
    ]) {
      const out = trustedComparison({ ...aligned, ...bad });
      expect(out.aligned).toBe(false);
      expect(out.misalignment).toContain('could not be read');
    }
  });
  it('leaves a comparison that was already not aligned, and none, as they are', () => {
    const not = { ...aligned, aligned: false, misalignment: 'not in one frame' };
    expect(trustedComparison(not)).toBe(not);
    expect(trustedComparison(null)).toBeNull();
  });
});
