import { AutoFillService } from '../../../../modules/bom-items/services/auto-fill.service';

interface Priv {
  extractGeometryFromCADResult: (cad: unknown) => unknown;
  sanitizeGeometry: (geo: unknown) => unknown;
  buildFeatureGraph: (
    geo: unknown,
    family: { family: string | null; confidence: number | null },
    cad: unknown,
  ) => { summary: Record<string, unknown> };
}
const svc = new AutoFillService({} as never, {} as never) as unknown as Priv;

const features = {
  extraction_version: 'pcb-step-1',
  board: {
    thickness_mm: 1.6,
    length_mm: 100,
    width_mm: 80,
    area_mm2: 8000,
    perimeter_mm: 360,
    normal: [0, 0, 1],
  },
  holes: [
    { diameter_mm: 0.8, count: 6 },
    { diameter_mm: 3.2, count: 4 },
  ],
  cutouts: [{ perimeter_mm: 48 }],
  components: { top: 3, bottom: 1 },
  unresolved: [],
};
const summaryOf = (family: string, f: Record<string, unknown>) => {
  const cad = {
    geometry_features: {
      manufacturing_features: {
        manufacturing_intelligence: { detected_family: family, features: f },
      },
    },
  };
  const geo = svc.sanitizeGeometry(svc.extractGeometryFromCADResult(cad));
  return svc.buildFeatureGraph(geo, { family, confidence: 1 }, cad).summary;
};

describe('feature_graph.summary.pcbModelGeometry', () => {
  it('carries the board, its holes, cutouts and the parts on each side as the engine measured them', () => {
    expect(summaryOf('pcb', features).pcbModelGeometry).toEqual({
      extractionVersion: 'pcb-step-1',
      board: features.board,
      holes: features.holes,
      cutouts: features.cutouts,
      components: { top: 3, bottom: 1 },
      unresolved: [],
    });
  });

  it('says when the model shows no board, and is absent for another family', () => {
    expect(
      summaryOf('pcb', {
        extraction_version: 'pcb-step-1',
        board: null,
        holes: [],
        cutouts: [],
        components: null,
        unresolved: ['no board found'],
      }).pcbModelGeometry,
    ).toMatchObject({ board: null, unresolved: ['no board found'] });
    expect(summaryOf('milled', features).pcbModelGeometry).toBeUndefined();
  });
});
