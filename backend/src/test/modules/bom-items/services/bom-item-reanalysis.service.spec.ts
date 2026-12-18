import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';

import { BomItemReanalysisService } from '../../../../modules/bom-items/services/bom-item-reanalysis.service';

import type { BOMItemsService } from '../../../../modules/bom-items/bom-items.service';
import type { AutoFillService } from '../../../../modules/bom-items/services/auto-fill.service';
import type { FileStorageService } from '../../../../modules/bom-items/services/file-storage.service';
import type { PartModelFileService } from '../../../../modules/bom-items/services/part-model-file.service';
import type { PlasticPullDirectionService } from '../../../../modules/bom-items/services/plastic-pull-direction.service';
import type { PcbBoardAnalysisService } from '../../../../modules/bom-items/costing/pcb/board-graph/pcb-board-analysis.service';
import type { FeatureToleranceService } from '../../../../modules/bom-items/services/feature-tolerance.service';

const NO_READING = {
  drawingReadingView: () => Promise.resolve(null),
} as unknown as FeatureToleranceService;

const ITEM = {
  id: 'item-1',
  partNumber: 'P-1',
  scenarioOverrides: {},
  fileStepPath: 'u/p/bom-items/item-1/3d/1793473277903_1793473277814_shaft.step',
  file3dPath: 'u/p/bom-items/item-1/3d/1793473277903_shaft.stl',
  file2dPath: 'u/p/bom-items/item-1/2d/1785955156597_shaft.pdf',
};

function serviceReading(download: (path: string) => Promise<Buffer | null>) {
  const asked: string[] = [];
  const items = {
    findOne: () => Promise.resolve(ITEM),
    update: () => Promise.resolve({}),
  } as unknown as BOMItemsService;
  const files = {
    download: (path: string) => {
      asked.push(path);
      return download(path);
    },
  } as unknown as FileStorageService;
  const autoFill = {
    familyHintForProcessGroup: () => undefined,
    analyzeDrawing: () => Promise.resolve({}),
  } as unknown as AutoFillService;
  const service = new BomItemReanalysisService(
    items,
    files,
    autoFill,
    {} as unknown as PartModelFileService,
    {} as unknown as PlasticPullDirectionService,
    {} as unknown as PcbBoardAnalysisService,
    NO_READING,
  );
  return { service, asked };
}
const nothingStored = () => Promise.resolve(null);

describe('BomItemReanalysisService: the stored file', () => {
  it('names the missing file and says to upload it again, instead of "failed to download"', async () => {
    const { service, asked } = serviceReading(nothingStored);
    await expect(service.reanalyze('item-1', 'user-1', 'token')).rejects.toThrow(
      new NotFoundException(
        "This part's 3D model (shaft.step) is not in file storage, so it cannot be analysed. Upload the file again on the part.",
      ),
    );
    expect(asked).toEqual([ITEM.fileStepPath]);
  });

  it('says the same for a missing drawing', async () => {
    const { service } = serviceReading(nothingStored);
    await expect(service.analyzeDrawing('item-1', 'user-1', 'token')).rejects.toThrow(
      "This part's 2D drawing (shaft.pdf) is not in file storage",
    );
  });

  it('reports a storage outage as one, not as a missing file', async () => {
    const { service } = serviceReading(() =>
      Promise.reject(new Error('connect ECONNREFUSED 127.0.0.1:8333')),
    );
    await expect(service.reanalyze('item-1', 'user-1', 'token')).rejects.toThrow(
      ServiceUnavailableException,
    );
  });
});

describe('BomItemReanalysisService: the board files', () => {
  const BOARD = 'u/p/bom-items/item-2/board/1793473277903_fl285182.zip';
  const MEASURED = {
    extractionVersion: 'pcb_v1' as const,
    source: 'board_files' as const,
    sourceName: 'fl285182.zip',
    graph: { outline: { lengthMm: 273.7, widthMm: 170.7 }, layers: 2 },
    filesReport: [],
  };

  function boardService(item: Record<string, unknown>) {
    const updates: Array<Record<string, unknown>> = [];
    const items = {
      findOne: () => Promise.resolve(item),
      update: (_id: string, data: Record<string, unknown>) => {
        updates.push(data);
        return Promise.resolve(data);
      },
    } as unknown as BOMItemsService;
    const files = {
      download: () => Promise.resolve(Buffer.from('zip')),
    } as unknown as FileStorageService;
    const analyzed: string[] = [];
    const autoFill = {
      familyHintForProcessGroup: () => undefined,
      analyzeAndSuggest: (_b: Buffer, name: string) => {
        analyzed.push(name);
        return Promise.resolve({
          geometry: {
            boundingBox: { length: 0, width: 0, height: 0 },
            weight: 0,
            volume: 0,
            surfaceArea: 0,
          },
          suggestions: {},
          featureGraph: {
            classification: { family: 'sheet_metal' },
            summary: { holes: 3 },
          },
        });
      },
    } as unknown as AutoFillService;
    const pull = {
      get: () => Promise.resolve({ axis: null }),
    } as unknown as PlasticPullDirectionService;
    const boards = {
      measure: (path: string) =>
        path === BOARD
          ? Promise.resolve(MEASURED)
          : Promise.reject(new Error(`no ${path}`)),
    } as unknown as PcbBoardAnalysisService;
    return {
      service: new BomItemReanalysisService(
        items,
        files,
        autoFill,
        {
          partOfAssembly: () => Promise.resolve(null),
        } as unknown as PartModelFileService,
        pull,
        boards,
        NO_READING,
      ),
      updates,
      analyzed,
    };
  }

  it('stores the measurement as the analysis of a part with board files and no 3D model, with the outline as its length and width', async () => {
    const { service, updates, analyzed } = boardService({
      id: 'item-2',
      partNumber: 'FL285182',
      scenarioOverrides: {},
      fileBoardPath: BOARD,
    });
    await service.reanalyze('item-2', 'user-1', 'token');
    expect(analyzed).toEqual([]);
    expect(updates).toEqual([
      {
        featureGraph: { summary: { pcbGeometry: MEASURED } },
        maxLength: 273.7,
        maxWidth: 170.7,
      },
    ]);
  });

  it("lays the board measurement into the 3D model's analysis when the part has both", async () => {
    const { service, updates, analyzed } = boardService({
      ...ITEM,
      id: 'item-2',
      fileBoardPath: BOARD,
    });
    await service.reanalyze('item-2', 'user-1', 'token');
    expect(analyzed).toEqual(['1793473277903_1793473277814_shaft.step']);
    expect(
      (updates[0]!.featureGraph as { summary: Record<string, unknown> }).summary,
    ).toEqual({ holes: 3, pcbGeometry: MEASURED });
    expect(
      (updates[0]!.featureGraph as { analysed_model?: string }).analysed_model,
    ).toMatch(/1793473277903_1793473277814_shaft\.step$/);
  });

  it('asks for a 3D model, a drawing or the board files when the part has none', async () => {
    const { service } = boardService({
      id: 'item-3',
      partNumber: 'P-3',
      scenarioOverrides: {},
    });
    await expect(service.reanalyze('item-3', 'user-1', 'token')).rejects.toThrow(
      "No 3D file, drawing or board files found for this item — upload a STEP file, its drawing or the board's Gerber set first",
    );
  });
});

describe('BomItemReanalysisService: a part with only its drawing', () => {
  const RING = {
    kind: 'turned' as const,
    segments: [{ diameterMm: 74, lengthMm: 8 }],
    boreDiameterMm: 62,
  };
  function drawingService(
    processGroup: string | undefined,
    shape: unknown,
    hint?: string,
  ) {
    const updates: Array<Record<string, unknown>> = [];
    const item = {
      id: 'item-4',
      partNumber: 'P-4',
      scenarioOverrides: processGroup ? { processGroup } : {},
      file2dPath: 'u/p/bom-items/item-4/2d/1_ring.pdf',
    };
    const items = {
      findOne: () => Promise.resolve(item),
      update: (_id: string, data: Record<string, unknown>) => {
        updates.push(data);
        return Promise.resolve(data);
      },
    } as unknown as BOMItemsService;
    const files = {
      download: () => Promise.reject(new Error('no file is read')),
    } as unknown as FileStorageService;
    const autoFill = {
      familyHintForProcessGroup: () => hint,
    } as unknown as AutoFillService;
    const drawings = {
      drawingReadingView: () =>
        Promise.resolve({
          shape,
          holes: [{ diameterMm: 3.2, depthMm: null, count: 2, thread: null }],
        }),
    } as unknown as FeatureToleranceService;
    return {
      service: new BomItemReanalysisService(
        items,
        files,
        autoFill,
        {} as unknown as PartModelFileService,
        {} as PlasticPullDirectionService,
        {} as PcbBoardAnalysisService,
        drawings,
      ),
      updates,
    };
  }

  it('stores the measured ring as a turned part: volume, surface area, size, holes and its bore', async () => {
    const { service, updates } = drawingService('Machining', RING, 'machined');
    await service.reanalyze('item-4', 'user-1', 'token');
    const stored = updates[0]!;
    expect(stored['volume']).toBeCloseTo(10125.5, 1);
    expect([stored['maxLength'], stored['maxWidth'], stored['maxHeight']]).toEqual([
      8, 74, 74,
    ]);
    expect(stored['familyClassification']).toBe('turned');
    expect(stored['holeCount']).toBe(3);
    const graph = stored['featureGraph'] as {
      summary: Record<string, unknown>;
      machining_features: unknown;
      classification: { source: string };
    };
    expect(graph.classification.source).toBe('drawing');
    expect(graph.summary['holeGroups']).toEqual([
      { id: 'hole_d3.2_c2', diameter_mm: 3.2, count: 2, depth_mm: 8 },
      { id: 'hole_d62_c1', diameter_mm: 62, count: 1, depth_mm: 8 },
    ]);
    const edges = Math.PI * (2 * 74 + 2 * 62) + 2 * 2 * Math.PI * 3.2;
    expect(graph.machining_features).toEqual({
      edges: {
        sharp_edge_length_mm: Number(edges.toFixed(2)),
        total_edge_length_mm: Number(edges.toFixed(2)),
      },
      stock: { bore: { diameter_mm: 62 }, axis_source: 'turned' },
    });
  });

  it('is milled when the process is machining and the form is a block', async () => {
    const { service, updates } = drawingService(
      'Machining',
      { kind: 'block', lengthMm: 100, widthMm: 50, heightMm: 20 },
      'machined',
    );
    await service.reanalyze('item-4', 'user-1', 'token');
    expect(updates[0]!['familyClassification']).toBe('milled');
  });

  it('says so, and stores nothing, when the drawing does not dimension the overall form', async () => {
    const { service, updates } = drawingService('Machining', null, 'machined');
    await expect(service.reanalyze('item-4', 'user-1', 'token')).rejects.toThrow(
      "its drawing does not dimension the part's overall form",
    );
    expect(updates).toEqual([]);
  });
});

describe('BomItemReanalysisService: a part that holds only an STL mesh', () => {
  const MESH = 'u/p/bom-items/item-4/3d/1793473277903_bracket.stl';
  const STEP = 'u/p/bom-items/item-4/3d/1796100038159_bracket.step';

  it("keeps the STEP made from the mesh as the part's model, and analyses that", async () => {
    const updates: Array<Record<string, unknown>> = [];
    const asked: string[] = [];
    const analyzed: string[] = [];
    const stored: string[] = [];
    const items = {
      findOne: () =>
        Promise.resolve({
          id: 'item-4',
          bomId: 'bom-1',
          partNumber: 'P-4',
          scenarioOverrides: {},
          file3dPath: MESH,
        }),
      getProjectIdForBOM: () => Promise.resolve('project-1'),
      update: (_id: string, data: Record<string, unknown>) => {
        updates.push(data);
        return Promise.resolve(data);
      },
    } as unknown as BOMItemsService;
    const files = {
      download: (path: string) => {
        asked.push(path);
        return Promise.resolve(
          Buffer.from(path.endsWith('.step') ? 'ISO-10303-21;' : 'solid mesh'),
        );
      },
    } as unknown as FileStorageService;
    const autoFill = {
      familyHintForProcessGroup: () => undefined,
      analyzeAndSuggest: (bytes: Buffer, name: string) => {
        analyzed.push(`${name}:${bytes.toString()}`);
        return Promise.resolve({
          geometry: {
            boundingBox: { length: 0, width: 0, height: 0 },
            weight: 0,
            volume: 0,
            surfaceArea: 0,
          },
          suggestions: {},
          featureGraph: { summary: {} },
        });
      },
    } as unknown as AutoFillService;
    const modelFiles = {
      store: (
        file: { originalname: string },
        userId: string,
        projectId: string,
        itemId: string,
      ) => {
        stored.push(`${file.originalname} by ${userId} in ${projectId} on ${itemId}`);
        return Promise.resolve({ file3dPath: STEP, fileStepPath: STEP });
      },
      partOfAssembly: () => Promise.resolve(null),
    } as unknown as PartModelFileService;
    const pull = {
      get: () => Promise.resolve({ axis: null }),
    } as unknown as PlasticPullDirectionService;
    const service = new BomItemReanalysisService(
      items,
      files,
      autoFill,
      modelFiles,
      pull,
      {} as unknown as PcbBoardAnalysisService,
      NO_READING,
    );

    await service.reanalyze('item-4', 'user-1', 'token');

    expect(stored).toEqual(['bracket.stl by user-1 in project-1 on item-4']);
    expect(updates[0]).toEqual({ file3dPath: STEP, fileStepPath: STEP });
    expect(asked).toEqual([MESH, STEP]);
    expect(analyzed).toEqual(['1796100038159_bracket.step:ISO-10303-21;']);
  });
});

describe('BomItemReanalysisService: a model file that is the part with its hardware fitted', () => {
  const ASSEMBLY = 'u/p/bom-items/item-9/3d/1700000000000_housing_assembly.stp';
  const OWN = 'u/p/bom-items/item-9/3d/1700000009999_housing_assembly.stp';
  const FITTED = [
    { name: 'INSERT 8-32', quantity: 38 },
    { name: 'PIN DOWEL', quantity: 5 },
  ];

  function world(part: 'own' | 'none' | 'fails', item: Record<string, unknown> = {}) {
    const updates: Array<Record<string, unknown>> = [];
    const analyzed: string[] = [];
    const stored: string[] = [];
    const state = {
      id: 'item-9',
      bomId: 'bom-1',
      partNumber: 'P-9',
      scenarioOverrides: {},
      file3dPath: ASSEMBLY,
      fileStepPath: ASSEMBLY,
      ...item,
    };
    const items = {
      findOne: () => Promise.resolve(state),
      getProjectIdForBOM: () => Promise.resolve('project-1'),
      update: (_id: string, data: Record<string, unknown>) => {
        updates.push(data);
        return Promise.resolve(data);
      },
    } as unknown as BOMItemsService;
    const files = {
      download: (path: string) => Promise.resolve(Buffer.from(`bytes of ${path}`)),
    } as unknown as FileStorageService;
    const autoFill = {
      familyHintForProcessGroup: () => undefined,
      analyzeAndSuggest: (bytes: Buffer, name: string) => {
        analyzed.push(`${name}:${bytes.toString()}`);
        return Promise.resolve({
          geometry: {
            boundingBox: { length: 0, width: 0, height: 0 },
            weight: 0,
            volume: 0,
            surfaceArea: 0,
          },
          suggestions: {},
          featureGraph: { classification: { family: 'milled' }, summary: { holes: 266 } },
        });
      },
    } as unknown as AutoFillService;
    const modelFiles = {
      partOfAssembly: jest.fn(() =>
        part === 'fails'
          ? Promise.reject(new Error('engine restarting'))
          : Promise.resolve(
              part === 'own'
                ? {
                    id: '0:1',
                    name: 'HOUSING',
                    fitted: FITTED,
                    bytes: Buffer.from('the housing alone'),
                  }
                : null,
            ),
      ),
      store: (file: { originalname: string; buffer: Buffer }) => {
        stored.push(`${file.originalname}:${file.buffer.toString()}`);
        return Promise.resolve({ file3dPath: OWN, fileStepPath: OWN });
      },
    };
    const pull = {
      get: () => Promise.resolve({ axis: null }),
    } as unknown as PlasticPullDirectionService;
    const service = new BomItemReanalysisService(
      items,
      files,
      autoFill,
      modelFiles as unknown as PartModelFileService,
      pull,
      {} as unknown as PcbBoardAnalysisService,
      NO_READING,
    );
    return { service, updates, analyzed, stored, modelFiles };
  }
  const summaryOf = (updates: Array<Record<string, unknown>>) =>
    (updates.at(-1)!.featureGraph as { summary: Record<string, unknown> }).summary;

  it("keeps the part's own body as its model, analyses that, and keeps what was fitted beside the analysis", async () => {
    const { service, updates, analyzed, stored, modelFiles } = world('own');
    await service.reanalyze('item-9', 'user-1', 'token');
    expect(modelFiles.partOfAssembly).toHaveBeenCalledWith(
      'housing_assembly.stp',
      Buffer.from(`bytes of ${ASSEMBLY}`),
    );
    expect(stored).toEqual(['housing_assembly.stp:the housing alone']);
    expect(updates[0]).toEqual({
      file3dPath: OWN,
      fileStepPath: OWN,
      featureGraph: {
        summary: { fittedItems: { model: OWN, part: 'HOUSING', items: FITTED } },
      },
    });
    expect(analyzed).toEqual(['1700000009999_housing_assembly.stp:the housing alone']);
    expect(summaryOf(updates)).toEqual({
      holes: 266,
      fittedItems: { model: OWN, part: 'HOUSING', items: FITTED },
    });
  });

  it('leaves a file that is one part, or an assembly no part of which is nearly all of it, as it is', async () => {
    const { service, updates, analyzed, stored } = world('none');
    await service.reanalyze('item-9', 'user-1', 'token');
    expect(stored).toEqual([]);
    expect(analyzed).toEqual([`1700000000000_housing_assembly.stp:bytes of ${ASSEMBLY}`]);
    expect(summaryOf(updates)).toEqual({ holes: 266 });
  });

  it('still analyses the part, from the whole file, when the engine cannot say what the file holds', async () => {
    const { service, analyzed, stored } = world('fails');
    await service.reanalyze('item-9', 'user-1', 'token');
    expect(stored).toEqual([]);
    expect(analyzed).toEqual([`1700000000000_housing_assembly.stp:bytes of ${ASSEMBLY}`]);
  });

  it('keeps what was fitted through a later analysis of the same file, and drops it with another file', async () => {
    const fittedItems = { model: OWN, part: 'HOUSING', items: FITTED };
    const same = world('none', {
      file3dPath: OWN,
      fileStepPath: OWN,
      featureGraph: { summary: { fittedItems } },
    });
    await same.service.reanalyze('item-9', 'user-1', 'token');
    expect(summaryOf(same.updates)).toEqual({ holes: 266, fittedItems });
    const other = world('none', { featureGraph: { summary: { fittedItems } } });
    await other.service.reanalyze('item-9', 'user-1', 'token');
    expect(summaryOf(other.updates)).toEqual({ holes: 266 });
  });
});
