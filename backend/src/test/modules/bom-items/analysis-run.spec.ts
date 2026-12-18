import {
  deriveAnalysisStatus,
  MACHINING_FEATURES_VERSION,
} from '../../../modules/bom-items/analysis-status';
import {
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';

import {
  AnalysisRunService,
  RUN_AGAIN_AFTER_MS,
  mayPass,
  runAccount,
} from '../../../modules/bom-items/services/analysis-run.service';
import { familiesOfProcessGroup } from '../../../modules/bom-items/costing/shared/core/part-family-process-group';
import { AutoFillService } from '../../../modules/bom-items/services/auto-fill.service';

const V = 4;
const graph = (family: string, version = V) => ({
  classification: { family },
  feature_graph_version: version,
  machining_features_version: MACHINING_FEATURES_VERSION,
});

describe('deriveAnalysisStatus: the chosen process against the analysed family', () => {
  const base = { file3dPath: 'p.step', featureGraph: graph('milled') };

  it("is ready when the stored features are the chosen process's, or the process has no extractor of its own", () => {
    expect(
      deriveAnalysisStatus({ ...base, chosenFamilyHint: 'milled' }, 'none', V).cad,
    ).toBe('ready');
    expect(deriveAnalysisStatus({ ...base, chosenFamilyHint: null }, 'none', V).cad).toBe(
      'ready',
    );
    expect(deriveAnalysisStatus(base, 'none', V).cad).toBe('ready');
  });

  it('is stale (analyse again) when the process needs another extractor than the stored features came from', () => {
    const s = deriveAnalysisStatus({ ...base, chosenFamilyHint: 'die_cast' }, 'none', V);
    expect(s.cad).toBe('stale');
    expect(s.missing).toEqual(['cad_features']);
  });

  it('a part analysed as a die casting whose Process is now Forging is analysed again as a forging', () => {
    const hint = familiesOfProcessGroup('Forging')[0];
    expect(hint).toBe('forged');
    const s = deriveAnalysisStatus(
      { file3dPath: 'p.stl', featureGraph: graph('die_cast'), chosenFamilyHint: hint },
      'none',
      V,
    );
    expect(s).toMatchObject({ cad: 'stale', ready: false, missing: ['cad_features'] });
  });

  it('never asks for an analysis of a part with no 3D file', () => {
    expect(
      deriveAnalysisStatus(
        { file3dPath: null, featureGraph: null, chosenFamilyHint: 'die_cast' },
        'none',
        V,
      ).ready,
    ).toBe(true);
  });
});

describe('the family hint a chosen Process sends the cad-engine', () => {
  const hint = (group: string) =>
    AutoFillService.prototype.familyHintForProcessGroup.call(null, group);

  it('is the first family the Process is costed as; none for a Process with no cost model', () => {
    expect(hint('Forging')).toBe('forged');
    expect(hint('Rapid Prototyping')).toBe('additive');
    expect(hint('Roto & Blow Molding')).toBe('roto_blow');
    expect(hint('Sheet Plastic')).toBeUndefined();
  });

  it('is "machined" for Machining, so the geometry picks the machining family; a process costed as one family still names it', () => {
    expect(hint('Machining')).toBe('machined');
    expect(hint('Stock Machining')).toBe('machined');
    expect(hint('Multi-Spindle Machining')).toBe('turned');
    expect(hint('2-Model Machining')).toBe('two_model');
    expect(
      deriveAnalysisStatus(
        {
          file3dPath: 'p.step',
          featureGraph: graph('mill_turn'),
          chosenFamilyHint: hint('Machining'),
        },
        'none',
        V,
      ).cad,
    ).toBe('ready');
  });

  it('is none for Assembly and Part Assembly: each is costed from its BOM and the Cost Guide, and the cad-engine has no extractor to force for it', () => {
    expect(familiesOfProcessGroup('Assembly')).toEqual(['assembly']);
    expect(hint('Assembly')).toBeUndefined();
    expect(familiesOfProcessGroup('Part Assembly')).toEqual(['part_assembly']);
    expect(hint('Part Assembly')).toBeUndefined();
  });
});

describe('AnalysisRunService.ensureCurrent', () => {
  const input = { bomItemId: 'i1', userId: 'u', organizationId: 'o', token: 't' };
  const ready = {
    cad: 'ready',
    drawing: 'not_required',
    casting: 'not_required',
    ready: true,
    missing: [],
  };
  const needsCad = {
    cad: 'none',
    drawing: 'none',
    casting: 'not_required',
    ready: false,
    missing: ['cad_features'],
  };
  const needsCasting = {
    cad: 'ready',
    drawing: 'not_required',
    casting: 'none',
    ready: false,
    missing: ['casting_analysis'],
  };

  function build(
    statuses: object[],
    item: object = { id: 'i1', file2dPath: null },
    findOne = jest.fn().mockResolvedValue(item),
  ) {
    const queue = [...statuses];
    const reanalysis = {
      reanalyze: jest.fn().mockResolvedValue({}),
      analyzeDrawing: jest.fn().mockResolvedValue({}),
    };
    const casting = { request: jest.fn().mockResolvedValue({}) };
    const scenarios = { reapply: jest.fn().mockResolvedValue({}) };
    const svc = new AnalysisRunService(
      { findOne } as never,
      {
        forItem: jest
          .fn()
          .mockImplementation(() =>
            Promise.resolve(queue.length > 1 ? queue.shift() : queue[0]),
          ),
      } as never,
      reanalysis as never,
      casting as never,
      { cadAnalysisProgress: jest.fn().mockResolvedValue(null) } as never,
      { generate: jest.fn().mockResolvedValue([]) } as never,
      scenarios as never,
    );
    return { svc, reanalysis, casting, scenarios };
  }

  it('refuses to run without an organization context', async () => {
    const { svc, reanalysis } = build([needsCad]);
    await expect(svc.ensureCurrent({ ...input, organizationId: '' })).rejects.toThrow(
      /No organization context/,
    );
    expect(reanalysis.reanalyze).not.toHaveBeenCalled();
  });

  it('refuses a part the caller cannot read before it touches any run state', async () => {
    const findOne = jest.fn().mockRejectedValue(new Error('not found'));
    const { svc, reanalysis } = build([needsCad], undefined, findOne);
    await expect(svc.ensureCurrent(input)).rejects.toThrow('not found');
    expect(findOne).toHaveBeenCalledWith('i1', 'u', 't');
    expect(reanalysis.reanalyze).not.toHaveBeenCalled();
    expect((svc as unknown as { active: Map<string, unknown> }).active.size).toBe(0);
  });

  it('does nothing when every analysis is current', async () => {
    const { svc, reanalysis, casting } = build([ready]);
    const r = await svc.ensureCurrent(input);
    expect(r.ran).toEqual([]);
    expect(r.status.ready).toBe(true);
    expect(reanalysis.reanalyze).not.toHaveBeenCalled();
    expect(casting.request).not.toHaveBeenCalled();
  });

  it('runs the CAD analysis when the features are missing, then reports the status after it', async () => {
    const { svc, reanalysis } = build([needsCad, ready]);
    const r = await svc.ensureCurrent(input);
    expect(reanalysis.reanalyze).toHaveBeenCalledTimes(1);
    expect(r.ran).toEqual(['cad_features']);
    expect(r.status.ready).toBe(true);
  });

  it('asks for the casting analysis only after the features have decided the family', async () => {
    const order: string[] = [];
    const { svc, reanalysis, casting } = build([needsCad, needsCasting, needsCasting]);
    reanalysis.reanalyze.mockImplementation(() => {
      order.push('cad');
      return Promise.resolve({});
    });
    casting.request.mockImplementation(() => {
      order.push('casting');
      return Promise.resolve({});
    });
    const r = await svc.ensureCurrent(input);
    expect(order).toEqual(['cad', 'casting']);
    expect(r.ran).toEqual(['cad_features', 'casting_analysis']);
  });

  it('reads the drawing when there is a PDF not read yet, and a drawing failure never fails the run', async () => {
    const { svc, reanalysis } = build([needsCad, ready], {
      id: 'i1',
      file2dPath: 'd.pdf',
    });
    reanalysis.analyzeDrawing.mockRejectedValue(new Error('not a vector PDF'));
    const r = await svc.ensureCurrent(input);
    expect(reanalysis.analyzeDrawing).toHaveBeenCalledTimes(1);
    expect(r.ran).toEqual(['cad_features']);
  });

  it('fails the run when the CAD analysis fails: nothing after it means anything without the features', async () => {
    const { svc, reanalysis, casting } = build([needsCad]);
    reanalysis.reanalyze.mockRejectedValue(new Error('CAD engine unreachable'));
    await expect(svc.ensureCurrent(input)).rejects.toThrow('CAD engine unreachable');
    expect(casting.request).not.toHaveBeenCalled();
  });

  it('a casting analysis that is refused leaves the geometry analysis standing and the status says it is still missing', async () => {
    const { svc, casting } = build([needsCasting]);
    casting.request.mockRejectedValue(new Error('no worker'));
    const r = await svc.ensureCurrent(input);
    expect(r.ran).toEqual([]);
    expect(r.status.missing).toEqual(['casting_analysis']);
  });

  describe('the saved cost, worked out again from a new analysis', () => {
    const costStale = {
      ...ready,
      cost: 'stale',
      ready: false,
      missing: ['applied_cost'],
    };
    const camAndCostStale = {
      ...ready,
      cam: 'stale',
      cost: 'stale',
      ready: false,
      missing: ['cam_programs', 'applied_cost'],
    };

    it('applies the saved scenario again when the analysis it was costed from changed, and nothing else', async () => {
      const { svc, reanalysis, scenarios } = build([
        costStale,
        costStale,
        costStale,
        { ...ready, cost: 'ready' },
      ]);
      const r = await svc.ensureCurrent(input);
      expect(scenarios.reapply).toHaveBeenCalledWith({
        bomItemId: 'i1',
        userId: 'u',
        organizationId: 'o',
        token: 't',
      });
      expect(reanalysis.reanalyze).not.toHaveBeenCalled();
      expect(r.ran).toEqual(['applied_cost']);
      expect(r.status.ready).toBe(true);
    });

    it('applies it after the CAM programs are generated again, not before', async () => {
      const { svc, scenarios } = build([
        camAndCostStale,
        camAndCostStale,
        costStale,
        { ...ready, cost: 'ready' },
      ]);
      const r = await svc.ensureCurrent(input);
      expect(r.ran).toEqual(['cam_programs', 'applied_cost']);
      expect(scenarios.reapply).toHaveBeenCalledTimes(1);
    });

    it('keeps the saved cost when the CAM programs could not be generated: it is not replaced by one of an unfinished analysis', async () => {
      const { svc, scenarios } = build([camAndCostStale]);
      await svc.ensureCurrent(input);
      expect(scenarios.reapply).not.toHaveBeenCalled();
    });

    it('leaves the saved cost to a caller that applies the part itself next, and that is no failure', async () => {
      const { svc, scenarios } = build([costStale]);
      const r = await svc.ensureCurrent({ ...input, leaveCostToCaller: true });
      expect(scenarios.reapply).not.toHaveBeenCalled();
      expect(r.ran).toEqual([]);
      expect(
        (await svc.liveStatus({ id: 'i1', file2dPath: null } as never, 't')).failure,
      ).toBeNull();
    });

    it("a refused apply is the run's failure, said with its reason, so the same run is not started again and again", async () => {
      const { svc, scenarios } = build([costStale]);
      scenarios.reapply.mockRejectedValue(new Error('scenario_apply_in_progress'));
      const r = await svc.ensureCurrent(input);
      expect(r.ran).toEqual([]);
      expect(
        (await svc.liveStatus({ id: 'i1', file2dPath: null } as never, 't')).failure,
      ).toBe(
        'Its saved cost could not be worked out again (scenario_apply_in_progress).',
      );
    });
  });

  it('is single flight per item: a second call while one runs shares it, and a later call runs again', async () => {
    const { svc, reanalysis } = build([needsCad, ready]);
    let release!: () => void;
    reanalysis.reanalyze.mockReturnValue(
      new Promise((res) => {
        release = () => res({});
      }),
    );
    const first = svc.ensureCurrent(input);
    const second = svc.ensureCurrent(input);
    await new Promise((r) => setImmediate(r));
    release();
    const [a, b] = await Promise.all([first, second]);
    expect(reanalysis.reanalyze).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);
    reanalysis.reanalyze.mockResolvedValue({});
    const next = build([needsCad, ready]);
    await next.svc.ensureCurrent(input);
    expect(next.reanalysis.reanalyze).toHaveBeenCalledTimes(1);
  });

  it('different items do not wait for each other', async () => {
    const done = new Set<string>();
    const releases: Array<() => void> = [];
    const reanalyze = jest.fn().mockImplementation(
      (id: string) =>
        new Promise((res) => {
          releases.push(() => {
            done.add(id);
            res({});
          });
        }),
    );
    const svc = new AnalysisRunService(
      {
        findOne: jest
          .fn()
          .mockImplementation((id: string) => Promise.resolve({ id, file2dPath: null })),
      } as never,
      {
        forItem: jest
          .fn()
          .mockImplementation((item: { id: string }) =>
            Promise.resolve(done.has(item.id) ? ready : needsCad),
          ),
      } as never,
      { reanalyze, analyzeDrawing: jest.fn() } as never,
      { request: jest.fn() } as never,
      { cadAnalysisProgress: jest.fn().mockResolvedValue(null) } as never,
      { generate: jest.fn().mockResolvedValue([]) } as never,
      { reapply: jest.fn() } as never,
    );
    const a = svc.ensureCurrent(input);
    const b = svc.ensureCurrent({ ...input, bomItemId: 'i2' });
    await new Promise((r) => setImmediate(r));
    expect(reanalyze).toHaveBeenCalledTimes(2);
    releases.forEach((r) => r());
    await Promise.all([a, b]);
  });
});

describe('AnalysisRunService.start: the analysis starts by itself and the status says how it goes', () => {
  const input = { bomItemId: 'i1', userId: 'u', organizationId: 'o', token: 't' };
  const ready = {
    cad: 'ready',
    drawing: 'not_required',
    casting: 'not_required',
    ready: true,
    missing: [],
  };
  const needsCad = {
    cad: 'stale',
    drawing: 'not_required',
    casting: 'not_required',
    ready: false,
    missing: ['cad_features'],
  };
  const needsCasting = {
    cad: 'ready',
    drawing: 'not_required',
    casting: 'none',
    ready: false,
    missing: ['casting_analysis'],
  };
  const castingRunning = { ...needsCasting, casting: 'running' };
  const tick = () => new Promise((r) => setImmediate(r));

  function build(
    statusNow: () => object,
    item: {
      id: string;
      file3dPath?: string;
      file2dPath?: string | null;
      scenarioOverrides?: object;
    } = { id: 'i1', file3dPath: 'a.step' },
  ) {
    const reanalysis = {
      reanalyze: jest.fn().mockResolvedValue({}),
      analyzeDrawing: jest.fn().mockResolvedValue({}),
    };
    const casting = { request: jest.fn().mockResolvedValue({}) };
    const engine = { cadAnalysisProgress: jest.fn().mockResolvedValue(null) };
    const cam = { generate: jest.fn().mockResolvedValue([]) };
    const svc = new AnalysisRunService(
      {
        findOne: jest.fn().mockImplementation(() => Promise.resolve({ ...item })),
      } as never,
      {
        forItem: jest.fn().mockImplementation(() => Promise.resolve(statusNow())),
      } as never,
      reanalysis as never,
      casting as never,
      engine as never,
      cam as never,
      { reapply: jest.fn() } as never,
    );
    return { svc, reanalysis, casting, engine, item, cam };
  }

  it('answers at once with a run in progress, and the status is ready and idle when the run has ended', async () => {
    let analysed = false;
    const { svc, reanalysis, item } = build(() => (analysed ? ready : needsCad));
    let release!: () => void;
    reanalysis.reanalyze.mockReturnValue(
      new Promise((res) => {
        release = () => {
          analysed = true;
          res({});
        };
      }),
    );

    const started = await svc.start(input);
    expect(started).toMatchObject({
      ran: [],
      status: { ready: false, running: true, failure: null },
    });
    await tick();
    expect(await svc.liveStatus(item as never, 't')).toMatchObject({ running: true });

    release();
    await tick();
    await tick();
    expect(await svc.liveStatus(item as never, 't')).toMatchObject({
      ready: true,
      running: false,
      failure: null,
    });
    expect(reanalysis.reanalyze).toHaveBeenCalledTimes(1);
  });

  it("says where a run is: the engine's step, percent and time left for the run it was given, and nothing once the run has ended", async () => {
    let analysed = false;
    const { svc, reanalysis, engine, item } = build(() => (analysed ? ready : needsCad));
    let release!: () => void;
    reanalysis.reanalyze.mockReturnValue(
      new Promise((res) => {
        release = () => {
          analysed = true;
          res({});
        };
      }),
    );

    expect((await svc.start(input)).status.progress).toEqual({
      step: 'Starting the analysis',
      percent: null,
      elapsedSeconds: 0,
      remainingSeconds: null,
    });
    await tick();

    engine.cadAnalysisProgress.mockResolvedValue({
      step: 'Measuring the geometry',
      percent: 40,
      remainingSeconds: 12,
    });
    expect((await svc.liveStatus(item as never, 't')).progress).toEqual({
      step: 'Measuring the geometry',
      percent: 40,
      elapsedSeconds: 0,
      remainingSeconds: 12,
    });
    const runId = reanalysis.reanalyze.mock.calls[0][3];
    expect(runId).toEqual(expect.stringMatching(/^[0-9a-f-]{36}$/));
    expect(engine.cadAnalysisProgress).toHaveBeenLastCalledWith(runId);

    release();
    await tick();
    await tick();
    expect((await svc.liveStatus(item as never, 't')).progress).toBeNull();
  });

  it("keeps the engine's last account when it does not answer one read, the time left counted down by the time since and not said once it has run out", async () => {
    const { svc, reanalysis, engine, item } = build(() => needsCad);
    let release!: () => void;
    reanalysis.reanalyze.mockReturnValue(
      new Promise((res) => {
        release = () => res({});
      }),
    );
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    try {
      await svc.start(input);
      await tick();
      engine.cadAnalysisProgress.mockResolvedValue({
        step: 'Measuring the geometry',
        percent: 40,
        remainingSeconds: 12,
      });
      await svc.liveStatus(item as never, 't');

      engine.cadAnalysisProgress.mockResolvedValue(null);
      now.mockReturnValue(1_005_000);
      expect((await svc.liveStatus(item as never, 't')).progress).toEqual({
        step: 'Measuring the geometry',
        percent: 40,
        elapsedSeconds: 5,
        remainingSeconds: 7,
      });
      now.mockReturnValue(1_030_000);
      expect((await svc.liveStatus(item as never, 't')).progress).toMatchObject({
        elapsedSeconds: 30,
        remainingSeconds: null,
      });
    } finally {
      now.mockRestore();
      release();
      await tick();
      await tick();
    }
  });

  it("names the drawing while it is being read: the engine's analysis has ended by then, so it is not asked", async () => {
    let analysed = false;
    const { svc, reanalysis, engine, item } = build(() => (analysed ? ready : needsCad), {
      id: 'i1',
      file3dPath: 'a.step',
      file2dPath: 'd.pdf',
    });
    reanalysis.reanalyze.mockImplementation(() => {
      analysed = true;
      return Promise.resolve({});
    });
    let release!: () => void;
    reanalysis.analyzeDrawing.mockReturnValue(
      new Promise((res) => {
        release = () => res({});
      }),
    );
    await svc.start(input);
    await tick();
    await tick();
    engine.cadAnalysisProgress.mockClear();
    expect((await svc.liveStatus(item as never, 't')).progress).toMatchObject({
      step: 'Reading the drawing',
      percent: null,
      remainingSeconds: null,
    });
    expect(engine.cadAnalysisProgress).not.toHaveBeenCalled();
    release();
    await tick();
    await tick();
  });

  it('starts nothing for a part whose analysis is current', async () => {
    const { svc, reanalysis } = build(() => ready);
    expect(await svc.start(input)).toMatchObject({
      ran: [],
      status: { ready: true, running: false, failure: null },
    });
    await tick();
    expect(reanalysis.reanalyze).not.toHaveBeenCalled();
  });

  it('a second start while one runs joins it: the CAD engine runs once', async () => {
    let analysed = false;
    const { svc, reanalysis } = build(() => (analysed ? ready : needsCad));
    let release!: () => void;
    reanalysis.reanalyze.mockReturnValue(
      new Promise((res) => {
        release = () => {
          analysed = true;
          res({});
        };
      }),
    );
    await svc.start(input);
    await svc.start(input);
    await tick();
    release();
    await tick();
    await tick();
    expect(reanalysis.reanalyze).toHaveBeenCalledTimes(1);
  });

  it('remembers why the CAD analysis failed, until a new run starts', async () => {
    const { svc, reanalysis, item } = build(() => needsCad);
    reanalysis.reanalyze.mockRejectedValue(new Error('CAD engine unreachable'));
    await svc.start(input);
    await tick();
    await tick();
    expect(await svc.liveStatus(item as never, 't')).toMatchObject({
      running: false,
      failure: 'CAD engine unreachable',
    });

    let release!: () => void;
    reanalysis.reanalyze.mockReturnValue(
      new Promise((res) => {
        release = () => res({});
      }),
    );
    expect((await svc.start(input)).status).toMatchObject({
      running: true,
      failure: null,
    });
    release();
    await tick();
    await tick();
  });

  it('a failure stops counting once the part changes (a new file, another process)', async () => {
    const { svc, reanalysis, item } = build(() => needsCad);
    reanalysis.reanalyze.mockRejectedValue(new Error('the file could not be read'));
    await svc.start(input);
    await tick();
    await tick();
    expect((await svc.liveStatus(item as never, 't')).failure).toBe(
      'the file could not be read',
    );
    expect(
      (await svc.liveStatus({ ...item, file3dPath: 'b.step' } as never, 't')).failure,
    ).toBeNull();
    expect(
      (
        await svc.liveStatus(
          { ...item, scenarioOverrides: { processGroup: 'Forging' } } as never,
          't',
        )
      ).failure,
    ).toBeNull();
  });

  it('a run that leaves the part unanalysed with nothing still running is a failure with its reason, so it is not asked for again', async () => {
    const refused = build(() => needsCasting);
    refused.casting.request.mockRejectedValue(new Error('no worker'));
    await refused.svc.start(input);
    await tick();
    await tick();
    expect((await refused.svc.liveStatus(refused.item as never, 't')).failure).toMatch(
      /casting analysis could not be started/,
    );

    const stillStale = build(() => needsCad);
    await stillStale.svc.start(input);
    await tick();
    await tick();
    expect(
      (await stillStale.svc.liveStatus(stillStale.item as never, 't')).failure,
    ).toMatch(/still not analysed/);
  });

  it('a process changed while the run was going is not a failure: the part is simply not analysed for it yet, and the next run is its own', async () => {
    const part: { id: string; file3dPath: string; scenarioOverrides?: object } = {
      id: 'i1',
      file3dPath: 'a.step',
      scenarioOverrides: { processGroup: 'Forging' },
    };
    const { svc, reanalysis } = build(() => needsCad, part);
    let release!: () => void;
    reanalysis.reanalyze.mockReturnValueOnce(
      new Promise((res) => {
        release = () => res({});
      }),
    );
    await svc.start(input);
    await tick();
    part.scenarioOverrides = { processGroup: 'Machining' };
    release();
    await tick();
    await tick();
    expect(await svc.liveStatus({ ...part } as never, 't')).toMatchObject({
      ready: false,
      running: false,
      failure: null,
    });
    await svc.start(input);
    await tick();
    await tick();
    expect(reanalysis.reanalyze).toHaveBeenCalledTimes(2);
    expect((await svc.liveStatus({ ...part } as never, 't')).failure).toMatch(
      /still not analysed/,
    );
  });

  it('a casting analysis left running by the run is not a failure: it finishes on its own', async () => {
    let queued = false;
    const { svc, casting, item } = build(() => (queued ? castingRunning : needsCasting));
    casting.request.mockImplementation(() => {
      queued = true;
      return Promise.resolve({});
    });
    await svc.start(input);
    await tick();
    await tick();
    expect(await svc.liveStatus(item as never, 't')).toMatchObject({
      casting: 'running',
      running: false,
      failure: null,
    });
  });

  it('refuses to start without an organization context', async () => {
    const { svc, reanalysis } = build(() => needsCad);
    await expect(svc.start({ ...input, organizationId: '' })).rejects.toThrow(
      /No organization context/,
    );
    expect(reanalysis.reanalyze).not.toHaveBeenCalled();
  });

  describe("a machined part's CAM programs, the run's last step", () => {
    const needsCam = {
      cad: 'ready',
      drawing: 'not_required',
      casting: 'not_required',
      cam: 'none',
      ready: false,
      missing: ['cam_programs'],
    };
    const done = { ...needsCam, cam: 'ready', ready: true, missing: [] };

    it('are generated once the features are current, and the run says so', async () => {
      let generated = false;
      const { svc, cam } = build(() => (generated ? done : needsCam));
      cam.generate.mockImplementation(() => {
        generated = true;
        return Promise.resolve([]);
      });
      const result = await svc.ensureCurrent(input);
      expect(cam.generate).toHaveBeenCalledWith({
        id: 'i1',
        userId: 'u',
        organizationId: 'o',
        token: 't',
      });
      expect(result).toMatchObject({ ran: ['cam_programs'], status: { ready: true } });
    });

    it('that cannot be generated leave the run failed with why, and are not asked for again until the part changes', async () => {
      const { svc, cam, item } = build(() => needsCam);
      cam.generate.mockRejectedValue(new Error('the drawing gives no overall size'));
      await svc.ensureCurrent(input);
      const live = await svc.liveStatus(item as never, 't');
      expect(live.failure).toBe(
        'Its CAM programs could not be generated (the drawing gives no overall size), so its cutting is not costed.',
      );
    });

    it("are planned on the new route's machine, and the cost applied on that route, when the analysis has just changed the part's family; on its saved cost's machine and kept route otherwise", async () => {
      const needsAll = {
        cad: 'none',
        drawing: 'not_required',
        casting: 'not_required',
        cam: 'none',
        ready: false,
        missing: ['cad_features', 'cam_programs'],
      };
      const run = async (familyAfter: string) => {
        let analysed = false,
          generated = false;
        const cam = { generate: jest.fn(), generateOnNewRoute: jest.fn() };
        for (const planned of [cam.generate, cam.generateOnNewRoute])
          planned.mockImplementation(() => {
            generated = true;
            return Promise.resolve([]);
          });
        let applied = false;
        const needsCost = { ...needsCam, cam: 'ready', missing: ['applied_cost'] };
        const scenarios = {
          reapply: jest.fn().mockImplementation(() => {
            applied = true;
            return Promise.resolve({});
          }),
        };
        const svc = new AnalysisRunService(
          {
            findOne: jest.fn().mockImplementation(() =>
              Promise.resolve({
                id: 'i1',
                file3dPath: 'a.step',
                familyClassification: analysed ? familyAfter : 'turned',
              }),
            ),
          } as never,
          {
            forItem: jest
              .fn()
              .mockImplementation(() =>
                Promise.resolve(
                  applied ? done : generated ? needsCost : analysed ? needsCam : needsAll,
                ),
              ),
          } as never,
          {
            reanalyze: jest.fn().mockImplementation(() => {
              analysed = true;
              return Promise.resolve({});
            }),
            analyzeDrawing: jest.fn(),
          } as never,
          { request: jest.fn() } as never,
          { cadAnalysisProgress: jest.fn().mockResolvedValue(null) } as never,
          cam as never,
          scenarios as never,
        );
        const result = await svc.ensureCurrent(input);
        expect(result).toMatchObject({
          ran: ['cad_features', 'cam_programs', 'applied_cost'],
          status: { ready: true },
        });
        return { ...cam, reapply: scenarios.reapply };
      };
      const part = { id: 'i1', userId: 'u', organizationId: 'o', token: 't' };
      const cost = { bomItemId: 'i1', userId: 'u', organizationId: 'o', token: 't' };
      const moved = await run('milled');
      expect(moved.generateOnNewRoute).toHaveBeenCalledWith(part);
      expect(moved.generate).not.toHaveBeenCalled();
      expect(moved.reapply).toHaveBeenCalledWith({ ...cost, familyChanged: true });
      const same = await run('turned');
      expect(same.generate).toHaveBeenCalledWith(part);
      expect(same.generateOnNewRoute).not.toHaveBeenCalled();
      expect(same.reapply).toHaveBeenCalledWith(cost);
    });

    it('are not generated while the features are still missing', async () => {
      const { svc, cam, reanalysis } = build(() => ({
        ...needsCam,
        cad: 'none',
        missing: ['cad_features', 'cam_programs'],
      }));
      reanalysis.reanalyze.mockRejectedValue(new Error('engine down'));
      await expect(svc.ensureCurrent(input)).rejects.toThrow('engine down');
      expect(cam.generate).not.toHaveBeenCalled();
    });
  });

  describe('a run that fails because the engine was busy or did not answer is tried again by itself (nobody is asked to retry)', () => {
    const needsCam = {
      cad: 'ready',
      drawing: 'not_required',
      casting: 'not_required',
      cam: 'none',
      ready: false,
      missing: ['cam_programs'],
    };
    const done = { ...needsCam, cam: 'ready', ready: true, missing: [] };
    const unwaited = (svc: AnalysisRunService) => {
      const waits: number[] = [];
      Object.assign(svc, {
        pause: (ms: number) => {
          waits.push(ms);
          return Promise.resolve();
        },
      });
      return waits;
    };

    it("tells a failure that may pass (no answer, busy) from the engine's answer to this model", () => {
      expect(
        mayPass(new ServiceUnavailableException('The CAD engine did not answer')),
      ).toBe(true);
      expect(
        mayPass(
          new UnprocessableEntityException(
            'Toolpaths could not be generated from this model',
          ),
        ),
      ).toBe(false);
      expect(mayPass(new Error('anything else'))).toBe(false);
    });

    it('the CAM programs of a large part: the first try times out, the next one gets them, and the run ends ready with no failure', async () => {
      let generated = false;
      const { svc, cam, item } = build(() => (generated ? done : needsCam));
      const waits = unwaited(svc);
      cam.generate
        .mockRejectedValueOnce(
          new ServiceUnavailableException(
            'The CAD engine did not answer, so no toolpaths were generated (timeout of 300000ms exceeded).',
          ),
        )
        .mockImplementation(() => {
          generated = true;
          return Promise.resolve([]);
        });
      const result = await svc.ensureCurrent(input);
      expect(cam.generate).toHaveBeenCalledTimes(2);
      expect(waits).toEqual([RUN_AGAIN_AFTER_MS[0]]);
      expect(result).toMatchObject({ ran: ['cam_programs'], status: { ready: true } });
      expect(await svc.liveStatus(item as never, 't')).toMatchObject({
        failure: null,
        retryable: false,
      });
    });

    it('the model analysis: an engine that is restarting is asked again, and the status says it is waited for meanwhile', async () => {
      let analysed = false;
      const { svc, reanalysis, item } = build(() => (analysed ? ready : needsCad));
      let goOn!: () => void;
      let waiting!: () => void;
      const reached = new Promise<void>((r) => {
        waiting = r;
      });
      Object.assign(svc, {
        pause: () => {
          waiting();
          return new Promise<void>((r) => {
            goOn = r;
          });
        },
      });
      reanalysis.reanalyze
        .mockRejectedValueOnce(
          new ServiceUnavailableException('The CAD engine is not answering'),
        )
        .mockImplementation(() => {
          analysed = true;
          return Promise.resolve({});
        });
      const run = svc.ensureCurrent(input);
      await reached;
      expect(await svc.liveStatus(item as never, 't')).toMatchObject({
        running: true,
        failure: null,
        progress: { step: 'Waiting for the CAD engine' },
      });
      goOn();
      expect(await run).toMatchObject({ ran: ['cad_features'], status: { ready: true } });
      expect(reanalysis.reanalyze).toHaveBeenCalledTimes(2);
    });

    it('gives up when the waits are used up, and says the failure may still pass, so the page starts it again later', async () => {
      const { svc, cam, item } = build(() => needsCam);
      const waits = unwaited(svc);
      cam.generate.mockRejectedValue(
        new ServiceUnavailableException('The CAD engine did not answer'),
      );
      await svc.ensureCurrent(input);
      expect(waits).toEqual([...RUN_AGAIN_AFTER_MS]);
      expect(cam.generate).toHaveBeenCalledTimes(RUN_AGAIN_AFTER_MS.length + 1);
      expect(await svc.liveStatus(item as never, 't')).toMatchObject({
        running: false,
        retryable: true,
        failure: expect.stringContaining('did not answer'),
      });
    });

    it('is not tried again when the engine answered that it cannot work this model: the same model gives the same answer', async () => {
      const { svc, cam, item } = build(() => needsCam);
      const waits = unwaited(svc);
      cam.generate.mockRejectedValue(
        new UnprocessableEntityException(
          'Toolpaths could not be generated from this model: no solid',
        ),
      );
      await svc.ensureCurrent(input);
      expect(waits).toEqual([]);
      expect(cam.generate).toHaveBeenCalledTimes(1);
      expect(await svc.liveStatus(item as never, 't')).toMatchObject({
        retryable: false,
        failure: expect.stringContaining('no solid'),
      });
    });
  });
});

describe("runAccount: where an analysis run's time went, in one line", () => {
  it("says each stage's time, a stage entered twice once, and leaves out what took no time", () => {
    const stages = [
      { doing: 'model' as const, at: 1_000 },
      { doing: 'drawing' as const, at: 13_100 },
      { doing: 'casting' as const, at: 13_110 },
      { doing: 'cam' as const, at: 13_120 },
      { doing: 'cost' as const, at: 155_420 },
    ];
    expect(
      runAccount(
        { startedAt: 1_000, stages },
        'ready (cad_features + cam_programs + applied_cost)',
        176_200,
      ),
    ).toBe(
      'ready (cad_features + cam_programs + applied_cost) in 175.2 s: model 12.1 s, cam 142.3 s, cost 20.8 s',
    );
  });

  it('counts the waits for an engine that did not answer, and how many times the run was tried', () => {
    const stages = [
      { doing: 'model' as const, at: 0 },
      { doing: 'waiting' as const, at: 95_000 },
      { doing: 'model' as const, at: 110_000 },
      { doing: 'waiting' as const, at: 205_000 },
      { doing: 'model' as const, at: 235_000 },
    ];
    expect(
      runAccount(
        { startedAt: 0, stages },
        'failed (the CAD engine has not answered for 90 s)',
        330_000,
      ),
    ).toBe(
      'failed (the CAD engine has not answered for 90 s) in 330.0 s: model 285.0 s, waiting 45.0 s (3 tries)',
    );
  });
});
