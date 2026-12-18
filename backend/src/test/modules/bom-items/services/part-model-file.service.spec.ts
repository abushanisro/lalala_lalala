import { UnprocessableEntityException } from '@nestjs/common';

import { cadEngineHttp } from '../../../../common/resilience/engine-http';
import { PartModelFileService } from '../../../../modules/bom-items/services/part-model-file.service';
import { StepConverterService } from '../../../../modules/bom-items/services/step-converter.service';

import type { CADAnalysisService } from '../../../../modules/bom-items/services/cad-analysis.service';
import type { FileStorageService } from '../../../../modules/bom-items/services/file-storage.service';

const STL_REPORT = {
  format: 'stl',
  unit: 'mm',
  triangles: 120,
  faces: 7,
  faces_by_kind: { cylinder: 1, plane: 6 },
  volume_mm3: 6898.41,
  mesh_volume_mm3: 6901.33,
  max_tolerance_mm: 0.00002,
  pieces_left_flat: 0,
};
const engineError = (status: number, body: unknown = {}) =>
  Object.assign(new Error('engine'), {
    response: { status, data: Buffer.from(JSON.stringify(body)), headers: {} },
  });

function setup() {
  const stored: {
    originalname: string;
    mimetype: string;
    size: number;
    buffer: Buffer;
  }[] = [];
  const warmed: string[] = [];
  const files = {
    uploadFile: (file: {
      originalname: string;
      mimetype: string;
      size: number;
      buffer: Buffer;
    }) => {
      stored.push(file);
      return Promise.resolve({
        storagePath: `u/p/bom-items/item-1/3d/1796100038159_${file.originalname}`,
      });
    },
  } as unknown as FileStorageService;
  const analysis = {
    prewarmCache: (_bytes: Buffer, name: string) => warmed.push(name),
  } as unknown as CADAnalysisService;
  const service = new PartModelFileService(
    files,
    new StepConverterService({
      get: (_key: string, fallback: string) => fallback,
    } as never),
    analysis,
  );
  return { service, stored, warmed };
}
const file = (name: string, content: string) => ({
  fieldname: 'file3d',
  originalname: name,
  encoding: '7bit',
  mimetype: 'application/octet-stream',
  size: content.length,
  buffer: Buffer.from(content),
});

function engineConverts() {
  const routes: string[] = [];
  jest.spyOn(cadEngineHttp, 'post').mockImplementation((async (url: string) => {
    routes.push(url.slice(url.indexOf('/', url.indexOf('//') + 2)));
    return {
      data: Buffer.from('ISO-10303-21; rebuilt'),
      headers: { 'x-conversion-report': JSON.stringify(STL_REPORT) },
    };
  }) as never);
  return routes;
}

afterEach(() => jest.restoreAllMocks());

describe('PartModelFileService', () => {
  it('stores a STEP file as it is, as what the part shows and what it is analysed from', async () => {
    const post = jest.spyOn(cadEngineHttp, 'post');
    const { service, stored, warmed } = setup();
    const kept = await service.store(
      file('bracket.step', 'ISO-10303-21;'),
      'user-1',
      'project-1',
      'item-1',
    );
    expect(post).not.toHaveBeenCalled();
    expect(stored.map((f) => f.originalname)).toEqual(['bracket.step']);
    expect(kept).toEqual({
      file3dPath: 'u/p/bom-items/item-1/3d/1796100038159_bracket.step',
      fileStepPath: 'u/p/bom-items/item-1/3d/1796100038159_bracket.step',
    });
    expect(warmed).toEqual(['bracket.step']);
  });

  it("converts an STL mesh and keeps the STEP made from it as the part's model", async () => {
    const routes = engineConverts();
    const { service, stored, warmed } = setup();
    const kept = await service.store(
      file('Bracket.STL', 'solid mesh'),
      'user-1',
      'project-1',
      'item-1',
    );
    expect(routes).toEqual(['/convert/mesh-to-step']);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      originalname: 'Bracket.step',
      mimetype: 'application/step',
      size: 'ISO-10303-21; rebuilt'.length,
    });
    expect(stored[0]!.buffer.toString()).toBe('ISO-10303-21; rebuilt');
    expect(kept.file3dPath).toBe(kept.fileStepPath);
    expect(kept.fileStepPath).toMatch(/Bracket\.step$/);
    expect(warmed).toEqual(['Bracket.step']);
  });

  it('converts a Parasolid file put on one part by the same door', async () => {
    const routes = engineConverts();
    const { service, stored } = setup();
    await service.store(
      file('cover.x_t', '**ABCDEFGHIJKLMNOPQRSTUVWXYZ'),
      'user-1',
      'project-1',
      'item-1',
    );
    expect(routes).toEqual(['/convert/parasolid-to-step']);
    expect(stored[0]!.originalname).toBe('cover.step');
  });

  it('gives a dropped file as the STEP that is analysed, with what the engine says of the solid it built', async () => {
    engineConverts();
    const { service } = setup();
    const model = await service.asStep(file('bracket.stl', 'solid mesh'));
    expect(model.name).toBe('bracket.step');
    expect(model.buffer.toString()).toBe('ISO-10303-21; rebuilt');
    expect(model.converted).toMatchObject({
      from: 'stl',
      faces: 7,
      mesh: {
        triangles: 120,
        unit: 'mm',
        exactFaces: 7,
        freeFormFaces: 0,
        piecesLeftFlat: 0,
        volumeMm3: 6898.41,
        meshVolumeMm3: 6901.33,
      },
    });
    const step = file('bracket.step', 'ISO-10303-21;');
    expect(await service.asStep(step)).toEqual({
      name: 'bracket.step',
      buffer: step.buffer,
    });
  });

  it('converts the same bytes once: a dropped file is measured, analysed and then stored', async () => {
    const routes = engineConverts();
    const { service } = setup();
    const dropped = file('bracket.stl', 'solid mesh');
    await service.asStep(dropped);
    await service.asStep(dropped);
    await service.store(dropped, 'user-1', 'project-1', 'item-1');
    expect(routes).toHaveLength(1);
    await service.asStep(file('other.stl', 'another mesh'));
    expect(routes).toHaveLength(2);
  });

  it("answers a mesh the engine does not convert with the engine's own reason, and asks again the next time", async () => {
    const open =
      'The mesh is not a closed skin (4 edges with a triangle on one side only), so it has no volume to cost a part from. Export the part again as a solid (watertight) STL, or as STEP.';
    const post = jest
      .spyOn(cadEngineHttp, 'post')
      .mockRejectedValue(
        engineError(422, { detail: { code: 'not_closed', message: open } }),
      );
    const { service, stored } = setup();
    await expect(
      service.store(file('scan.stl', 'solid mesh'), 'user-1', 'project-1', 'item-1'),
    ).rejects.toThrow(
      new UnprocessableEntityException(
        `scan.stl could not be converted from STL: ${open}`,
      ),
    );
    expect(stored).toEqual([]);
    await expect(service.asStep(file('scan.stl', 'solid mesh'))).rejects.toThrow(
      UnprocessableEntityException,
    );
    expect(post).toHaveBeenCalledTimes(2);
  });

  it("says so when this installation's engine does not read meshes yet", async () => {
    jest
      .spyOn(cadEngineHttp, 'post')
      .mockRejectedValue(engineError(404, { detail: 'Not Found' }));
    const { service } = setup();
    await expect(service.asStep(file('bracket.stl', 'solid mesh'))).rejects.toThrow(
      "bracket.stl is an STL mesh, and this installation's CAD engine cannot read one yet. Export the part as STEP (AP242) and upload that.",
    );
  });

  it('lets an engine that is down fail the request as an outage, not as a verdict on the file', async () => {
    jest
      .spyOn(cadEngineHttp, 'post')
      .mockRejectedValue(
        Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
      );
    const { service } = setup();
    await expect(service.asStep(file('bracket.stl', 'solid mesh'))).rejects.toThrow(
      'connect ECONNREFUSED',
    );
  });

  it('knows which files the engine analyses', () => {
    const { service } = setup();
    expect(
      ['a.step', 'a.STP', 'a.stl', 'a.x_t', 'a.x_b', 'a.iges', 'a.obj', 'a.sldprt'].map(
        (name) => service.isAnalysable(name),
      ),
    ).toEqual([true, true, true, true, true, false, false, false]);
    expect(service.analysableExtensions()).toEqual(['step', 'stp', 'x_t', 'x_b', 'stl']);
  });
});
