import { readFileSync } from 'fs';
import { join } from 'path';

import {
  CAM_PLANNING_VERSION,
  compositeRouterOf,
  CLASSIFICATION_VERSION,
  MACHINING_FEATURES_VERSION,
  appliedCostStatusOf,
  blocksApply,
  camFingerprint,
  costedFromFingerprint,
  camRequired,
  camStatusOf,
  castingStatusOf,
  deriveAnalysisStatus,
  analysisOfAnotherModel,
  type AnalysisStatusInput,
} from './analysis-status';
import { CAM_FEATURE_VERSION, laminateProgramsOf } from './costing/cam/cam-time';
import { COMPOSITES_EXTRACTION_VERSION } from './costing/composites/composites-route';

const CURRENT = 4;
const analysed = (
  family: string,
  version = CURRENT,
): AnalysisStatusInput['featureGraph'] => ({
  classification: { family },
  feature_graph_version: version,
  machining_features_version: MACHINING_FEATURES_VERSION,
});
const part = (over: Partial<AnalysisStatusInput> = {}): AnalysisStatusInput => ({
  file3dPath: 'org/part.step',
  featureGraph: analysed('milled'),
  ...over,
});

describe('deriveAnalysisStatus', () => {
  it('a part with a current feature graph is ready', () => {
    expect(deriveAnalysisStatus(part(), 'none', CURRENT)).toEqual({
      cad: 'ready',
      drawing: 'not_required',
      casting: 'not_required',
      cam: 'not_required',
      cost: 'not_required',
      ready: true,
      missing: [],
    });
  });

  it('a part with a 3D file and no feature graph needs the CAD features', () => {
    const s = deriveAnalysisStatus(part({ featureGraph: null }), 'none', CURRENT);
    expect(s).toMatchObject({ cad: 'none', ready: false, missing: ['cad_features'] });
  });

  it('a feature graph without a classification is not an analysis (geometry only, or a cache)', () => {
    const s = deriveAnalysisStatus(
      part({ featureGraph: { feature_graph_version: CURRENT } }),
      'none',
      CURRENT,
    );
    expect(s).toMatchObject({ cad: 'none', ready: false });
  });

  it('a feature graph from an older engine is stale, and an unversioned one too', () => {
    expect(
      deriveAnalysisStatus(
        part({ featureGraph: analysed('milled', 3) }),
        'none',
        CURRENT,
      ),
    ).toMatchObject({ cad: 'stale', ready: false, missing: ['cad_features'] });
    expect(
      deriveAnalysisStatus(
        part({ featureGraph: { classification: { family: 'milled' } } }),
        'none',
        CURRENT,
      ).cad,
    ).toBe('stale');
  });

  it('an analysis of another model file is stale: a part whose model was replaced is analysed again', () => {
    const kept = (over: Record<string, unknown>) => ({ ...analysed('milled'), ...over });
    expect(
      deriveAnalysisStatus(
        part({
          file3dPath: 'org/2000000000000_right.stl',
          fileStepPath: 'org/2000000000000_right.step',
          featureGraph: kept({ analysed_model: 'org/1000000000000_wrong.step' }),
        }),
        'none',
        CURRENT,
      ).cad,
    ).toBe('stale');
    expect(
      deriveAnalysisStatus(
        part({
          file3dPath: 'org/2000000000000_right.stl',
          fileStepPath: 'org/2000000000000_right.step',
          featureGraph: kept({ analysed_model: 'org/2000000000000_right.step' }),
        }),
        'none',
        CURRENT,
      ).cad,
    ).toBe('ready');
    expect(
      deriveAnalysisStatus(
        part({
          file3dPath: 'org/2000000000000_right.stl',
          featureGraph: kept({ analysed_model: 'org/2000000000000_right.stl' }),
        }),
        'none',
        CURRENT,
      ).cad,
    ).toBe('ready');
  });

  it("an analysis made before analyses said their file is stale when it was made before the part's file was stored, and is left alone otherwise", () => {
    const at = (iso: string) => ({ ...analysed('milled'), analyzed_at: iso });
    const stored = Date.parse('2026-12-16T05:05:11.696Z');
    const model = `org/p/bom-items/I1/3d/${stored}_housing.step`;
    expect(analysisOfAnotherModel(at('2026-12-16T04:32:20.303Z'), model)).toBe(true);
    expect(
      deriveAnalysisStatus(
        part({ file3dPath: model, featureGraph: at('2026-12-16T04:32:20.303Z') }),
        'none',
        CURRENT,
      ).cad,
    ).toBe('stale');
    expect(
      deriveAnalysisStatus(
        part({ file3dPath: model, featureGraph: at('2026-12-16T05:06:00.000Z') }),
        'none',
        CURRENT,
      ).cad,
    ).toBe('ready');
    expect(analysisOfAnotherModel(at('2020-01-01T00:00:00.000Z'), 'org/part.step')).toBe(
      false,
    );
    expect(analysisOfAnotherModel(analysed('milled'), model)).toBe(false);
    expect(analysisOfAnotherModel(at('2020-01-01T00:00:00.000Z'), null)).toBe(false);
    expect(analysisOfAnotherModel(null, model)).toBe(false);
    expect(deriveAnalysisStatus(part(), 'none', CURRENT).cad).toBe('ready');
  });

  it("features from another process's extractor are stale; a 2-Model Machining part analysed as machined is its own analysis", () => {
    expect(
      deriveAnalysisStatus(part({ chosenFamilyHint: 'die_cast' }), 'none', CURRENT).cad,
    ).toBe('stale');
    expect(
      deriveAnalysisStatus(part({ chosenFamilyHint: 'two_model' }), 'none', CURRENT),
    ).toMatchObject({ cad: 'ready', ready: true });
    expect(
      deriveAnalysisStatus(
        part({ chosenFamilyHint: 'two_model', featureGraph: analysed('turned') }),
        'none',
        CURRENT,
      ).cad,
    ).toBe('ready');
    expect(
      deriveAnalysisStatus(
        part({ chosenFamilyHint: 'two_model', featureGraph: analysed('sand_cast') }),
        'none',
        CURRENT,
      ).cad,
    ).toBe('stale');
  });

  it('a Machining part (hint machined) analysed as any machining family is its own analysis; analysed as another process it is stale', () => {
    for (const family of ['milled', 'turned', 'mill_turn']) {
      expect(
        deriveAnalysisStatus(
          part({ chosenFamilyHint: 'machined', featureGraph: analysed(family) }),
          'none',
          CURRENT,
        ),
      ).toMatchObject({ cad: 'ready', ready: true });
    }
    expect(
      deriveAnalysisStatus(
        part({ chosenFamilyHint: 'machined', featureGraph: analysed('sheet_metal') }),
        'none',
        CURRENT,
      ),
    ).toMatchObject({ cad: 'stale', missing: ['cad_features'] });
    expect(
      deriveAnalysisStatus(
        part({ chosenFamilyHint: 'machined', featureGraph: analysed('die_cast') }),
        'none',
        CURRENT,
      ).cad,
    ).toBe('stale');
    expect(
      deriveAnalysisStatus(
        part({ chosenFamilyHint: 'turned', featureGraph: analysed('milled') }),
        'none',
        CURRENT,
      ).cad,
    ).toBe('stale');
  });

  it('a part set to a process priced from a measurement its analysis predates is stale until its analysis measures it', () => {
    const sheet = (summary: Record<string, unknown> | undefined) => ({
      ...analysed('sheet_metal'),
      ...(summary ? { summary } : {}),
    });
    const hydro = (summary: Record<string, unknown> | undefined) =>
      part({
        featureGraph: sheet(summary),
        chosenFamilyHint: 'sheet_metal',
        chosenProcessGroup: 'Sheet Metal - Hydroforming',
      });
    expect(deriveAnalysisStatus(hydro({ bendCount: 6 }), 'none', CURRENT)).toMatchObject({
      cad: 'stale',
      ready: false,
      missing: ['cad_features'],
    });
    expect(deriveAnalysisStatus(hydro(undefined), 'none', CURRENT).cad).toBe('stale');
    expect(
      deriveAnalysisStatus(
        hydro({ hydroformGeometry: { extractionVersion: 'hf_v0' } }),
        'none',
        CURRENT,
      ).cad,
    ).toBe('stale');
    expect(
      deriveAnalysisStatus(
        hydro({ hydroformGeometry: { extractionVersion: 'hf_v1' } }),
        'none',
        CURRENT,
      ),
    ).toMatchObject({ cad: 'ready', ready: true });
    expect(
      deriveAnalysisStatus(hydro({ hydroformGeometry: null }), 'none', CURRENT).cad,
    ).toBe('ready');
    expect(
      deriveAnalysisStatus(
        part({
          featureGraph: sheet({ bendCount: 6 }),
          chosenProcessGroup: 'Sheet Metal',
        }),
        'none',
        CURRENT,
      ).cad,
    ).toBe('ready');
    expect(
      deriveAnalysisStatus(
        part({ featureGraph: sheet({ bendCount: 6 }) }),
        'none',
        CURRENT,
      ).cad,
    ).toBe('ready');
  });

  it('a part set to Sheet Metal Roll Forming is stale until its analysis measures it for roll forming (rf_v4)', () => {
    const sheet = (summary: Record<string, unknown> | undefined) => ({
      ...analysed('sheet_metal'),
      ...(summary ? { summary } : {}),
    });
    const rolled = (summary: Record<string, unknown> | undefined) =>
      part({
        featureGraph: sheet(summary),
        chosenFamilyHint: 'sheet_metal',
        chosenProcessGroup: 'Sheet Metal Roll Forming',
      });
    expect(
      deriveAnalysisStatus(
        rolled({ hydroformGeometry: { extractionVersion: 'hf_v1' } }),
        'none',
        CURRENT,
      ),
    ).toMatchObject({ cad: 'stale', ready: false, missing: ['cad_features'] });
    expect(deriveAnalysisStatus(rolled(undefined), 'none', CURRENT).cad).toBe('stale');
    expect(
      deriveAnalysisStatus(
        rolled({ rollFormGeometry: { extractionVersion: 'rf_v0' } }),
        'none',
        CURRENT,
      ).cad,
    ).toBe('stale');
    expect(
      deriveAnalysisStatus(
        rolled({ rollFormGeometry: { extractionVersion: 'rf_v1' } }),
        'none',
        CURRENT,
      ).cad,
    ).toBe('stale');
    expect(
      deriveAnalysisStatus(
        rolled({ rollFormGeometry: { extractionVersion: 'rf_v2' } }),
        'none',
        CURRENT,
      ).cad,
    ).toBe('stale');
    expect(
      deriveAnalysisStatus(
        rolled({ rollFormGeometry: { extractionVersion: 'rf_v3' } }),
        'none',
        CURRENT,
      ).cad,
    ).toBe('stale');
    expect(
      deriveAnalysisStatus(
        rolled({ rollFormGeometry: { extractionVersion: 'rf_v4' } }),
        'none',
        CURRENT,
      ),
    ).toMatchObject({ cad: 'ready', ready: true });
    expect(
      deriveAnalysisStatus(rolled({ rollFormGeometry: null }), 'none', CURRENT).cad,
    ).toBe('ready');
    const hydro = part({
      featureGraph: sheet({ rollFormGeometry: { extractionVersion: 'rf_v4' } }),
      chosenFamilyHint: 'sheet_metal',
      chosenProcessGroup: 'Sheet Metal - Hydroforming',
    });
    expect(deriveAnalysisStatus(hydro, 'none', CURRENT).cad).toBe('stale');
  });

  it('a part set to Stock Machining is stale until its analysis measures its stock (stk_v3)', () => {
    const machined = (family: string, summary: Record<string, unknown> | undefined) => ({
      ...analysed(family),
      ...(summary ? { summary } : {}),
    });
    const stock = (summary: Record<string, unknown> | undefined, family = 'milled') =>
      part({
        featureGraph: machined(family, summary),
        chosenProcessGroup: 'Stock Machining',
      });
    expect(deriveAnalysisStatus(stock({ holeCount: 4 }), 'none', CURRENT)).toMatchObject({
      cad: 'stale',
      ready: false,
      missing: ['cad_features'],
    });
    expect(deriveAnalysisStatus(stock(undefined), 'none', CURRENT).cad).toBe('stale');
    expect(
      deriveAnalysisStatus(
        stock({ machiningStock: { extractionVersion: 'stk_v0' } }),
        'none',
        CURRENT,
      ).cad,
    ).toBe('stale');
    expect(
      deriveAnalysisStatus(
        stock({ machiningStock: { extractionVersion: 'stk_v3' } }),
        'none',
        CURRENT,
      ),
    ).toMatchObject({ cad: 'ready', ready: true });
    for (const older of ['stk_v1', 'stk_v2'])
      expect(
        deriveAnalysisStatus(
          stock({ machiningStock: { extractionVersion: older } }),
          'none',
          CURRENT,
        ).cad,
      ).toBe('stale');
    expect(
      deriveAnalysisStatus(stock({ holeCount: 4 }, 'mill_turn'), 'none', CURRENT).cad,
    ).toBe('stale');
    expect(
      deriveAnalysisStatus(
        stock({ machiningStock: { extractionVersion: 'stk_v3' } }, 'turned'),
        'none',
        CURRENT,
      ).cad,
    ).toBe('ready');
    expect(
      deriveAnalysisStatus(stock({ machiningStock: null }), 'none', CURRENT).cad,
    ).toBe('ready');
    expect(
      deriveAnalysisStatus(stock({ bendCount: 2 }, 'sheet_metal'), 'none', CURRENT).cad,
    ).toBe('ready');
    expect(
      deriveAnalysisStatus(
        part({
          featureGraph: machined('sheet_metal', { bendCount: 2 }),
          chosenProcessGroup: 'Stock Machining',
          chosenFamilyHint: 'machined',
        }),
        'none',
        CURRENT,
      ).cad,
    ).toBe('stale');
    expect(
      deriveAnalysisStatus(
        part({
          featureGraph: machined('milled', { holeCount: 4 }),
          chosenProcessGroup: 'Machining',
        }),
        'none',
        CURRENT,
      ).cad,
    ).toBe('ready');
    expect(
      deriveAnalysisStatus(
        part({ featureGraph: machined('milled', { holeCount: 4 }) }),
        'none',
        CURRENT,
      ).cad,
    ).toBe('ready');
    expect(
      deriveAnalysisStatus(
        stock({ rollFormGeometry: { extractionVersion: 'rf_v4' } }),
        'none',
        CURRENT,
      ).cad,
    ).toBe('stale');
  });

  it('a part with no 3D file is not blocked: there is nothing to extract', () => {
    expect(
      deriveAnalysisStatus({ file3dPath: null, featureGraph: null }, 'none', CURRENT),
    ).toMatchObject({ cad: 'not_required', ready: true });
  });

  describe('a sand-cast part', () => {
    const sand = (over: Partial<AnalysisStatusInput> = {}) =>
      part({ featureGraph: analysed('sand_cast'), ...over });

    it('needs the casting analysis as well as the CAD features', () => {
      expect(deriveAnalysisStatus(sand(), 'none', CURRENT)).toMatchObject({
        cad: 'ready',
        casting: 'none',
        ready: false,
        missing: ['casting_analysis'],
      });
      expect(
        deriveAnalysisStatus(
          sand({ featureGraph: null, familyClassification: 'sand_cast' }),
          'none',
          CURRENT,
        ).missing,
      ).toEqual(['cad_features', 'casting_analysis']);
    });

    it('is ready only when the casting analysis is finished', () => {
      expect(deriveAnalysisStatus(sand(), 'running', CURRENT)).toMatchObject({
        casting: 'running',
        ready: false,
      });
      expect(deriveAnalysisStatus(sand(), 'failed', CURRENT)).toMatchObject({
        casting: 'failed',
        ready: false,
      });
      expect(deriveAnalysisStatus(sand(), 'ready', CURRENT)).toMatchObject({
        casting: 'ready',
        ready: true,
        missing: [],
      });
    });

    it('does not wait for a casting analysis when no casting worker is available', () => {
      expect(deriveAnalysisStatus(sand(), 'running', CURRENT, false)).toMatchObject({
        casting: 'not_required',
        ready: true,
        missing: [],
      });
      expect(deriveAnalysisStatus(sand(), 'none', CURRENT, false)).toMatchObject({
        casting: 'not_required',
        ready: true,
      });
      expect(
        deriveAnalysisStatus(
          sand({ featureGraph: null, familyClassification: 'sand_cast' }),
          'none',
          CURRENT,
          false,
        ).missing,
      ).toEqual(['cad_features']);
      expect(deriveAnalysisStatus(sand(), 'running', CURRENT, true)).toMatchObject({
        casting: 'running',
        ready: false,
      });
    });

    it('does not need it when the engineer pinned another family', () => {
      expect(
        deriveAnalysisStatus(
          sand({ manufacturingFamilyOverride: 'milled' }),
          'none',
          CURRENT,
        ),
      ).toMatchObject({ casting: 'not_required', ready: true });
    });

    it('is decided by the stored family when the feature graph is missing', () => {
      expect(
        deriveAnalysisStatus(
          part({ featureGraph: null, familyClassification: 'sand_cast' }),
          'ready',
          CURRENT,
        ).casting,
      ).toBe('ready');
    });
  });

  it('other casting families and other parts never wait for a casting analysis', () => {
    for (const family of [
      'die_cast',
      'investment_cast',
      'sheet_metal',
      'plastic_molded',
    ]) {
      expect(
        deriveAnalysisStatus(part({ featureGraph: analysed(family) }), 'none', CURRENT)
          .casting,
      ).toBe('not_required');
    }
  });

  it('the drawing is informational: a missing intelligence never blocks', () => {
    expect(
      deriveAnalysisStatus(part({ file2dPath: 'org/p.pdf' }), 'none', CURRENT),
    ).toMatchObject({ drawing: 'none', ready: true });
    expect(
      deriveAnalysisStatus(
        part({ file2dPath: 'org/p.pdf', drawingIntelligence: { material: 'x' } }),
        'none',
        CURRENT,
      ).drawing,
    ).toBe('ready');
  });
});

describe('deriveAnalysisStatus: a part with board files', () => {
  const measured = (extractionVersion: string) => ({
    summary: { pcbGeometry: { extractionVersion } },
  });
  const board = 'u/p/bom-items/item/board/1_set.zip';

  it('is analysed only when its board set is measured at the current version, with or without a 3D model', () => {
    expect(deriveAnalysisStatus({ fileBoardPath: board }, 'none', 4).cad).toBe('none');
    expect(
      deriveAnalysisStatus(
        { fileBoardPath: board, featureGraph: measured('pcb_v1') },
        'none',
        4,
      ),
    ).toMatchObject({ cad: 'ready', ready: true });
    expect(
      deriveAnalysisStatus(
        { fileBoardPath: board, featureGraph: measured('pcb_v0') },
        'none',
        4,
      ),
    ).toMatchObject({ cad: 'stale', ready: false, missing: ['cad_features'] });
    const modelOnly = {
      file3dPath: 'x.stl',
      fileBoardPath: board,
      featureGraph: {
        classification: { family: 'sheet_metal' },
        feature_graph_version: 4,
        summary: {},
      },
    };
    expect(deriveAnalysisStatus(modelOnly, 'none', 4).cad).toBe('stale');
    expect(
      deriveAnalysisStatus(
        {
          ...modelOnly,
          featureGraph: {
            ...modelOnly.featureGraph,
            summary: { pcbGeometry: { extractionVersion: 'pcb_v1' } },
          },
        },
        'none',
        4,
      ).cad,
    ).toBe('ready');
  });

  it('needs nothing of a part with neither a model nor board files', () => {
    expect(deriveAnalysisStatus({}, 'none', 4)).toMatchObject({
      cad: 'not_required',
      ready: true,
    });
  });
});

describe('deriveAnalysisStatus: a part with only its drawing', () => {
  const drawing = 'u/p/bom-items/item/2d/1_ring.pdf';
  const measured = (extractionVersion: string, family = 'turned') => ({
    classification: { family },
    summary: { drawingMeasure: { extractionVersion } },
  });

  it('is analysed once its drawing is measured at the current version; before, it is not, so it is never priced from no size', () => {
    expect(deriveAnalysisStatus({ file2dPath: drawing }, 'none', 4)).toMatchObject({
      cad: 'none',
      ready: false,
      missing: ['cad_features'],
    });
    expect(
      deriveAnalysisStatus(
        { file2dPath: drawing, featureGraph: measured('dm_v7') },
        'none',
        4,
      ),
    ).toMatchObject({ cad: 'ready', ready: true });
    expect(
      deriveAnalysisStatus(
        { file2dPath: drawing, featureGraph: measured('dm_v0') },
        'none',
        4,
      ).cad,
    ).toBe('stale');
  });

  it('is measured again when a finished weight is entered, changed or cleared, or the material it was weighed with changes', () => {
    const weighed = {
      classification: { family: 'turned' },
      summary: {
        drawingMeasure: {
          extractionVersion: 'dm_v7',
          volumeBasis: {
            from: 'weight',
            known: { weightG: 135_000, source: 'person', materialGrade: 'AL 6061' },
            formAndFeaturesMm3: 1,
          },
        },
      },
    };
    const part = (over: Record<string, unknown> = {}) => ({
      file2dPath: drawing,
      featureGraph: weighed,
      materialGrade: 'AL 6061',
      scenarioOverrides: { finishedWeightKg: 135 },
      ...over,
    });
    expect(deriveAnalysisStatus(part(), 'none', 4).cad).toBe('ready');
    expect(
      deriveAnalysisStatus(
        part({ scenarioOverrides: { finishedWeightKg: 140 } }),
        'none',
        4,
      ).cad,
    ).toBe('stale');
    expect(deriveAnalysisStatus(part({ scenarioOverrides: {} }), 'none', 4).cad).toBe(
      'stale',
    );
    expect(deriveAnalysisStatus(part({ materialGrade: 'AISI 304' }), 'none', 4).cad).toBe(
      'stale',
    );
    expect(
      deriveAnalysisStatus(
        {
          file2dPath: drawing,
          featureGraph: measured('dm_v7'),
          scenarioOverrides: { finishedWeightKg: 135 },
        },
        'none',
        4,
      ).cad,
    ).toBe('stale');
  });

  it('is measured again when the chosen process is costed as another family', () => {
    expect(
      deriveAnalysisStatus(
        {
          file2dPath: drawing,
          featureGraph: measured('dm_v7'),
          chosenFamilyHint: 'machined',
        },
        'none',
        4,
      ).cad,
    ).toBe('ready');
    expect(
      deriveAnalysisStatus(
        {
          file2dPath: drawing,
          featureGraph: measured('dm_v7'),
          chosenFamilyHint: 'forged',
        },
        'none',
        4,
      ).cad,
    ).toBe('stale');
  });

  it('is costed from a volume entered by hand when its drawing was never measured', () => {
    expect(
      deriveAnalysisStatus({ file2dPath: drawing, volume: 1200 }, 'none', 4),
    ).toMatchObject({ cad: 'not_required', ready: true });
  });
});

describe('castingStatusOf', () => {
  it('no rows is not requested, never ready', () => {
    expect(castingStatusOf([])).toBe('none');
  });
  it('a finished analysis wins over a newer request still in flight, because the cost route measures by it', () => {
    expect(castingStatusOf(['queued', 'succeeded'])).toBe('ready');
    expect(castingStatusOf(['running', 'partial'])).toBe('ready');
  });
  it('in flight beats failed, and failed is reported when nothing else exists', () => {
    expect(castingStatusOf(['failed', 'queued'])).toBe('running');
    expect(castingStatusOf(['failed'])).toBe('failed');
  });

  it('asks for nothing on a specification line, even with its document attached: it is not a part to analyse or cost', () => {
    expect(
      deriveAnalysisStatus(
        { itemType: 'specification', file2dPath: 'org/anodize-spec.pdf' },
        'none',
        CURRENT,
      ),
    ).toEqual({
      cad: 'not_required',
      drawing: 'not_required',
      casting: 'not_required',
      cam: 'not_required',
      cost: 'not_required',
      ready: true,
      missing: [],
    });
  });
});

describe("a machined part's CAM programs (user decisions 2026-12-09: cutting timed from CAM only, generated automatically)", () => {
  const milled = (over: Partial<AnalysisStatusInput> = {}) =>
    part({
      featureGraph: analysed('milled'),
      materialGrade: 'Aluminum 6061',
      scenarioOverrides: { location: 'India' },
      ...over,
    });

  it('are needed once the features are current, for a machined part made by machining', () => {
    expect(camRequired('milled', null)).toBe(true);
    expect(camRequired('turned', 'Machining')).toBe(true);
    expect(camRequired('mill_turn', 'Stock Machining')).toBe(true);
    expect(camRequired('milled', 'Die Casting')).toBe(false);
    expect(camRequired('sheet_metal', null)).toBe(false);
    expect(deriveAnalysisStatus(milled(), 'none', CURRENT, true, [])).toMatchObject({
      cam: 'none',
      ready: false,
      missing: ['cam_programs'],
    });
  });

  it("are current while the model, the material's cutting group and the process are what they were generated from", () => {
    const item = milled();
    expect(
      deriveAnalysisStatus(item, 'none', CURRENT, true, [camFingerprint(item)]),
    ).toMatchObject({ cam: 'ready', ready: true, missing: [] });
    expect(camFingerprint(milled({ materialGrade: 'Aluminum 7075' }))).toBe(
      camFingerprint(item),
    );
    const steel = milled({ materialGrade: 'AISI 1045 steel' });
    expect(
      deriveAnalysisStatus(steel, 'none', CURRENT, true, [camFingerprint(item)]),
    ).toMatchObject({ cam: 'stale', missing: ['cam_programs'] });
    expect(camStatusOf([null], camFingerprint(item))).toBe('stale');
  });

  it('are not missing while the part has no place it is made in: there is no machine to plan them for until it is costed there', () => {
    const unplaced = milled({ scenarioOverrides: { processGroup: 'Stock Machining' } });
    expect(deriveAnalysisStatus(unplaced, 'none', CURRENT, true, [])).toMatchObject({
      cam: 'not_required',
      ready: true,
      missing: [],
    });
    expect(
      deriveAnalysisStatus(
        milled({
          scenarioOverrides: { processGroup: 'Stock Machining', location: 'India' },
        }),
        'none',
        CURRENT,
        true,
        [],
      ),
    ).toMatchObject({ cam: 'none', missing: ['cam_programs'] });
    expect(
      deriveAnalysisStatus(unplaced, 'none', CURRENT, true, ['kept from another model'])
        .cam,
    ).toBe('stale');
  });

  it('wait for the features, and are not asked about where CAM is not read', () => {
    expect(
      deriveAnalysisStatus(milled({ featureGraph: null }), 'none', CURRENT, true, []),
    ).toMatchObject({ missing: ['cad_features'] });
    expect(deriveAnalysisStatus(milled(), 'none', CURRENT)).toMatchObject({
      cam: 'not_required',
      ready: true,
    });
  });

  it('a part with only its drawing has none and needs none: its cutting is timed by the calculators (user decision 2026-12-15)', () => {
    const drawing = part({
      file3dPath: null,
      file2dPath: 'p.pdf',
      drawingIntelligence: {},
      scenarioOverrides: { location: 'India' },
      featureGraph: {
        classification: { family: 'milled' },
        summary: { drawingMeasure: { extractionVersion: 'dm_v7', volumeMm3: 1000 } },
      },
    });
    const status = deriveAnalysisStatus(drawing, 'none', CURRENT, true, []);
    expect(status.cam).toBe('not_required');
    expect(status.missing).not.toContain('cam_programs');
    expect(
      deriveAnalysisStatus(
        { ...drawing, file3dPath: 'p.step' },
        'ready',
        CURRENT,
        true,
        [],
      ).cam,
    ).toBe('none');
  });

  it("are planned again when the planning, the drawing's finish and tolerances, the part's threads or the bought piece change", () => {
    const item = milled();
    expect(JSON.parse(camFingerprint(item))).toContain(CAM_PLANNING_VERSION);
    expect(camFingerprint({ ...item, surfaceFinishRa: 0.8 })).not.toBe(
      camFingerprint(item),
    );
    const holes = (span: number) =>
      milled({
        drawingIntelligence: {
          clearanceHoles: [{ diameterMm: 8, tolerancePlus: span, toleranceMinus: 0 }],
        },
      });
    expect(camFingerprint(holes(0.02))).not.toBe(camFingerprint(holes(0.03)));
    expect(
      camFingerprint(
        milled({ drawingIntelligence: { threads: [{ size: 'M6', count: 4 }] } }),
      ),
    ).not.toBe(camFingerprint(item));
    expect(
      camFingerprint(milled({ scenarioOverrides: { stockForm: 'plate' } })),
    ).not.toBe(camFingerprint(item));
  });

  it('never hold an Apply back: the cutting is then not costed', () => {
    expect(blocksApply(['cad_features', 'cam_programs'])).toEqual(['cad_features']);
    expect(blocksApply(['cam_programs'])).toEqual([]);
  });

  it('is out of date when the part was classified by older part-family rules than the engine has, so a classifier fix reaches it', () => {
    const classified = (v?: string) =>
      part({
        featureGraph: {
          feature_graph_version: CURRENT,
          machining_features_version: MACHINING_FEATURES_VERSION,
          classification: {
            family: 'mill_turn',
            ...(v ? { classificationSignals: { classification_version: v } } : {}),
          },
        },
      });
    expect(deriveAnalysisStatus(classified('v6'), 'none', CURRENT)).toMatchObject({
      cad: 'stale',
      ready: false,
      missing: ['cad_features'],
    });
    expect(
      deriveAnalysisStatus(classified(CLASSIFICATION_VERSION), 'none', CURRENT).cad,
    ).toBe('ready');
    expect(deriveAnalysisStatus(classified(), 'none', CURRENT).cad).toBe('ready');
  });

  it('states the version the CAD engine stamps (cad-engine component_feature_analyzer.py CLASSIFICATION_VERSION)', () => {
    const engine = readFileSync(
      join(__dirname, '../../../../cad-engine/shared/component_feature_analyzer.py'),
      'utf8',
    );
    expect(engine.match(/^CLASSIFICATION_VERSION = "([^"]+)"/m)?.[1]).toBe(
      CLASSIFICATION_VERSION,
    );
  });
});

describe('the saved cost against what it was worked out from', () => {
  const graph = (analyzedAt: string) =>
    ({
      classification: { family: 'milled' },
      feature_graph_version: CURRENT,
      machining_features_version: MACHINING_FEATURES_VERSION,
      analyzed_at: analyzedAt,
    }) as AnalysisStatusInput['featureGraph'];
  const from = costedFromFingerprint(
    {
      featureGraph: graph('2026-12-10T08:00Z'),
      drawingIntelligence: { analyzedAt: 'd1' },
    },
    ['p2', 'p1'],
    'build-1',
  );
  const applied = (costedFrom?: string) => ({
    location: 'India',
    appliedScenario: {
      revision: 3,
      status: 'applied',
      ...(costedFrom ? { costedFrom } : {}),
    },
  });

  it("changes with a new analysis, a new drawing reading and new or removed NC programs; not with the programs' order", () => {
    expect(
      costedFromFingerprint(
        {
          featureGraph: graph('2026-12-10T08:00Z'),
          drawingIntelligence: { analyzedAt: 'd1' },
        },
        ['p1', 'p2'],
        'build-1',
      ),
    ).toBe(from);
    expect(
      costedFromFingerprint(
        {
          featureGraph: graph('2026-12-10T09:00Z'),
          drawingIntelligence: { analyzedAt: 'd1' },
        },
        ['p1', 'p2'],
        'build-1',
      ),
    ).not.toBe(from);
    expect(
      costedFromFingerprint(
        {
          featureGraph: graph('2026-12-10T08:00Z'),
          drawingIntelligence: { analyzedAt: 'd2' },
        },
        ['p1', 'p2'],
        'build-1',
      ),
    ).not.toBe(from);
    expect(
      costedFromFingerprint(
        {
          featureGraph: graph('2026-12-10T08:00Z'),
          drawingIntelligence: { analyzedAt: 'd1' },
        },
        ['p1', 'p3'],
        'build-1',
      ),
    ).not.toBe(from);
    expect(
      costedFromFingerprint(
        {
          featureGraph: graph('2026-12-10T08:00Z'),
          drawingIntelligence: { analyzedAt: 'd1' },
        },
        ['p1'],
        'build-1',
      ),
    ).not.toBe(from);
  });

  it('changes with the code that works the cost out: a saved cost of other cost engines is out of date', () => {
    expect(
      costedFromFingerprint(
        {
          featureGraph: graph('2026-12-10T08:00Z'),
          drawingIntelligence: { analyzedAt: 'd1' },
        },
        ['p1', 'p2'],
        'build-2',
      ),
    ).not.toBe(from);
  });

  it('is current when the applied scenario was worked out from what the part has now, out of date when not or when it recorded nothing', () => {
    expect(appliedCostStatusOf(applied(from), from)).toBe('ready');
    expect(appliedCostStatusOf(applied('older'), from)).toBe('stale');
    expect(appliedCostStatusOf(applied(), from)).toBe('stale');
  });

  it('is not required with no saved cost: never applied, or no place it is made in', () => {
    expect(appliedCostStatusOf(null, from)).toBe('not_required');
    expect(appliedCostStatusOf({ location: 'India' }, from)).toBe('not_required');
    expect(
      appliedCostStatusOf(
        { location: 'India', appliedScenario: { revision: 0, status: 'failed' } },
        from,
      ),
    ).toBe('not_required');
    expect(
      appliedCostStatusOf({ appliedScenario: { revision: 3, status: 'applied' } }, from),
    ).toBe('not_required');
  });

  it('comes last in what is missing, and never holds an Apply back: an Apply is what brings it up to date', () => {
    const s = deriveAnalysisStatus(
      part({ featureGraph: analysed('milled', CURRENT - 1) }),
      'none',
      CURRENT,
      undefined,
      undefined,
      'stale',
    );
    expect(s).toMatchObject({
      cost: 'stale',
      ready: false,
      missing: ['cad_features', 'applied_cost'],
    });
    expect(blocksApply(['cam_programs', 'applied_cost'])).toEqual([]);
    expect(
      deriveAnalysisStatus(part(), 'none', CURRENT, undefined, undefined, 'ready'),
    ).toMatchObject({ cost: 'ready', ready: true, missing: [] });
  });
});

describe('a machining part read by an older feature recognition (MACHINING_FEATURES_VERSION)', () => {
  const read = (family: string, stamp?: string) =>
    part({
      featureGraph: {
        classification: { family },
        feature_graph_version: CURRENT,
        ...(stamp ? { machining_features_version: stamp } : {}),
      },
    });

  it('is read again: one that states an older recognition, and one made before the stamp', () => {
    for (const family of ['milled', 'turned', 'mill_turn']) {
      expect(
        deriveAnalysisStatus(read(family, MACHINING_FEATURES_VERSION), 'none', CURRENT)
          .cad,
      ).toBe('ready');
      expect(deriveAnalysisStatus(read(family, 'mf_v1'), 'none', CURRENT).cad).toBe(
        'stale',
      );
      expect(deriveAnalysisStatus(read(family), 'none', CURRENT).cad).toBe('stale');
    }
  });

  it('leaves every other family alone: a recognition change for machining re-reads no sheet metal, plastic or cast part', () => {
    for (const family of ['sheet_metal', 'plastic', 'casting']) {
      expect(deriveAnalysisStatus(read(family), 'none', CURRENT).cad).toBe('ready');
    }
  });
});

describe("a composite laminate's CAM fingerprint", () => {
  const router = {
    frame: { u: [1, 0, 0], v: [0, 1, 0], n: [0, 0, 1], lo: 0, hi: 12.8 },
    outline: [
      [
        [15.8, 0],
        [0, 15.8],
        [-15.8, 0],
        [15.8, 0],
      ],
    ],
    holes: [
      {
        id: 'hole-1',
        diameter_mm: 9.6,
        depth_mm: 12.8,
        center_uv: [0, 0],
        face_ids: [0],
      },
    ],
    cutouts: [],
    trim_face_ids: [3],
  };
  const part = (r: typeof router | null, group = 'Composites') => ({
    fileStepPath: 'a/b/part.step',
    scenarioOverrides: { processGroup: group },
    featureGraph: { summary: { compositeLaminate: { router: r } } },
  });

  it('follows its router geometry and the feature planner version, and only when costed as Composites', () => {
    const at = camFingerprint(part(router));
    expect(JSON.parse(at)).toContainEqual(expect.arrayContaining([CAM_FEATURE_VERSION]));
    const moved = {
      ...router,
      holes: router.holes.map((h) => ({ ...h, center_uv: [1, 0] })),
    };
    expect(camFingerprint(part(moved))).not.toBe(at);
    expect(compositeRouterOf(part(router))).toEqual(router);
    expect(compositeRouterOf(part(router, 'Stock Machining'))).toBeNull();
    expect(
      JSON.stringify(JSON.parse(camFingerprint(part(router, 'Stock Machining')))),
    ).not.toContain(CAM_FEATURE_VERSION);
  });

  it('carries the feature planner version on a Composites part with no router geometry too, so a program milled from its whole model is stale', () => {
    const planned = camFingerprint(part(null));
    expect(JSON.parse(planned)).toContainEqual([CAM_FEATURE_VERSION]);
    expect(planned).not.toBe(camFingerprint(part(router)));
  });

  it('is read by a composite line only from a program the shop uploaded or one planned from the CAD features, never one milled from the whole model', () => {
    const row = (file_name: string, version?: string) => ({
      file_name,
      kind: 'mill',
      result: { total_s: 10, ...(version ? { generated: { version } } : {}) },
    });
    const rows = [
      row('model-setup-1-top.nc', CAM_PLANNING_VERSION),
      row('model-setup-1-router-table.nc', CAM_FEATURE_VERSION),
      row('shop-trim.nc'),
    ];
    expect(laminateProgramsOf(rows).map((r) => r.file_name)).toEqual([
      'model-setup-1-router-table.nc',
      'shop-trim.nc',
    ]);
  });

  it('a Composites analysis summed before the router geometry was measured is stale, so it runs again by itself', () => {
    const laminate = (fields: Record<string, unknown>) =>
      deriveAnalysisStatus(
        {
          file3dPath: 'org/part.step',
          chosenProcessGroup: 'Composites',
          featureGraph: {
            ...analysed('composite'),
            summary: {
              compositeLaminate: {
                extractionVersion: COMPOSITES_EXTRACTION_VERSION,
                ...fields,
              },
            },
          },
        },
        'none',
        CURRENT,
      ).cad;
    expect(laminate({})).toBe('stale');
    expect(laminate({ router: null })).toBe('ready');
    expect(laminate({ router })).toBe('ready');
  });

  it("is the CAD engine's feature planner version, as its planner lock records it", () => {
    const lock = JSON.parse(
      readFileSync(
        join(__dirname, '../../../../cad-engine/cam/planner.lock.json'),
        'utf8',
      ),
    ) as Record<string, { version: string }>;
    expect(lock['cam.feature_cam']).toEqual(
      expect.objectContaining({ version: CAM_FEATURE_VERSION }),
    );
  });
});

describe('the planner version the stored CAM programs are compared with (CAM_PLANNING_VERSION)', () => {
  it("is the CAD engine's own (cam/generate.py VERSION), as its planner lock records it: a step there with none here would leave every stored program as it is", () => {
    const lock = JSON.parse(
      readFileSync(
        join(__dirname, '../../../../cad-engine/cam/planner.lock.json'),
        'utf8',
      ),
    ) as Record<string, { version: string }>;
    expect(lock['cam.generate'].version).toBe(CAM_PLANNING_VERSION);
    const engine = readFileSync(
      join(__dirname, '../../../../cad-engine/cam/generate.py'),
      'utf8',
    );
    expect(/^VERSION = "([^"]+)"/m.exec(engine)?.[1]).toBe(CAM_PLANNING_VERSION);
  });
});

describe("the recognition version a machining part's analysis is compared with (MACHINING_FEATURES_VERSION)", () => {
  it("is the CAD engine's own (machining/__init__.py VERSION), as its lock records it: a step there with none here would leave every analysed part as it is", () => {
    const lock = JSON.parse(
      readFileSync(
        join(__dirname, '../../../../cad-engine/cam/planner.lock.json'),
        'utf8',
      ),
    ) as Record<string, { version: string }>;
    expect(lock.machining.version).toBe(MACHINING_FEATURES_VERSION);
    const engine = readFileSync(
      join(__dirname, '../../../../cad-engine/machining/__init__.py'),
      'utf8',
    );
    expect(/^VERSION = "([^"]+)"/m.exec(engine)?.[1]).toBe(MACHINING_FEATURES_VERSION);
  });
});
