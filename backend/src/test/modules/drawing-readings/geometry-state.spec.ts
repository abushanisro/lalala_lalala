import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';

import { GEOMETRY_STATES, geometryStateOf, type AdoptedBuild } from '../../../modules/drawing-readings/geometry-state';

const drawing = 'u/p/bom-items/i1/2d/1_part.pdf';
const solid = 'u/p/bom-items/i1/3d/2_part-from-drawing.step';
const build = (over: Partial<AdoptedBuild> = {}): AdoptedBuild => ({
  id: 'm1', status: 'verified', drawing_path: drawing, builder_version: 'd3b_3', verifier_version: 'd3v_2',
  verification: { version: 'd3v_2', mismatches: [], views: [], sizes: [], units: { unit: 'mm', status: 'stated', converted: false, mmPerUnit: 1, why: '', ok: true } } as never,
  step_path: solid, approved_by: null, approved_at: null, adopted_at: '2026-12-10T10:00:00.000Z', ...over,
});

describe("where a part's geometry comes from", () => {
  it('a part with a model and no adopted build of it is native: the customer\'s own CAD model', () => {
    expect(geometryStateOf({ file3dPath: 'a.step', fileStepPath: 'a.step', file2dPath: drawing }, [])).toEqual({ state: 'native', says: "The customer's own CAD model.", reconstruction: null });
    expect(geometryStateOf({ file3dPath: 'a.stl' }, [build()]).state).toBe('native');   // the adopted solid is another file
    expect(geometryStateOf({ fileBoardPath: 'board.zip' }, []).state).toBe('native');
  });

  it('a part with only a drawing is drawing only, and one with neither has none', () => {
    expect(geometryStateOf({ file2dPath: drawing }, [])).toEqual({ state: 'drawing_only', says: 'No 3D model: read and costed from the drawing.', reconstruction: null });
    expect(geometryStateOf({ file2dPath: drawing }, [build()]).state).toBe('drawing_only');   // its solid is no longer its model
    expect(geometryStateOf({}, []).state).toBe('none');
  });

  it('a part whose model is the solid of an adopted, verified build is reconstructed and verified', () => {
    const state = geometryStateOf({ file2dPath: drawing, file3dPath: solid, fileStepPath: solid }, [build()]);
    expect(state).toEqual({
      state: 'reconstructed', says: 'Built from the drawing and verified against it.',
      reconstruction: { buildId: 'm1', validation: 'verified', builder: 'd3b_3', verifier: 'd3v_2', unit: 'mm', unitConverted: false, approvedBy: null, approvedAt: null, adoptedAt: '2026-12-10T10:00:00.000Z', fromCurrentDrawing: true },
    });
  });

  it('an approved build names who approved it and when, and says "an engineer" when the name is not known', () => {
    const approved = build({ status: 'needs_review', approved_by: 'u7', approved_at: '2026-12-11T08:30:00.000Z' });
    const part = { file2dPath: drawing, file3dPath: solid, fileStepPath: solid };
    expect(geometryStateOf(part, [approved], new Map([['u7', 'R. Engineer']]))).toMatchObject({
      says: 'Built from the drawing, approved by R. Engineer on 2026-12-11.',
      reconstruction: { validation: 'approved', approvedBy: { id: 'u7', name: 'R. Engineer' }, approvedAt: '2026-12-11T08:30:00.000Z' },
    });
    expect(geometryStateOf(part, [approved]).says).toBe('Built from the drawing, approved by an engineer on 2026-12-11.');
  });

  it('an adopted build that was neither verified nor approved is shown as unsupported, never as verified', () => {
    const state = geometryStateOf({ file3dPath: solid, fileStepPath: solid }, [build({ status: 'needs_review' })]);
    expect(state.reconstruction?.validation).toBe('unsupported');
    expect(state.says).toBe('Built from the drawing: its record shows neither a passed check nor an approval.');
    // An approval with no approver is no approval.
    expect(geometryStateOf({ file3dPath: solid }, [build({ status: 'needs_review', approved_at: '2026-12-11T08:30:00.000Z' })]).reconstruction?.validation).toBe('unsupported');
  });

  it('of several adoptions of the same file the newest counts, and a solid of an older drawing says so', () => {
    const older = build({ id: 'm1', adopted_at: '2026-12-01T00:00:00.000Z' });
    const newer = build({ id: 'm2', adopted_at: '2026-12-09T00:00:00.000Z', drawing_path: 'u/p/bom-items/i1/2d/0_old.pdf' });
    const state = geometryStateOf({ file2dPath: drawing, file3dPath: solid, fileStepPath: solid }, [older, newer]);
    expect(state.reconstruction).toMatchObject({ buildId: 'm2', fromCurrentDrawing: false });
    expect(geometryStateOf({ file3dPath: solid }, [build({ adopted_at: null })]).state).toBe('native');   // built, never made the model
  });

  it('never says estimated: the name exists so that nothing enters under another', () => {
    expect(GEOMETRY_STATES).toContain('estimated');
    const parts = [{}, { file2dPath: drawing }, { file3dPath: solid }, { file3dPath: 'a.step' }, { fileBoardPath: 'b.zip' }, { file2dPath: drawing, file3dPath: solid, fileStepPath: solid }];
    const builds = [[], [build()], [build({ status: 'needs_review' })], [build({ status: 'needs_review', approved_by: 'u', approved_at: '2026-12-11T08:30:00.000Z' })]];
    for (const part of parts) for (const adopted of builds) expect(geometryStateOf(part, adopted).state).not.toBe('estimated');
  });
});

describe('what may make a solid from a drawing', () => {
  const root = join(__dirname, '../../../');
  const sources = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'test' || name === 'node_modules' ? [] : sources(path);
    return /\.ts$/.test(name) && !/\.spec\.ts$/.test(name) ? [path] : [];
  });
  const using = (pattern: RegExp) => sources(root).filter(path => pattern.test(readFileSync(path, 'utf8'))).map(path => path.slice(root.length)).sort();

  it('only the drawing models service asks the engine to build one, and only it names and stores the file', () => {
    expect(using(/\}\/drawing\/build\b/)).toEqual(['modules/drawing-readings/drawing-models.service.ts']);
    expect(using(/\bstepFileName\(/)).toEqual(['modules/drawing-readings/drawing-model.ts', 'modules/drawing-readings/drawing-models.service.ts']);
  });

  it('only its adoption, after a passed check or an approval, sets a part\'s model to such a file', () => {
    const service = readFileSync(join(root, 'modules/drawing-readings/drawing-models.service.ts'), 'utf8');
    const writes = service.match(/file3dPath: [^,}]+/g) ?? [];
    expect(writes).toEqual(['file3dPath: row.step_path!']);
    expect(service.match(/this\.adopt\(/g)).toHaveLength(2);   // after an approval, and after a build that ended verified
  });
});
