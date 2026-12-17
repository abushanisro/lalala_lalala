import { readFileSync } from 'fs';
import { join } from 'path';
import { CASTING_LOOKUP_KEYS, holeCastability, holeProximityCastability, resolveCastingReference } from '../../../../../modules/bom-items/costing/casting/casting-reference';
import { resolveCanonicalOperation } from '../../../../../modules/bom-items/costing/machining/process/canonical-operation';
import { featureInstances, resolveFeatureRequirements, type ManualTolerance } from '../../../../../modules/bom-items/costing/shared/tolerance/feature-tolerances';
import { evaluateMachiningNeed, resolveOperationLinks } from '../../../../../modules/bom-items/costing/shared/tolerance/machining-need';
import { resolveCapabilityTable, resolveCompanyCapability, resolveIsoTable } from '../../../../../modules/bom-items/costing/shared/tolerance/process-capability';
import { operationThatMakes } from '../../../../../modules/bom-items/services/feature-tolerance.service';

// Real data only, read from memory/ with the staging CSV reader.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { readCsv } = require('../../../../../../migrations/scripts/lib/memory-machine-seed.js');
const MEM = join(__dirname, '../../../../../../../memory');
const csv = (rel: string): Array<Record<string, any>> => readCsv(join(MEM, rel)).rows;

const capability = resolveCapabilityTable(csv('machining/lookup/tblGtolProcessCapabilities.csv'));
const iso = resolveIsoTable(csv('Standards/lookup/iso286_standard_tolerances.csv'));
const links = resolveOperationLinks(csv('machining/lookup/operation_capability_process.csv'));
const dc = resolveCastingReference({
  variables: csv('Die Casting/Die casting_variables.csv').map((r) => ({ key: String(r['Variable Name']), value: r['String Value'] })),
  lookups: Object.fromEntries(CASTING_LOOKUP_KEYS.map((k) => [k, csv(`Die Casting/Lookup/${k}.csv`)])),
}).reference!;
const HPDC = 'High Pressure Die Casting';

// Casting-extractor-shaped feature graph: a toleranced hole, a hole below the
// HPDC minimum diameter, a deep hole, a planar face, an untoleranced hole.
const graph = {
  features: [
    {
      feature_type: 'SimpleHole', variant: 'through', occurrences: [
        { face_ids: [1], source_face_stable_ids: ['a'], diameter_mm: 10, depth_mm: 20 },
        { face_ids: [2], source_face_stable_ids: ['b'], diameter_mm: 2, depth_mm: 4 },
        { face_ids: [3], source_face_stable_ids: ['c'], diameter_mm: 5, depth_mm: 40 },
        { face_ids: [4], source_face_stable_ids: ['d'], diameter_mm: 8, depth_mm: 10 },
      ],
    },
    { feature_type: 'PlanarFace', variant: 'default', occurrences: [{ face_ids: [0], source_face_stable_ids: ['p'], extent_mm: 50 }] },
  ],
};
const inst = featureInstances(graph);
const key = (label: string) => inst.find((i) => i.label === label)!.key!;
const manual: ManualTolerance[] = [
  { featureKey: key('SimpleHole:1'), category: 'diamTolerance', value: 0.009 }, // band 18 um @10 mm = IT7
  { featureKey: key('PlanarFace:1'), category: 'flatness', value: 0.03 },        // 30 um @50 mm = IT7
];
const resolved = resolveFeatureRequirements({ instances: inst, manual, policy: { mode: 'assume_achieved' }, callouts: [] });
const result = evaluateMachiningNeed({
  primaryProcess: HPDC, features: resolved.instances, capability, iso, links,
  formability: ({ instance }) => {
    if (instance.featureType !== 'SimpleHole') return null;
    const c = holeCastability(dc, HPDC, 'Aluminum', instance.sizeMm!, instance.depthMm);
    return { formable: c.castable, detail: c.detail } as any;
  },
});
const f = (label: string) => result.features.find((x) => x.label === label)!;
const ops = (label: string) => f(label).candidates.map((c) => c.operation);

describe('what Auto amounts to on a cast part (HPDC)', () => {
  it('is what the casting holds on a feature it forms, and what the drilling holds on a hole it cannot cast', () => {
    // An 8 mm hole is cast: the casting sets its tolerances.
    expect(f('SimpleHole:4')).toMatchObject({ verdict: 'as_primary', forming: null, assumed: { process: HPDC } });
    // A 2 mm hole is below the least castable diameter: it is drilled after casting, and it is the drilling that sets its tolerances.
    const small = f('SimpleHole:2');
    expect(small.forming?.operation).toBe('Drilling');
    expect(small).toMatchObject({ primaryProcess: HPDC, assumed: { process: 'Drilling' } });
    expect(small.assumed.holds.find((a) => a.category === 'roughness')).toMatchObject({ best: 1.6, worst: 6.3 });
    expect(small.assumed.holds.find((a) => a.category === 'diamTolerance')?.grade).toEqual({ best: 11, worst: 15 });
  });
});

describe('evaluateMachiningNeed (HPDC, real capability + castability data)', () => {
  it('an IT7 hole is beyond HPDC: reamed or bored, never just drilled', () => {
    expect(f('SimpleHole:1').verdict).toBe('needs_machining');
    expect(ops('SimpleHole:1')).toEqual(expect.arrayContaining(['Reaming', 'Boring']));
    expect(ops('SimpleHole:1')).not.toContain('Drilling');
    expect(f('SimpleHole:1').rejected.find((r) => r.operation === 'Drilling')!.reason).toMatch(/IT11/);
  });

  it('a hole below the HPDC minimum diameter is machined even with no tolerance', () => {
    expect(f('SimpleHole:2').verdict).toBe('needs_machining');
    expect(f('SimpleHole:2').reasons.join(' ')).toMatch(/minimum/);
    // Made from solid by drilling; no tolerance, so nothing finishes it.
    expect(f('SimpleHole:2').forming?.operation).toBe('Drilling');
    expect(ops('SimpleHole:2')).toEqual([]);
  });

  it('a hole deeper than tblMaxHoleDepth allows is machined', () => {
    expect(f('SimpleHole:3').verdict).toBe('needs_machining');
    expect(f('SimpleHole:3').reasons.join(' ')).toMatch(/max/);
  });

  it('an IT7 flat face is finished by fine milling or grinding, not plain milling', () => {
    expect(f('PlanarFace:1').verdict).toBe('needs_machining');
    const cands = f('PlanarFace:1').candidates.map((c) => c.capabilityProcess);
    expect(cands).toEqual(expect.arrayContaining(['Milling Fine', 'Surface Grinding']));
    expect(cands).not.toContain('Milling');
  });

  it('a castable hole with no requirement stays as cast, and machining is required overall', () => {
    expect(f('SimpleHole:4').verdict).toBe('as_primary');
    expect(f('SimpleHole:4').candidates).toEqual([]);
    expect(result.machiningRequired).toBe(true);
  });
});

describe('other casting features (real memory/Die Casting tables)', () => {
  const prox = csv('Die Casting/Lookup/tblHighPressureDieCastingProximity.csv');
  const min5 = Number([...prox].reverse().find((r) => Number(r['Hole Diameter (mm)']) <= 5)!['Minimum Distance (mm)']);
  const z: [number, number, number] = [0, 0, 1];
  const hole = (x: number) => ({ diameterMm: 5, centroidMm: [x, 0, 0] as [number, number, number], axis: z });

  it('two parallel holes closer than the HPDC minimum wall cannot both be cored', () => {
    // Axes 5.5 mm apart: wall = 5.5 - 2.5 - 2.5 = 0.5 mm.
    const c = holeProximityCastability(dc, HPDC, hole(0), [{ label: 'SimpleHole:9', ...hole(5.5) }]);
    expect(0.5).toBeLessThan(min5);
    expect(c.castable).toBe(false);
    expect(c.detail).toMatch(/SimpleHole:9/);
  });

  it('a wall at or above the minimum is castable; a perpendicular hole is not compared', () => {
    expect(holeProximityCastability(dc, HPDC, hole(0), [{ label: 'a', ...hole(10) }]).castable).toBe(true);
    const across = { label: 'b', diameterMm: 5, centroidMm: [5.5, 0, 0] as [number, number, number], axis: [1, 0, 0] as [number, number, number] };
    expect(holeProximityCastability(dc, HPDC, hole(0), [across]).castable).toBe(true);
  });

  it('no proximity rows for another process: undecided, not assumed', () => {
    expect(holeProximityCastability(dc, 'Sand Casting', hole(0), []).castable).toBeNull();
  });

  it('a stepped hole with a step below the casting minimum is formed by Step Drilling', () => {
    const stepped = featureInstances({ features: [{ id: 'msh', feature_type: 'MultiStepHole', variant: 'stepped', occurrences: [
      { face_ids: [1, 2, 3], source_face_stable_ids: ['s1', 's2', 's3'], max_diameter_mm: 8,
        steps: [{ diameter_mm: 8, depth_mm: 4 }, { diameter_mm: 5, depth_mm: 6 }, { diameter_mm: 2, depth_mm: 3 }] },
    ] }] });
    expect(stepped[0]!.steps!.map((s) => s.diameterMm)).toEqual([8, 5, 2]);
    const need = evaluateMachiningNeed({
      primaryProcess: HPDC,
      features: resolveFeatureRequirements({ instances: stepped, manual: [], policy: { mode: 'assume_achieved' }, callouts: [] }).instances,
      capability, iso, links,
      formability: ({ instance }) => {
        const checks = instance.steps!.map((st) => holeCastability(dc, HPDC, 'Aluminum', st.diameterMm, st.depthMm));
        return { formable: checks.some((c) => c.castable === false) ? false : true, detail: checks.map((c) => c.detail).join('; ') } as const;
      },
    });
    expect(need.features[0]!.verdict).toBe('needs_machining');
    expect(need.features[0]!.forming?.operation).toBe('Step Drilling');
  });
});

describe('a machined part: each feature is judged by the operation that makes it', () => {
  const machined = {
    features: [
      { feature_type: 'SimpleHole', variant: 'blind', occurrences: [
        { face_ids: [1], source_face_stable_ids: ['m1'], diameter_mm: 4, depth_mm: 10 },
        { face_ids: [2], source_face_stable_ids: ['m2'], diameter_mm: 4, depth_mm: 10 },
      ] },
      { feature_type: 'Edge', variant: 'round', occurrences: [{ face_ids: [3], source_face_stable_ids: ['m3'] }] },
    ],
  };
  const instances = featureInstances(machined);
  const keyOf = (label: string) => instances.find((i) => i.label === label)!.key!;
  const capabilityOf = new Map(links.map((l) => [l.operation, l.capabilityProcess]));
  const operationOf: Record<string, string> = { SimpleHole: 'Drilling', Edge: 'Rounding' };
  const run = (manualRows: ManualTolerance[]) => evaluateMachiningNeed({
    primaryProcess: 'Machining',
    features: resolveFeatureRequirements({ instances, manual: manualRows, policy: { mode: 'assume_achieved' }, callouts: [] }).instances,
    capability, iso, links,
    primaryProcessOf: ({ instance }) => capabilityOf.get(operationOf[instance.featureType]!) ?? null,
  });

  it('with no requirement every feature is held by its operation, and what that operation holds is stated', () => {
    const r = run([]);
    expect(r.machiningRequired).toBe(false);
    const hole = r.features.find((f) => f.label === 'SimpleHole:1')!;
    expect(hole).toMatchObject({ verdict: 'as_primary', primaryProcess: 'Drilling' });
    expect(hole.achieved.map((a) => a.category)).toEqual(['diamTolerance', 'positionTolerance', 'roughness']);
    expect(hole.achieved[0]).toMatchObject({ best: 0.0375, worst: 0.24 });
  });

  it('a tolerance left on Auto amounts to what the operation that makes the feature holds, in every category the table has a row for', () => {
    const hole = run([]).features.find((f) => f.label === 'SimpleHole:1')!;
    expect(hole.assumed.process).toBe('Drilling');
    const held = new Map(hole.assumed.holds.map((a) => [a.category, a]));
    // A 4 mm hole: IT11 to IT15 is a band of 75 to 480 um. A size is written +/- half its band; a geometric tolerance is the zone itself.
    expect(held.get('diamTolerance')).toEqual({ category: 'diamTolerance', best: 0.0375, worst: 0.24, unit: 'mm', grade: { best: 11, worst: 15 } });
    expect(held.get('positionTolerance')).toMatchObject({ best: 0.075, worst: 0.48, unit: 'mm' });
    expect(held.get('roughness')).toEqual({ category: 'roughness', best: 1.6, worst: 6.3, unit: 'um', grade: null });
    // A bend angle is in degrees: drilling's row is a grade, which gives none, so nothing is stated for it.
    expect(held.has('bendAngleTolerance')).toBe(false);
    expect(hole.assumed.holds).toHaveLength(17);
    // No operation with a capability on file makes the rounded edge: nothing is assumed of it.
    expect(run([]).features.find((f) => f.label === 'Edge:1')!.assumed).toEqual({ process: null, holds: [] });
  });

  it('a diameter finer than drilling holds needs a finer operation, and drilling itself is not offered again', () => {
    // +/-0.005 mm on a 4 mm hole: a 10 um band = IT6; drilling holds IT11 at best.
    const r = run([{ featureKey: keyOf('SimpleHole:1'), category: 'diamTolerance', value: 0.005 }]);
    const hole = r.features.find((f) => f.label === 'SimpleHole:1')!;
    expect(hole.verdict).toBe('needs_machining');
    expect(hole.reasons.join(' ')).toMatch(/IT6; Drilling best is IT11/);
    expect(hole.candidates.map((c) => c.capabilityProcess)).toEqual(expect.arrayContaining(['Reaming', 'Boring']));
    expect(hole.candidates.some((c) => c.capabilityProcess === 'Drilling')).toBe(false);
    expect(r.features.find((f) => f.label === 'SimpleHole:2')!.verdict).toBe('as_primary');
  });

  it('a feature whose operation has no capability on file is undecided when it carries a requirement, never passed', () => {
    const r = run([{ featureKey: keyOf('Edge:1'), category: 'tolerance', value: 0.05 }]);
    const edge = r.features.find((f) => f.label === 'Edge:1')!;
    expect(edge).toMatchObject({ verdict: 'undecided', primaryProcess: null, achieved: [] });
    expect(edge.reasons.join(' ')).toMatch(/no operation with a capability on file/);
  });
});

describe('a milled keyway is judged by the Milling capability, the link migration 1120 adds for Obround Slot Milling', () => {
  // The row migration 1120 adds to the staged table, built here beside the links of the reference CSV: the CSV may not hold it.
  const KEYWAY_LINK = { Operation: 'Obround Slot Milling', 'Capability Process': 'Milling', Basis: 'process family (user decision 2026-11-23)' };
  const withoutLink = links.filter((l) => l.operation !== KEYWAY_LINK.Operation);
  const withLink = [...withoutLink, ...resolveOperationLinks([KEYWAY_LINK])];

  const instances = featureInstances({ features: [{ feature_type: 'Keyway', variant: 'default', occurrences: [
    { face_ids: [1], source_face_stable_ids: ['k1'], extent_mm: 27 },
    { face_ids: [2], source_face_stable_ids: ['k2'], extent_mm: 27 },
  ] }] });
  // +/-0.1 mm at 27 mm is IT11, which milling holds; +/-0.005 mm is IT5, finer than milling's best.
  const manualRows: ManualTolerance[] = [
    { featureKey: instances[0]!.key!, category: 'tolerance', value: 0.1 },
    { featureKey: instances[1]!.key!, category: 'tolerance', value: 0.005 },
  ];
  // A machined part as feature-tolerance.service.ts judges it: each feature by the capability its own operation links to.
  const judge = (linkRows: typeof links, operationOf: (featureType: string, variant: string | null) => string | undefined) => {
    const capabilityOf = new Map(linkRows.map((l) => [l.operation, l.capabilityProcess]));
    return evaluateMachiningNeed({
      primaryProcess: 'Machining',
      features: resolveFeatureRequirements({ instances, manual: manualRows, policy: { mode: 'assume_achieved' }, callouts: [] }).instances,
      capability, iso, links: linkRows,
      primaryProcessOf: ({ instance }) => capabilityOf.get(operationOf(instance.featureType, instance.variant) ?? '') ?? null,
    }).features;
  };
  const labelled = (featureType: string, variant: string | null) => resolveCanonicalOperation(featureType, variant, 'milling')?.split(' // ')[0];

  it('the row is the one the migration writes', () => {
    const migration = readFileSync(join(__dirname, '../../../../../../migrations/1120_operation_capability_obround_slot_milling.sql'), 'utf8');
    expect(migration).toContain(JSON.stringify(KEYWAY_LINK));
  });

  it('a tolerance milling holds is held, and a finer one is short of Milling: neither is left undecided', () => {
    const [held, short] = judge(withLink, labelled);
    expect(held).toMatchObject({ verdict: 'as_primary', primaryProcess: 'Milling' });
    expect(held!.reasons.join(' ')).toMatch(/IT11; Milling holds IT9/);
    expect(short).toMatchObject({ verdict: 'needs_machining', primaryProcess: 'Milling', shortCategories: ['tolerance'] });
    expect(short!.reasons.join(' ')).toMatch(/IT5; Milling best is IT9/);
    // The operation that already mills the keyway is not offered to finish it, and is not turned away for want of a link.
    expect(short!.candidates.map((c) => c.operation)).not.toContain('Obround Slot Milling');
    expect(short!.rejected.map((r) => r.operation)).not.toContain('Obround Slot Milling');
  });

  it('the verdicts are the ones the keyway had while it was labelled Rough Milling', () => {
    const asRoughMilling = judge(withoutLink, () => 'Rough Milling');
    const now = judge(withLink, labelled);
    const verdictOf = ({ rejected: _rejected, ...rest }: (typeof now)[number]) => rest;
    expect(now.map(verdictOf)).toEqual(asRoughMilling.map(verdictOf));
    // The one difference: Obround Slot Milling is no longer listed as an operation with no capability linked.
    expect(asRoughMilling[1]!.rejected.filter((r) => !now[1]!.rejected.some((n) => n.operation === r.operation)))
      .toEqual([{ operation: 'Obround Slot Milling', reason: 'no capability process linked (operation_capability_process)' }]);
  });

  it('without the link a keyway with a tolerance is not judged at all', () => {
    for (const f of judge(withoutLink, labelled)) {
      expect(f).toMatchObject({ verdict: 'undecided', primaryProcess: null, achieved: [] });
      expect(f.reasons.join(' ')).toMatch(/no operation with a capability on file makes a Keyway/);
    }
  });
});

describe("a machined part under the company's rule (migration 1195): the mill holds down to 0.005 mm, finer goes to grinding", () => {
  const migration = readFileSync(join(__dirname, '../../../../../../migrations/1195_company_tolerance_capability.sql'), 'utf8');
  // The rule's rows as the migration stages them, on the reference table.
  const staged = JSON.parse(migration.slice(migration.indexOf('{"table_name"'), migration.indexOf("}'::jsonb") + 1).replace(/''/g, "'")) as { rows: Array<Record<string, unknown>> };
  const ruled = resolveCapabilityTable(csv('machining/lookup/tblGtolProcessCapabilities.csv'), resolveCompanyCapability(staged.rows));
  // The three links it adds, built here beside the links of the reference CSV: the CSV may not hold them.
  const ADDED = ['Slot Milling', 'Groove Milling', 'Perimeter Milling'].map((Operation) => ({ Operation, 'Capability Process': 'Milling', Basis: 'process family (migration 1195)' }));
  const withoutLinks = links.filter((l) => !ADDED.some((a) => a.Operation === l.operation));
  const withLinks = [...withoutLinks, ...resolveOperationLinks(ADDED)];

  // A milled part: a face, a pocket, a drilled hole, a slot, a groove and a cutout, each 20 mm (the hole 4 mm).
  const instances = featureInstances({ features: [
    { feature_type: 'PlanarFace', variant: 'default', occurrences: [{ face_ids: [0], source_face_stable_ids: ['a'], extent_mm: 20 }] },
    { feature_type: 'PocketV2', variant: 'default', occurrences: [{ face_ids: [1], source_face_stable_ids: ['b'], extent_mm: 20 }] },
    { feature_type: 'SimpleHole', variant: 'through', occurrences: [{ face_ids: [2], source_face_stable_ids: ['c'], diameter_mm: 4, depth_mm: 10 }] },
    { feature_type: 'Slot', variant: 'straight', occurrences: [{ face_ids: [3], source_face_stable_ids: ['d'], extent_mm: 20 }] },
    { feature_type: 'Slot', variant: 'groove', occurrences: [{ face_ids: [4], source_face_stable_ids: ['e'], extent_mm: 20 }] },
    { feature_type: 'Cutout', variant: 'default', occurrences: [{ face_ids: [5], source_face_stable_ids: ['f'], extent_mm: 20 }] },
  ] });
  // As feature-tolerance.service.ts judges a machined part: each feature by the capability its own operation links to.
  const judge = (value: number, table = ruled, linkRows = withLinks) => {
    const capabilityOf = new Map(linkRows.map((l) => [l.operation, l.capabilityProcess]));
    const judged = evaluateMachiningNeed({
      primaryProcess: 'Machining',
      features: resolveFeatureRequirements({
        instances, policy: { mode: 'assume_achieved' }, callouts: [],
        manual: instances.map((i) => ({ featureKey: i.key!, category: i.featureType === 'SimpleHole' ? 'diamTolerance' : 'tolerance', value })),
      }).instances,
      capability: table, iso, links: linkRows,
      primaryProcessOf: ({ instance }) => capabilityOf.get(resolveCanonicalOperation(instance.featureType, instance.variant, 'milling')?.split(' // ')[0] ?? '') ?? null,
    }).features;
    return Object.fromEntries(judged.map((f) => [f.label, f]));
  };

  it('the links are the ones the migration writes', () => {
    for (const link of ADDED) expect(migration).toContain(JSON.stringify(link));
  });

  it('holds +/-0.01 mm and +/-0.005 mm on every milled feature, with no other operation', () => {
    for (const value of [0.01, 0.005]) {
      const { 'SimpleHole:1': _hole, ...milled } = judge(value);
      expect(Object.values(milled).map((f) => [f.label, f.verdict, f.primaryProcess, f.candidates.length])).toEqual([
        ['PlanarFace:1', 'as_primary', 'Milling Fine', 0], ['PocketV2:1', 'as_primary', 'Milling', 0],
        ['Slot:1', 'as_primary', 'Milling', 0], ['Slot:2', 'as_primary', 'Milling', 0], ['Cutout:1', 'as_primary', 'Milling', 0],
      ]);
      for (const f of Object.values(milled)) expect(f.reasons.join(' ')).toMatch(/is no finer than the 0\.005 mm Milling( Fine)? holds by the company's rule/);
    }
    // By the reference alone the same +/-0.01 mm at 20 mm (IT6) is beyond milling and fine milling.
    const reference = judge(0.01, capability);
    for (const label of ['PlanarFace:1', 'PocketV2:1', 'Slot:1', 'Slot:2', 'Cutout:1']) expect(reference[label]!.verdict).toBe('needs_machining');
  });

  it('a drilled hole with such a tolerance is reamed or bored on the same machine: the drill is not in the rule', () => {
    const hole = judge(0.01)['SimpleHole:1']!;
    expect(hole).toMatchObject({ verdict: 'needs_machining', primaryProcess: 'Drilling' });
    expect(hole.candidates.map((c) => c.capabilityProcess)).toEqual(expect.arrayContaining(['Reaming', 'Boring']));
    expect(hole.candidates.find((c) => c.capabilityProcess === 'Reaming')!.detail.join(' ')).toMatch(/no finer than the 0\.005 mm Reaming holds by the company's rule/);
  });

  it('sends a tolerance finer than 0.005 mm to grinding: no process the rule names is offered for it', () => {
    // The rule's own rows: a row that names where it is validated is the grinding tier, not the rule.
    const named = new Set(staged.rows.filter((r) => !('Validated In' in r)).map((r) => r['Process']));
    const judged = judge(0.0045);
    for (const f of Object.values(judged)) {
      expect(f.verdict).toBe('needs_machining');
      expect(f.candidates.filter((c) => named.has(c.capabilityProcess))).toEqual([]);
    }
    // A face is surface ground, a hole is ground inside; a pocket, a slot and a cutout have no grinding operation on file, and say so.
    expect(judged['PlanarFace:1']!.candidates.map((c) => c.capabilityProcess)).toContain('Surface Grinding');
    expect(judged['SimpleHole:1']!.candidates.map((c) => c.capabilityProcess)).toContain('Cylindrical Grinding');
    expect(judged['SimpleHole:1']!.rejected.find((r) => r.operation === 'Reaming')!.reason).toMatch(/is finer than the 0\.005 mm Reaming holds by the company's rule/);
    for (const label of ['PocketV2:1', 'Slot:1', 'Slot:2', 'Cutout:1']) {
      expect(judged[label]!.candidates).toEqual([]);
      expect(judged[label]!.reasons.join(' ')).toMatch(/no (PocketV2|Slot|Cutout) finishing operation on file holds every requirement/);
    }
  });

  it('a hole finer than 0.005 mm was offered gun drilling, which the rule did not name: with the rows of migration 1198 it goes to grinding alone', () => {
    // +/-0.0045 mm on the 4 mm hole. By migration 1195 alone, gun drilling (IT5 by the reference) is among what holds it.
    expect(judge(0.0045)['SimpleHole:1']!.candidates.map((c) => c.capabilityProcess)).toContain('Gun Drilling');
    const sql = readFileSync(join(__dirname, '../../../../../../migrations/1198_company_tolerance_rule_machine_operations.sql'), 'utf8');
    const added = JSON.parse(sql.slice(sql.indexOf("jsonb_array_elements('[") + "jsonb_array_elements('".length, sql.indexOf("]'::jsonb") + 1).replace(/''/g, "'")) as Array<Record<string, unknown>>;
    const all = resolveCapabilityTable(csv('machining/lookup/tblGtolProcessCapabilities.csv'), resolveCompanyCapability([...staged.rows, ...added]));
    const hole = judge(0.0045, all)['SimpleHole:1']!;
    expect(hole.verdict).toBe('needs_machining');
    expect([...new Set(hole.candidates.map((c) => c.capabilityProcess))]).toEqual(['Cylindrical Grinding']);
    expect(hole.rejected.find((r) => r.operation === 'Gun Drilling')!.reason).toMatch(/is finer than the 0\.005 mm Gun Drilling holds by the company's rule/);
    // At 0.005 mm and coarser nothing moves: the hole is reamed or bored as before, and gun drilling is still one way to hold it.
    for (const value of [0.005, 0.01]) {
      expect(judge(value, all)['SimpleHole:1']!.candidates.map((c) => c.operation).sort()).toEqual(judge(value)['SimpleHole:1']!.candidates.map((c) => c.operation).sort());
    }
  });

  it('a face finer than grinding is graded to hold finds no operation, and says validating the ultra-precision tier is what is missing', () => {
    // +/-0.004 mm at 20 mm is IT4; the reference grades surface grinding IT5. Staged, the tier is validated nowhere.
    const face = judge(0.004)['PlanarFace:1']!;
    expect(face).toMatchObject({ verdict: 'needs_machining', candidates: [] });
    expect(face.rejected.find((r) => r.operation === 'Finish Plunge Grinding')!.reason)
      .toMatch(/Surface Grinding best is IT5; within the 0\.002 mm ultra-precision tier of Surface Grinding, which is not validated for this location/);
    // Validated for the part's location, surface grinding holds it and is offered.
    const rows = staged.rows.map((r) => (r['Process'] === 'Surface Grinding' ? { ...r, 'Validated In': ['India'] } : r));
    const validated = resolveCapabilityTable(csv('machining/lookup/tblGtolProcessCapabilities.csv'), resolveCompanyCapability(rows, 'India'));
    expect(judge(0.004, validated)['PlanarFace:1']!.candidates.map((c) => c.capabilityProcess)).toEqual(['Surface Grinding', 'Surface Grinding']);
    expect(judge(0.004, validated)['PlanarFace:1']!.candidates[0]!.detail.join(' ')).toMatch(/is validated to hold \(ultra-precision tier\)/);
  });

  it('without the links a slot, a groove and a cutout with a tolerance were not judged at all', () => {
    const judged = judge(0.01, ruled, withoutLinks);
    for (const label of ['Slot:1', 'Slot:2', 'Cutout:1']) {
      expect(judged[label]).toMatchObject({ verdict: 'undecided', primaryProcess: null });
      expect(judged[label]!.reasons.join(' ')).toMatch(/no operation with a capability on file makes a (Slot|Cutout)/);
    }
    expect(judged['PocketV2:1']!.verdict).toBe('as_primary');
  });

  it('says what a face left on Auto is held to: 0.005 mm at its finest', () => {
    const held = judge(0.01)['PlanarFace:1']!.assumed.holds.find((a) => a.category === 'tolerance')!;
    expect(held.best).toBe(0.005);
    expect(held.worst).toBeGreaterThan(held.best);
  });
});

describe('a turned diameter is judged by Turning, the link migration 1199 adds for Rough Turning', () => {
  const TURNING_LINK = { Operation: 'Rough Turning', 'Capability Process': 'Turning', Basis: 'process family (migration 1199)' };
  const withoutLink = links.filter((l) => l.operation !== 'Rough Turning');
  const withLink = [...withoutLink, ...resolveOperationLinks([TURNING_LINK])];
  // The capabilities as the application reads them: the reference under the company's rule (migrations 1195 and 1198).
  const sql = (file: string) => readFileSync(join(__dirname, '../../../../../../migrations', file), 'utf8').replace(/''/g, "'");
  const first = sql('1195_company_tolerance_capability.sql'), second = sql('1198_company_tolerance_rule_machine_operations.sql');
  const ruled = resolveCapabilityTable(csv('machining/lookup/tblGtolProcessCapabilities.csv'), resolveCompanyCapability([
    ...(JSON.parse(first.slice(first.indexOf('{"table_name"'), first.indexOf("}'::jsonb") + 1)) as { rows: Array<Record<string, unknown>> }).rows,
    ...(JSON.parse(second.slice(second.indexOf("jsonb_array_elements('[") + "jsonb_array_elements('".length, second.indexOf("]'::jsonb") + 1)) as Array<Record<string, unknown>>),
  ]));

  // A turned part: one diameter of 20 mm, 30 mm long.
  const instances = featureInstances({ features: [
    { id: 'od', feature_type: 'Ring', variant: 'outer_diameter', diameter_mm: 20, occurrences: [{ face_ids: [0], source_face_stable_ids: ['a'], depth_mm: 30, extent_mm: 30 }] },
  ] });
  const judge = (value: number, linkRows = withLink) => {
    const capabilityOf = new Map(linkRows.map((l) => [l.operation, l.capabilityProcess]));
    return evaluateMachiningNeed({
      primaryProcess: 'Machining',
      features: resolveFeatureRequirements({
        instances, policy: { mode: 'assume_achieved' }, callouts: [], manual: [{ featureKey: instances[0]!.key!, category: 'diamTolerance', value }],
      }).instances,
      capability: ruled, iso, links: linkRows,
      primaryProcessOf: ({ instance }) => capabilityOf.get(resolveCanonicalOperation(instance.featureType, instance.variant, 'turning')?.split(' // ')[0] ?? '') ?? null,
    }).features[0]!;
  };

  it('the row is the one the migration writes, and the operation is the one a turned diameter is made by', () => {
    expect(sql('1199_rough_turning_tolerance_capability.sql')).toContain(JSON.stringify(TURNING_LINK));
    expect(resolveCanonicalOperation('Ring', 'outer_diameter', 'turning')?.split(' // ')[0]).toBe('Rough Turning');
  });

  it('without the link a tolerance on a turned diameter was not judged at all', () => {
    const od = judge(0.01, withoutLink);
    expect(od).toMatchObject({ verdict: 'undecided', candidates: [] });
    expect(od.reasons.join(' ')).toMatch(/no operation with a capability on file makes a Ring \(outer_diameter\): its tolerances are not judged/);
  });

  it('the lathe holds it down to 0.005 mm, by the company\'s rule, with no other operation', () => {
    for (const value of [0.02, 0.01, 0.005]) {
      const od = judge(value);
      expect(od).toMatchObject({ verdict: 'as_primary', primaryProcess: 'Turning', candidates: [] });
      expect(od.reasons.join(' ')).toMatch(/is no finer than the 0\.005 mm Turning holds by the company's rule/);
    }
  });

  it('finer than 0.005 mm it goes to a cylindrical grinder, and to no grinder that grinds inside or grinds flats', () => {
    const od = judge(0.004);
    expect(od).toMatchObject({ verdict: 'needs_machining', primaryProcess: 'Turning', shortCategories: ['diamTolerance'] });
    expect(od.candidates.map((c) => [c.operation, c.capabilityProcess])).toEqual([['Cylindrical Grinder', 'Cylindrical Grinding']]);
    // The catalog lists these for a Ring whatever its variant: none of them grinds an outside diameter.
    for (const operation of ['Internal Grinder', 'Reciprocating Surface Grinder', 'Rotary Surface Grinder']) {
      expect(od.rejected.find((r) => r.operation === operation)?.reason).toBe(`${operation} does not grind an outside diameter or a groove`);
    }
    // The other operations of the lathe are held to the same 0.005 mm, and are not offered.
    expect(od.rejected.find((r) => r.operation === 'Plunging')!.reason).toMatch(/is finer than the 0\.005 mm Plunging holds by the company's rule/);
  });

  it('a bore is still offered the grinders that grind inside', () => {
    const hole = featureInstances({ features: [{ id: 'h', feature_type: 'SimpleHole', variant: 'through', occurrences: [{ face_ids: [1], source_face_stable_ids: ['b'], diameter_mm: 16, depth_mm: 20 }] }] });
    const capabilityOf = new Map(withLink.map((l) => [l.operation, l.capabilityProcess]));
    const judged = evaluateMachiningNeed({
      primaryProcess: 'Machining',
      features: resolveFeatureRequirements({ instances: hole, policy: { mode: 'assume_achieved' }, callouts: [], manual: [{ featureKey: hole[0]!.key!, category: 'diamTolerance', value: 0.004 }] }).instances,
      capability: ruled, iso, links: withLink,
      primaryProcessOf: ({ instance }) => capabilityOf.get(resolveCanonicalOperation(instance.featureType, instance.variant, 'turning')?.split(' // ')[0] ?? '') ?? null,
    }).features[0]!;
    expect(judged.candidates.map((c) => c.operation).sort()).toEqual(['ID Finish Plunge Grinding', 'ID Finish Traverse Grinding']);
  });
});

describe('an undercut (dovetail) groove is judged by the Milling capability, the link migration 1266 adds for Finish Dovetail Milling', () => {
  // The row migration 1266 adds to the staged table, built here beside the links of the reference CSV: the CSV may not hold it.
  const DOVETAIL_LINK = { Operation: 'Finish Dovetail Milling', 'Capability Process': 'Milling', Basis: 'process family (user decision 2026-12-16)' };
  const withoutLink = links.filter((l) => l.operation !== DOVETAIL_LINK.Operation);
  const withLink = [...withoutLink, ...resolveOperationLinks([DOVETAIL_LINK])];
  const instances = featureInstances({ features: [{ feature_type: 'Slot', variant: 'dovetail', occurrences: [
    { face_ids: [1], source_face_stable_ids: ['d1'], extent_mm: 3.37 },
    { face_ids: [2], source_face_stable_ids: ['d2'], extent_mm: 3.37 },
  ] }] });
  // A groove width of 3.302 mm: +/-0.0762 mm (the drawing's .130 +/-.003 in) is IT13 at that size, which milling holds; +/-0.002 mm is finer than its best.
  const manualRows: ManualTolerance[] = [
    { featureKey: instances[0]!.key!, category: 'tolerance', value: 0.0762 },
    { featureKey: instances[1]!.key!, category: 'tolerance', value: 0.002 },
  ];
  const judge = (linkRows: typeof links) => {
    const capabilityOf = new Map(linkRows.map((l) => [l.operation, l.capabilityProcess]));
    return evaluateMachiningNeed({
      primaryProcess: 'Machining',
      features: resolveFeatureRequirements({ instances, manual: manualRows, policy: { mode: 'assume_achieved' }, callouts: [] }).instances,
      capability, iso, links: linkRows,
      primaryProcessOf: ({ instance }) => capabilityOf.get(resolveCanonicalOperation(instance.featureType, instance.variant, 'milling')?.split(' // ')[0] ?? '') ?? null,
    }).features;
  };

  it('the groove keeps its own operation, the catalog\'s', () => {
    expect(resolveCanonicalOperation('Slot', 'dovetail', 'milling')).toBe('Finish Dovetail Milling // Slot');
  });

  it('the row is the one the migration writes', () => {
    const migration = readFileSync(join(__dirname, '../../../../../../migrations/1266_operation_capability_finish_dovetail_milling.sql'), 'utf8');
    expect(migration).toContain(JSON.stringify(DOVETAIL_LINK));
  });

  it('a tolerance milling holds is held, and a finer one is short of Milling: neither is left undecided', () => {
    const [held, short] = judge(withLink);
    expect(held).toMatchObject({ verdict: 'as_primary', primaryProcess: 'Milling' });
    expect(short).toMatchObject({ verdict: 'needs_machining', primaryProcess: 'Milling', shortCategories: ['tolerance'] });
  });

  it('without the link the groove\'s tolerances are not judged', () => {
    for (const feature of judge(withoutLink)) {
      expect(feature.verdict).toBe('undecided');
      expect(feature.reasons.join(' ')).toMatch(/no operation with a capability on file makes a Slot \(dovetail\)/);
    }
  });
});

// Found 2026-12-16: a 60.4 mm bore with a +/-0.0254 mm diameter and a 0.127 mm position was judged as drilled, fell short of what
// Drilling holds, and was given internal grinding on another machine. The cost engine bores a hole wider than the largest drill.
describe('a hole wider than the largest drill is judged by what Boring holds', () => {
  const instances = featureInstances({ features: [{ feature_type: 'SimpleHole', variant: 'blind', occurrences: [
    { face_ids: [1], source_face_stable_ids: ['b1'], diameter_mm: 60.4, depth_mm: 174.5 },
    { face_ids: [2], source_face_stable_ids: ['b2'], diameter_mm: 8, depth_mm: 20 },
  ] }] });
  const wide = instances.find((i) => i.sizeMm === 60.4)!, narrow = instances.find((i) => i.sizeMm === 8)!;
  const manualRows: ManualTolerance[] = [
    { featureKey: wide.key!, category: 'diamTolerance', value: 0.0254 }, { featureKey: wide.key!, category: 'positionTolerance', value: 0.127 },
    { featureKey: narrow.key!, category: 'diamTolerance', value: 0.0254 },
  ];
  const judge = (largestDrillMm: number | null) => {
    const capabilityOf = new Map(links.map((l) => [l.operation, l.capabilityProcess]));
    return evaluateMachiningNeed({
      primaryProcess: 'Machining',
      features: resolveFeatureRequirements({ instances, manual: manualRows, policy: { mode: 'assume_achieved' }, callouts: [] }).instances,
      capability, iso, links,
      primaryProcessOf: ({ instance }) => capabilityOf.get(operationThatMakes(resolveCanonicalOperation(instance.featureType, instance.variant, 'milling')?.split(' // ')[0], instance, largestDrillMm) ?? '') ?? null,
    }).features;
  };
  const of = (features: ReturnType<typeof judge>, key: string) => features.find((f) => f.featureKey === key)!;

  it('names the operation: drilled up to the largest drill, bored above it, and drilled when no largest drill is on file', () => {
    expect(operationThatMakes('Drilling', { sizeMm: 60.4, sizeSource: 'diameter_mm' }, 50)).toBe('Boring');
    expect(operationThatMakes('Drilling', { sizeMm: 50, sizeSource: 'diameter_mm' }, 50)).toBe('Drilling');
    expect(operationThatMakes('Drilling', { sizeMm: 60.4, sizeSource: 'diameter_mm' }, null)).toBe('Drilling');
    // Only a measured diameter, and only a hole that is drilled: a tapped hole, a pocket and a feature with no operation are left as they are.
    expect(operationThatMakes('Drilling', { sizeMm: 60.4, sizeSource: 'extent_mm' }, 50)).toBe('Drilling');
    expect(operationThatMakes('Tapping', { sizeMm: 60.4, sizeSource: 'diameter_mm' }, 50)).toBe('Tapping');
    expect(operationThatMakes(undefined, { sizeMm: 60.4, sizeSource: 'diameter_mm' }, 50)).toBeNull();
  });

  it('holds the bore\'s tolerances by its own boring: no finishing operation is called for', () => {
    const bore = of(judge(50), wide.key!);
    expect(bore).toMatchObject({ verdict: 'as_primary', primaryProcess: 'Boring', shortCategories: [] });
    expect(bore.candidates).toEqual([]);
  });

  it('was short of Drilling when judged as drilled, and a small hole of the same tolerance still is', () => {
    expect(of(judge(null), wide.key!)).toMatchObject({ verdict: 'needs_machining', primaryProcess: 'Drilling' });
    expect(of(judge(50), narrow.key!)).toMatchObject({ verdict: 'needs_machining', primaryProcess: 'Drilling', shortCategories: ['diamTolerance'] });
  });
});
