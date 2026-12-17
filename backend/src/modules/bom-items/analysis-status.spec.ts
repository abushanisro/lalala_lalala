import { readFileSync } from 'fs';
import { join } from 'path';

import { CAM_PLANNING_VERSION, CLASSIFICATION_VERSION, MACHINING_FEATURES_VERSION, appliedCostStatusOf, blocksApply, camFingerprint, costedFromFingerprint, camRequired, camStatusOf, castingStatusOf, deriveAnalysisStatus, analysisOfAnotherModel, type AnalysisStatusInput } from './analysis-status';

const CURRENT = 4;
const analysed = (family: string, version = CURRENT): AnalysisStatusInput['featureGraph'] => ({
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
      cad: 'ready', drawing: 'not_required', casting: 'not_required', cam: 'not_required', cost: 'not_required', ready: true, missing: [],
    });
  });

  it('a part with a 3D file and no feature graph needs the CAD features', () => {
    const s = deriveAnalysisStatus(part({ featureGraph: null }), 'none', CURRENT);
    expect(s).toMatchObject({ cad: 'none', ready: false, missing: ['cad_features'] });
  });

  it('a feature graph without a classification is not an analysis (geometry only, or a cache)', () => {
    const s = deriveAnalysisStatus(part({ featureGraph: { feature_graph_version: CURRENT } }), 'none', CURRENT);
    expect(s).toMatchObject({ cad: 'none', ready: false });
  });

  it('a feature graph from an older engine is stale, and an unversioned one too', () => {
    expect(deriveAnalysisStatus(part({ featureGraph: analysed('milled', 3) }), 'none', CURRENT)).toMatchObject({ cad: 'stale', ready: false, missing: ['cad_features'] });
    expect(deriveAnalysisStatus(part({ featureGraph: { classification: { family: 'milled' } } }), 'none', CURRENT).cad).toBe('stale');
  });

  it('an analysis of another model file is stale: a part whose model was replaced is analysed again', () => {
    const kept = (over: Record<string, unknown>) => ({ ...analysed('milled'), ...over });
    // The analysis says which file it is of.
    expect(deriveAnalysisStatus(part({ file3dPath: 'org/2000000000000_right.stl', fileStepPath: 'org/2000000000000_right.step', featureGraph: kept({ analysed_model: 'org/1000000000000_wrong.step' }) }), 'none', CURRENT).cad).toBe('stale');
    expect(deriveAnalysisStatus(part({ file3dPath: 'org/2000000000000_right.stl', fileStepPath: 'org/2000000000000_right.step', featureGraph: kept({ analysed_model: 'org/2000000000000_right.step' }) }), 'none', CURRENT).cad).toBe('ready');
    // A part with only a mesh is analysed from it.
    expect(deriveAnalysisStatus(part({ file3dPath: 'org/2000000000000_right.stl', featureGraph: kept({ analysed_model: 'org/2000000000000_right.stl' }) }), 'none', CURRENT).cad).toBe('ready');
  });

  it('an analysis made before analyses said their file is stale when it was made before the part\'s file was stored, and is left alone otherwise', () => {
    const at = (iso: string) => ({ ...analysed('milled'), analyzed_at: iso });
    const stored = Date.parse('2026-12-16T05:05:11.696Z');
    const model = `org/p/bom-items/I1/3d/${stored}_housing.step`;
    expect(analysisOfAnotherModel(at('2026-12-16T04:32:20.303Z'), model)).toBe(true);
    expect(deriveAnalysisStatus(part({ file3dPath: model, featureGraph: at('2026-12-16T04:32:20.303Z') }), 'none', CURRENT).cad).toBe('stale');
    expect(deriveAnalysisStatus(part({ file3dPath: model, featureGraph: at('2026-12-16T05:06:00.000Z') }), 'none', CURRENT).cad).toBe('ready');
    // Nothing to go by: no claim. A file not named by its time, an analysis with no time, no file.
    expect(analysisOfAnotherModel(at('2020-01-01T00:00:00.000Z'), 'org/part.step')).toBe(false);
    expect(analysisOfAnotherModel(analysed('milled'), model)).toBe(false);
    expect(analysisOfAnotherModel(at('2020-01-01T00:00:00.000Z'), null)).toBe(false);
    expect(analysisOfAnotherModel(null, model)).toBe(false);
    expect(deriveAnalysisStatus(part(), 'none', CURRENT).cad).toBe('ready');
  });

  it('features from another process\'s extractor are stale; a 2-Model Machining part analysed as machined is its own analysis', () => {
    expect(deriveAnalysisStatus(part({ chosenFamilyHint: 'die_cast' }), 'none', CURRENT).cad).toBe('stale');
    // Cannula Holder Left: Process 2-Model Machining (hint two_model), stored as milled. It was stale for ever: each run said the
    // features could not be extracted and Apply was blocked.
    expect(deriveAnalysisStatus(part({ chosenFamilyHint: 'two_model' }), 'none', CURRENT)).toMatchObject({ cad: 'ready', ready: true });
    expect(deriveAnalysisStatus(part({ chosenFamilyHint: 'two_model', featureGraph: analysed('turned') }), 'none', CURRENT).cad).toBe('ready');
    expect(deriveAnalysisStatus(part({ chosenFamilyHint: 'two_model', featureGraph: analysed('sand_cast') }), 'none', CURRENT).cad).toBe('stale');
  });

  it('a Machining part (hint machined) analysed as any machining family is its own analysis; analysed as another process it is stale', () => {
    // Lead Screw side shaft: Process Machining, analysed as the mill-turn part it is. With the hint "milled" it read as another extractor's
    // analysis and was analysed again, forced to milled.
    for (const family of ['milled', 'turned', 'mill_turn']) {
      expect(deriveAnalysisStatus(part({ chosenFamilyHint: 'machined', featureGraph: analysed(family) }), 'none', CURRENT)).toMatchObject({ cad: 'ready', ready: true });
    }
    expect(deriveAnalysisStatus(part({ chosenFamilyHint: 'machined', featureGraph: analysed('sheet_metal') }), 'none', CURRENT)).toMatchObject({ cad: 'stale', missing: ['cad_features'] });
    expect(deriveAnalysisStatus(part({ chosenFamilyHint: 'machined', featureGraph: analysed('die_cast') }), 'none', CURRENT).cad).toBe('stale');
    // A process costed as one machining family still needs that family (Multi-Spindle Machining: turned).
    expect(deriveAnalysisStatus(part({ chosenFamilyHint: 'turned', featureGraph: analysed('milled') }), 'none', CURRENT).cad).toBe('stale');
  });

  it('a part set to a process priced from a measurement its analysis predates is stale until its analysis measures it', () => {
    // Cannula Holder bottom: Process Sheet Metal - Hydroforming, analysed as sheet metal (feature graph v4) before the hydroform measurement
    // existed. It was taken as analysed: Apply wrote $0 "not measured" lines and nothing analysed the part again.
    const sheet = (summary: Record<string, unknown> | undefined) => ({ ...analysed('sheet_metal'), ...(summary ? { summary } : {}) });
    const hydro = (summary: Record<string, unknown> | undefined) => part({ featureGraph: sheet(summary), chosenFamilyHint: 'sheet_metal', chosenProcessGroup: 'Sheet Metal - Hydroforming' });
    expect(deriveAnalysisStatus(hydro({ bendCount: 6 }), 'none', CURRENT)).toMatchObject({ cad: 'stale', ready: false, missing: ['cad_features'] });
    expect(deriveAnalysisStatus(hydro(undefined), 'none', CURRENT).cad).toBe('stale');
    expect(deriveAnalysisStatus(hydro({ hydroformGeometry: { extractionVersion: 'hf_v0' } }), 'none', CURRENT).cad).toBe('stale');
    expect(deriveAnalysisStatus(hydro({ hydroformGeometry: { extractionVersion: 'hf_v1' } }), 'none', CURRENT)).toMatchObject({ cad: 'ready', ready: true });
    // The current engine found no sheet to measure: analysing again gives the same, so it is current (the quote says what is missing).
    expect(deriveAnalysisStatus(hydro({ hydroformGeometry: null }), 'none', CURRENT).cad).toBe('ready');
    // A plain sheet-metal part (or no Process) needs no such measurement.
    expect(deriveAnalysisStatus(part({ featureGraph: sheet({ bendCount: 6 }), chosenProcessGroup: 'Sheet Metal' }), 'none', CURRENT).cad).toBe('ready');
    expect(deriveAnalysisStatus(part({ featureGraph: sheet({ bendCount: 6 }) }), 'none', CURRENT).cad).toBe('ready');
  });

  it('a part set to Sheet Metal Roll Forming is stale until its analysis measures it for roll forming (rf_v3)', () => {
    const sheet = (summary: Record<string, unknown> | undefined) => ({ ...analysed('sheet_metal'), ...(summary ? { summary } : {}) });
    const rolled = (summary: Record<string, unknown> | undefined) => part({ featureGraph: sheet(summary), chosenFamilyHint: 'sheet_metal', chosenProcessGroup: 'Sheet Metal Roll Forming' });
    // Analysed as sheet metal before the roll-forming measurement existed (it has the hydroforming one, not this).
    expect(deriveAnalysisStatus(rolled({ hydroformGeometry: { extractionVersion: 'hf_v1' } }), 'none', CURRENT)).toMatchObject({ cad: 'stale', ready: false, missing: ['cad_features'] });
    expect(deriveAnalysisStatus(rolled(undefined), 'none', CURRENT).cad).toBe('stale');
    expect(deriveAnalysisStatus(rolled({ rollFormGeometry: { extractionVersion: 'rf_v0' } }), 'none', CURRENT).cad).toBe('stale');
    // rf_v1 measured neither sharp-cornered profiles nor round tubes: analysed again, such a part is measured.
    expect(deriveAnalysisStatus(rolled({ rollFormGeometry: { extractionVersion: 'rf_v1' } }), 'none', CURRENT).cad).toBe('stale');
    // rf_v2 took the widest flat for the web (a channel deeper than its web read levels [1, 2]) and had no fold directions.
    expect(deriveAnalysisStatus(rolled({ rollFormGeometry: { extractionVersion: 'rf_v2' } }), 'none', CURRENT).cad).toBe('stale');
    expect(deriveAnalysisStatus(rolled({ rollFormGeometry: { extractionVersion: 'rf_v3' } }), 'none', CURRENT)).toMatchObject({ cad: 'ready', ready: true });
    // The current engine found the part is not a profile: analysing again gives the same, so it is current (the quote says why).
    expect(deriveAnalysisStatus(rolled({ rollFormGeometry: null }), 'none', CURRENT).cad).toBe('ready');
    // The hydroforming measurement does not stand in for it, nor it for the hydroforming one.
    const hydro = part({ featureGraph: sheet({ rollFormGeometry: { extractionVersion: 'rf_v3' } }), chosenFamilyHint: 'sheet_metal', chosenProcessGroup: 'Sheet Metal - Hydroforming' });
    expect(deriveAnalysisStatus(hydro, 'none', CURRENT).cad).toBe('stale');
  });

  it('a part set to Stock Machining is stale until its analysis measures its stock (stk_v3)', () => {
    const machined = (family: string, summary: Record<string, unknown> | undefined) => ({ ...analysed(family), ...(summary ? { summary } : {}) });
    const stock = (summary: Record<string, unknown> | undefined, family = 'milled') => part({ featureGraph: machined(family, summary), chosenProcessGroup: 'Stock Machining' });
    // Analysed as a machined part before the stock envelope existed.
    expect(deriveAnalysisStatus(stock({ holeCount: 4 }), 'none', CURRENT)).toMatchObject({ cad: 'stale', ready: false, missing: ['cad_features'] });
    expect(deriveAnalysisStatus(stock(undefined), 'none', CURRENT).cad).toBe('stale');
    expect(deriveAnalysisStatus(stock({ machiningStock: { extractionVersion: 'stk_v0' } }), 'none', CURRENT).cad).toBe('stale');
    expect(deriveAnalysisStatus(stock({ machiningStock: { extractionVersion: 'stk_v3' } }), 'none', CURRENT)).toMatchObject({ cad: 'ready', ready: true });
    // stk_v1 chose any of several stocks of one size (a ring's bore in a block was missed, and tube with it); stk_v2 took a hole through the
    // middle of a plate for such a bore. Measured again.
    for (const older of ['stk_v1', 'stk_v2']) expect(deriveAnalysisStatus(stock({ machiningStock: { extractionVersion: older } }), 'none', CURRENT).cad).toBe('stale');
    // Whichever machining family the geometry read: a shaft's stock is measured as a block's is.
    expect(deriveAnalysisStatus(stock({ holeCount: 4 }, 'mill_turn'), 'none', CURRENT).cad).toBe('stale');
    expect(deriveAnalysisStatus(stock({ machiningStock: { extractionVersion: 'stk_v3' } }, 'turned'), 'none', CURRENT).cad).toBe('ready');
    // The current engine could not measure the stock: analysing again gives the same, so it is current (the quote says what is missing).
    expect(deriveAnalysisStatus(stock({ machiningStock: null }), 'none', CURRENT).cad).toBe('ready');
    // An analysis as another family carries no stock envelope, and analysing it again as that family would not measure one: it does not
    // predate the measurement (it was stale for ever otherwise). Whether to analyse it as a machined part is the family hint's question.
    expect(deriveAnalysisStatus(stock({ bendCount: 2 }, 'sheet_metal'), 'none', CURRENT).cad).toBe('ready');
    // With the hint a machining process is analysed with, it is: stale by the family, then measured as the machined part it becomes.
    expect(deriveAnalysisStatus(part({ featureGraph: machined('sheet_metal', { bendCount: 2 }), chosenProcessGroup: 'Stock Machining', chosenFamilyHint: 'machined' }), 'none', CURRENT).cad).toBe('stale');
    // A plain Machining part (or no Process) needs no stock envelope, and the sheet-metal measurements do not stand in for it.
    expect(deriveAnalysisStatus(part({ featureGraph: machined('milled', { holeCount: 4 }), chosenProcessGroup: 'Machining' }), 'none', CURRENT).cad).toBe('ready');
    expect(deriveAnalysisStatus(part({ featureGraph: machined('milled', { holeCount: 4 }) }), 'none', CURRENT).cad).toBe('ready');
    expect(deriveAnalysisStatus(stock({ rollFormGeometry: { extractionVersion: 'rf_v3' } }), 'none', CURRENT).cad).toBe('stale');
  });

  it('a part with no 3D file is not blocked: there is nothing to extract', () => {
    expect(deriveAnalysisStatus({ file3dPath: null, featureGraph: null }, 'none', CURRENT)).toMatchObject({ cad: 'not_required', ready: true });
  });

  describe('a sand-cast part', () => {
    const sand = (over: Partial<AnalysisStatusInput> = {}) => part({ featureGraph: analysed('sand_cast'), ...over });

    it('needs the casting analysis as well as the CAD features', () => {
      expect(deriveAnalysisStatus(sand(), 'none', CURRENT)).toMatchObject({ cad: 'ready', casting: 'none', ready: false, missing: ['casting_analysis'] });
      expect(deriveAnalysisStatus(sand({ featureGraph: null, familyClassification: 'sand_cast' }), 'none', CURRENT).missing).toEqual(['cad_features', 'casting_analysis']);
    });

    it('is ready only when the casting analysis is finished', () => {
      expect(deriveAnalysisStatus(sand(), 'running', CURRENT)).toMatchObject({ casting: 'running', ready: false });
      expect(deriveAnalysisStatus(sand(), 'failed', CURRENT)).toMatchObject({ casting: 'failed', ready: false });
      expect(deriveAnalysisStatus(sand(), 'ready', CURRENT)).toMatchObject({ casting: 'ready', ready: true, missing: [] });
    });

    // Without a casting worker (none deployed, or CASTING_ANALYSIS_RUNNER=off) the analysis can never finish: it is not waited for, and the
    // part is costed with the cad-engine's casting measurements (SandCostService's fallback). Where a worker runs, it still is.
    it('does not wait for a casting analysis when no casting worker is available', () => {
      expect(deriveAnalysisStatus(sand(), 'running', CURRENT, false)).toMatchObject({ casting: 'not_required', ready: true, missing: [] });
      expect(deriveAnalysisStatus(sand(), 'none', CURRENT, false)).toMatchObject({ casting: 'not_required', ready: true });
      expect(deriveAnalysisStatus(sand({ featureGraph: null, familyClassification: 'sand_cast' }), 'none', CURRENT, false).missing).toEqual(['cad_features']);
      expect(deriveAnalysisStatus(sand(), 'running', CURRENT, true)).toMatchObject({ casting: 'running', ready: false });
    });

    it('does not need it when the engineer pinned another family', () => {
      expect(deriveAnalysisStatus(sand({ manufacturingFamilyOverride: 'milled' }), 'none', CURRENT)).toMatchObject({ casting: 'not_required', ready: true });
    });

    it('is decided by the stored family when the feature graph is missing', () => {
      expect(deriveAnalysisStatus(part({ featureGraph: null, familyClassification: 'sand_cast' }), 'ready', CURRENT).casting).toBe('ready');
    });
  });

  it('other casting families and other parts never wait for a casting analysis', () => {
    for (const family of ['die_cast', 'investment_cast', 'sheet_metal', 'plastic_molded']) {
      expect(deriveAnalysisStatus(part({ featureGraph: analysed(family) }), 'none', CURRENT).casting).toBe('not_required');
    }
  });

  it('the drawing is informational: a missing intelligence never blocks', () => {
    expect(deriveAnalysisStatus(part({ file2dPath: 'org/p.pdf' }), 'none', CURRENT)).toMatchObject({ drawing: 'none', ready: true });
    expect(deriveAnalysisStatus(part({ file2dPath: 'org/p.pdf', drawingIntelligence: { material: 'x' } }), 'none', CURRENT).drawing).toBe('ready');
  });
});

describe('deriveAnalysisStatus: a part with board files', () => {
  const measured = (extractionVersion: string) => ({ summary: { pcbGeometry: { extractionVersion } } });
  const board = 'u/p/bom-items/item/board/1_set.zip';

  it('is analysed only when its board set is measured at the current version, with or without a 3D model', () => {
    expect(deriveAnalysisStatus({ fileBoardPath: board }, 'none', 4).cad).toBe('none');
    expect(deriveAnalysisStatus({ fileBoardPath: board, featureGraph: measured('pcb_v1') }, 'none', 4)).toMatchObject({ cad: 'ready', ready: true });
    expect(deriveAnalysisStatus({ fileBoardPath: board, featureGraph: measured('pcb_v0') }, 'none', 4)).toMatchObject({ cad: 'stale', ready: false, missing: ['cad_features'] });
    const modelOnly = { file3dPath: 'x.stl', fileBoardPath: board, featureGraph: { classification: { family: 'sheet_metal' }, feature_graph_version: 4, summary: {} } };
    expect(deriveAnalysisStatus(modelOnly, 'none', 4).cad).toBe('stale');
    expect(deriveAnalysisStatus({ ...modelOnly, featureGraph: { ...modelOnly.featureGraph, summary: { pcbGeometry: { extractionVersion: 'pcb_v1' } } } }, 'none', 4).cad).toBe('ready');
  });

  it('needs nothing of a part with neither a model nor board files', () => {
    expect(deriveAnalysisStatus({}, 'none', 4)).toMatchObject({ cad: 'not_required', ready: true });
  });
});

// A part with only its 2D drawing is measured from the sizes the drawing states (drawing-measure.ts): that is its analysis.
describe('deriveAnalysisStatus: a part with only its drawing', () => {
  const drawing = 'u/p/bom-items/item/2d/1_ring.pdf';
  const measured = (extractionVersion: string, family = 'turned') => ({ classification: { family }, summary: { drawingMeasure: { extractionVersion } } });

  it('is analysed once its drawing is measured at the current version; before, it is not, so it is never priced from no size', () => {
    expect(deriveAnalysisStatus({ file2dPath: drawing }, 'none', 4)).toMatchObject({ cad: 'none', ready: false, missing: ['cad_features'] });
    expect(deriveAnalysisStatus({ file2dPath: drawing, featureGraph: measured('dm_v6') }, 'none', 4)).toMatchObject({ cad: 'ready', ready: true });
    expect(deriveAnalysisStatus({ file2dPath: drawing, featureGraph: measured('dm_v0') }, 'none', 4).cad).toBe('stale');
  });

  it('is measured again when a finished weight is entered, changed or cleared, or the material it was weighed with changes', () => {
    const weighed = { classification: { family: 'turned' }, summary: { drawingMeasure: { extractionVersion: 'dm_v6', volumeBasis: { from: 'weight', known: { weightG: 135_000, source: 'person', materialGrade: 'AL 6061' }, formAndFeaturesMm3: 1 } } } };
    const part = (over: Record<string, unknown> = {}) => ({ file2dPath: drawing, featureGraph: weighed, materialGrade: 'AL 6061', scenarioOverrides: { finishedWeightKg: 135 }, ...over });
    expect(deriveAnalysisStatus(part(), 'none', 4).cad).toBe('ready');
    expect(deriveAnalysisStatus(part({ scenarioOverrides: { finishedWeightKg: 140 } }), 'none', 4).cad).toBe('stale');
    expect(deriveAnalysisStatus(part({ scenarioOverrides: {} }), 'none', 4).cad).toBe('stale');
    expect(deriveAnalysisStatus(part({ materialGrade: 'AISI 304' }), 'none', 4).cad).toBe('stale');
    // A part measured with no weight known is measured again once one is entered.
    expect(deriveAnalysisStatus({ file2dPath: drawing, featureGraph: measured('dm_v6'), scenarioOverrides: { finishedWeightKg: 135 } }, 'none', 4).cad).toBe('stale');
  });

  it('is measured again when the chosen process is costed as another family', () => {
    expect(deriveAnalysisStatus({ file2dPath: drawing, featureGraph: measured('dm_v6'), chosenFamilyHint: 'machined' }, 'none', 4).cad).toBe('ready');
    expect(deriveAnalysisStatus({ file2dPath: drawing, featureGraph: measured('dm_v6'), chosenFamilyHint: 'forged' }, 'none', 4).cad).toBe('stale');
  });

  it('is costed from a volume entered by hand when its drawing was never measured', () => {
    expect(deriveAnalysisStatus({ file2dPath: drawing, volume: 1200 }, 'none', 4)).toMatchObject({ cad: 'not_required', ready: true });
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
    expect(deriveAnalysisStatus({ itemType: 'specification', file2dPath: 'org/anodize-spec.pdf' }, 'none', CURRENT))
      .toEqual({ cad: 'not_required', drawing: 'not_required', casting: 'not_required', cam: 'not_required', cost: 'not_required', ready: true, missing: [] });
  });
});

describe('a machined part\'s CAM programs (user decisions 2026-12-09: cutting timed from CAM only, generated automatically)', () => {
  /** A machined part that has its place: the machine its programs are planned for is its route's there. */
  const milled = (over: Partial<AnalysisStatusInput> = {}) => part({ featureGraph: analysed('milled'), materialGrade: 'Aluminum 6061', scenarioOverrides: { location: 'India' }, ...over });

  it('are needed once the features are current, for a machined part made by machining', () => {
    expect(camRequired('milled', null)).toBe(true);
    expect(camRequired('turned', 'Machining')).toBe(true);
    expect(camRequired('mill_turn', 'Stock Machining')).toBe(true);
    expect(camRequired('milled', 'Die Casting')).toBe(false);
    expect(camRequired('sheet_metal', null)).toBe(false);
    expect(deriveAnalysisStatus(milled(), 'none', CURRENT, true, [])).toMatchObject({ cam: 'none', ready: false, missing: ['cam_programs'] });
  });

  it('are current while the model, the material\'s cutting group and the process are what they were generated from', () => {
    const item = milled();
    expect(deriveAnalysisStatus(item, 'none', CURRENT, true, [camFingerprint(item)])).toMatchObject({ cam: 'ready', ready: true, missing: [] });
    // Another aluminium grade cuts the same; steel does not.
    expect(camFingerprint(milled({ materialGrade: 'Aluminum 7075' }))).toBe(camFingerprint(item));
    const steel = milled({ materialGrade: 'AISI 1045 steel' });
    expect(deriveAnalysisStatus(steel, 'none', CURRENT, true, [camFingerprint(item)])).toMatchObject({ cam: 'stale', missing: ['cam_programs'] });
    // Kept before fingerprints were recorded: generated again once.
    expect(camStatusOf([null], camFingerprint(item))).toBe('stale');
  });

  it('are not missing while the part has no place it is made in: there is no machine to plan them for until it is costed there', () => {
    const unplaced = milled({ scenarioOverrides: { processGroup: 'Stock Machining' } });
    expect(deriveAnalysisStatus(unplaced, 'none', CURRENT, true, [])).toMatchObject({ cam: 'not_required', ready: true, missing: [] });
    // Given its place, they are asked for; programs it already has are judged whatever its place.
    expect(deriveAnalysisStatus(milled({ scenarioOverrides: { processGroup: 'Stock Machining', location: 'India' } }), 'none', CURRENT, true, []))
      .toMatchObject({ cam: 'none', missing: ['cam_programs'] });
    expect(deriveAnalysisStatus(unplaced, 'none', CURRENT, true, ['kept from another model']).cam).toBe('stale');
  });

  it('wait for the features, and are not asked about where CAM is not read', () => {
    // The family is known once the features are extracted: CAM is asked about then (the run reads the status again before it).
    expect(deriveAnalysisStatus(milled({ featureGraph: null }), 'none', CURRENT, true, [])).toMatchObject({ missing: ['cad_features'] });
    expect(deriveAnalysisStatus(milled(), 'none', CURRENT)).toMatchObject({ cam: 'not_required', ready: true });
  });

  it('a part with only its drawing has none and needs none: its cutting is timed by the calculators (user decision 2026-12-15)', () => {
    const drawing = part({ file3dPath: null, file2dPath: 'p.pdf', drawingIntelligence: {}, scenarioOverrides: { location: 'India' }, featureGraph: { classification: { family: 'milled' }, summary: { drawingMeasure: { extractionVersion: 'dm_v6', volumeMm3: 1000 } } } });
    const status = deriveAnalysisStatus(drawing, 'none', CURRENT, true, []);
    expect(status.cam).toBe('not_required');
    expect(status.missing).not.toContain('cam_programs');
    // The same part once it has a model is planned from the model, as ever.
    expect(deriveAnalysisStatus({ ...drawing, file3dPath: 'p.step' }, 'ready', CURRENT, true, []).cam).toBe('none');
  });

  it('are planned again when the planning, the drawing\'s finish and tolerances, the part\'s threads or the bought piece change', () => {
    const item = milled();
    expect(JSON.parse(camFingerprint(item))).toContain(CAM_PLANNING_VERSION);
    // The drawing asks for a finish or a toleranced hole: the programs ream and semi-finish, so they are planned again.
    expect(camFingerprint({ ...item, surfaceFinishRa: 0.8 })).not.toBe(camFingerprint(item));
    const holes = (span: number) => milled({ drawingIntelligence: { clearanceHoles: [{ diameterMm: 8, tolerancePlus: span, toleranceMinus: 0 }] } });
    expect(camFingerprint(holes(0.02))).not.toBe(camFingerprint(holes(0.03)));
    // A thread read from the drawing later: the programs tap it.
    expect(camFingerprint(milled({ drawingIntelligence: { threads: [{ size: 'M6', count: 4 }] } }))).not.toBe(camFingerprint(item));
    // The stock form or the place (the piece's sizes) the quote buys from.
    expect(camFingerprint(milled({ scenarioOverrides: { stockForm: 'plate' } }))).not.toBe(camFingerprint(item));
  });

  it('never hold an Apply back: the cutting is then not costed', () => {
    expect(blocksApply(['cad_features', 'cam_programs'])).toEqual(['cad_features']);
    expect(blocksApply(['cam_programs'])).toEqual([]);
  });

  it('is out of date when the part was classified by older part-family rules than the engine has, so a classifier fix reaches it', () => {
    const classified = (v?: string) => part({ featureGraph: { feature_graph_version: CURRENT, machining_features_version: MACHINING_FEATURES_VERSION, classification: { family: 'mill_turn', ...(v ? { classificationSignals: { classification_version: v } } : {}) } } });
    expect(deriveAnalysisStatus(classified('v6'), 'none', CURRENT)).toMatchObject({ cad: 'stale', ready: false, missing: ['cad_features'] });
    expect(deriveAnalysisStatus(classified(CLASSIFICATION_VERSION), 'none', CURRENT).cad).toBe('ready');
    // No stamp at all: no telling which rules made it, left as it is.
    expect(deriveAnalysisStatus(classified(), 'none', CURRENT).cad).toBe('ready');
  });

  it('states the version the CAD engine stamps (cad-engine component_feature_analyzer.py CLASSIFICATION_VERSION)', () => {
    const engine = readFileSync(join(__dirname, '../../../../cad-engine/shared/component_feature_analyzer.py'), 'utf8');
    expect(engine.match(/^CLASSIFICATION_VERSION = "([^"]+)"/m)?.[1]).toBe(CLASSIFICATION_VERSION);
  });
});

describe('the saved cost against what it was worked out from', () => {
  const graph = (analyzedAt: string) => ({ classification: { family: 'milled' }, feature_graph_version: CURRENT, machining_features_version: MACHINING_FEATURES_VERSION, analyzed_at: analyzedAt }) as AnalysisStatusInput['featureGraph'];
  const from = costedFromFingerprint({ featureGraph: graph('2026-12-10T08:00Z'), drawingIntelligence: { analyzedAt: 'd1' } }, ['p2', 'p1'], 'build-1');
  const applied = (costedFrom?: string) => ({ location: 'India', appliedScenario: { revision: 3, status: 'applied', ...(costedFrom ? { costedFrom } : {}) } });

  it('changes with a new analysis, a new drawing reading and new or removed NC programs; not with the programs\' order', () => {
    expect(costedFromFingerprint({ featureGraph: graph('2026-12-10T08:00Z'), drawingIntelligence: { analyzedAt: 'd1' } }, ['p1', 'p2'], 'build-1')).toBe(from);
    expect(costedFromFingerprint({ featureGraph: graph('2026-12-10T09:00Z'), drawingIntelligence: { analyzedAt: 'd1' } }, ['p1', 'p2'], 'build-1')).not.toBe(from);
    expect(costedFromFingerprint({ featureGraph: graph('2026-12-10T08:00Z'), drawingIntelligence: { analyzedAt: 'd2' } }, ['p1', 'p2'], 'build-1')).not.toBe(from);
    expect(costedFromFingerprint({ featureGraph: graph('2026-12-10T08:00Z'), drawingIntelligence: { analyzedAt: 'd1' } }, ['p1', 'p3'], 'build-1')).not.toBe(from);
    expect(costedFromFingerprint({ featureGraph: graph('2026-12-10T08:00Z'), drawingIntelligence: { analyzedAt: 'd1' } }, ['p1'], 'build-1')).not.toBe(from);
  });

  it('changes with the code that works the cost out: a saved cost of other cost engines is out of date', () => {
    expect(costedFromFingerprint({ featureGraph: graph('2026-12-10T08:00Z'), drawingIntelligence: { analyzedAt: 'd1' } }, ['p1', 'p2'], 'build-2')).not.toBe(from);
  });

  it('is current when the applied scenario was worked out from what the part has now, out of date when not or when it recorded nothing', () => {
    expect(appliedCostStatusOf(applied(from), from)).toBe('ready');
    expect(appliedCostStatusOf(applied('older'), from)).toBe('stale');
    expect(appliedCostStatusOf(applied(), from)).toBe('stale');
  });

  it('is not required with no saved cost: never applied, or no place it is made in', () => {
    expect(appliedCostStatusOf(null, from)).toBe('not_required');
    expect(appliedCostStatusOf({ location: 'India' }, from)).toBe('not_required');
    expect(appliedCostStatusOf({ location: 'India', appliedScenario: { revision: 0, status: 'failed' } }, from)).toBe('not_required');
    expect(appliedCostStatusOf({ appliedScenario: { revision: 3, status: 'applied' } }, from)).toBe('not_required');
  });

  it('comes last in what is missing, and never holds an Apply back: an Apply is what brings it up to date', () => {
    const s = deriveAnalysisStatus(part({ featureGraph: analysed('milled', CURRENT - 1) }), 'none', CURRENT, undefined, undefined, 'stale');
    expect(s).toMatchObject({ cost: 'stale', ready: false, missing: ['cad_features', 'applied_cost'] });
    expect(blocksApply(['cam_programs', 'applied_cost'])).toEqual([]);
    expect(deriveAnalysisStatus(part(), 'none', CURRENT, undefined, undefined, 'ready')).toMatchObject({ cost: 'ready', ready: true, missing: [] });
  });
});

describe('a machining part read by an older feature recognition (MACHINING_FEATURES_VERSION)', () => {
  const read = (family: string, stamp?: string) => part({
    featureGraph: { classification: { family }, feature_graph_version: CURRENT, ...(stamp ? { machining_features_version: stamp } : {}) },
  });

  it('is read again: one that states an older recognition, and one made before the stamp', () => {
    for (const family of ['milled', 'turned', 'mill_turn']) {
      expect(deriveAnalysisStatus(read(family, MACHINING_FEATURES_VERSION), 'none', CURRENT).cad).toBe('ready');
      expect(deriveAnalysisStatus(read(family, 'mf_v1'), 'none', CURRENT).cad).toBe('stale');
      expect(deriveAnalysisStatus(read(family), 'none', CURRENT).cad).toBe('stale');
    }
  });

  it('leaves every other family alone: a recognition change for machining re-reads no sheet metal, plastic or cast part', () => {
    for (const family of ['sheet_metal', 'plastic', 'casting']) {
      expect(deriveAnalysisStatus(read(family), 'none', CURRENT).cad).toBe('ready');
    }
  });
});

describe('the planner version the stored CAM programs are compared with (CAM_PLANNING_VERSION)', () => {
  it('is the CAD engine\'s own (cam/generate.py VERSION), as its planner lock records it: a step there with none here would leave every stored program as it is', () => {
    const lock = JSON.parse(readFileSync(join(__dirname, '../../../../cad-engine/cam/planner.lock.json'), 'utf8')) as Record<string, { version: string }>;
    expect(lock['cam.generate'].version).toBe(CAM_PLANNING_VERSION);
    const engine = readFileSync(join(__dirname, '../../../../cad-engine/cam/generate.py'), 'utf8');
    expect(/^VERSION = "([^"]+)"/m.exec(engine)?.[1]).toBe(CAM_PLANNING_VERSION);
  });
});

describe('the recognition version a machining part\'s analysis is compared with (MACHINING_FEATURES_VERSION)', () => {
  it('is the CAD engine\'s own (machining/__init__.py VERSION), as its lock records it: a step there with none here would leave every analysed part as it is', () => {
    const lock = JSON.parse(readFileSync(join(__dirname, '../../../../cad-engine/cam/planner.lock.json'), 'utf8')) as Record<string, { version: string }>;
    expect(lock.machining.version).toBe(MACHINING_FEATURES_VERSION);
    const engine = readFileSync(join(__dirname, '../../../../cad-engine/machining/__init__.py'), 'utf8');
    expect(/^VERSION = "([^"]+)"/m.exec(engine)?.[1]).toBe(MACHINING_FEATURES_VERSION);
  });
});
