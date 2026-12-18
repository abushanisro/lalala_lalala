import {
  assemblyTree,
  interferenceFindings,
  type AssemblyRow,
  type InterferenceResult,
} from '../../../modules/dfm/assembly-interference';

const at = (x: number) => [1, 0, 0, 0, 1, 0, 0, 0, 1, x, 0, 0];
const row = (over: Partial<AssemblyRow> & { id: string }): AssemblyRow => ({
  parentId: null,
  name: over.id,
  itemType: 'child_part',
  placements: null,
  stepPath: null,
  ...over,
});

describe("a BOM assembly as the engine's tree", () => {
  const ROWS: AssemblyRow[] = [
    row({ id: 'A', name: 'Top', itemType: 'assembly', placements: [at(99)] }),
    row({
      id: 'S',
      parentId: 'A',
      name: 'Sub',
      itemType: 'sub_assembly',
      placements: [at(0), at(5)],
    }),
    row({
      id: 'P1',
      parentId: 'S',
      name: 'Box',
      placements: [at(1)],
      stepPath: 'o/box.step',
    }),
    row({
      id: 'P2',
      parentId: 'A',
      name: 'Box again',
      placements: [at(50)],
      stepPath: 'o/box.step',
    }),
    row({ id: 'P3', parentId: 'A', name: 'Gasket', stepPath: null }),
    row({ id: 'SPEC', parentId: 'A', name: 'Anodize spec', itemType: 'specification' }),
    row({ id: 'X', parentId: null, name: 'Another assembly', itemType: 'assembly' }),
  ];

  it("keeps each line's placements in its parent, sends one file per stored path, leaves out specifications, and sends a part with no STEP file without one", () => {
    const built = assemblyTree('A', ROWS)!;
    expect(built.tree).toEqual({
      name: 'Top',
      kind: 'assembly',
      children: [
        {
          name: 'Sub',
          kind: 'assembly',
          placements: [at(0), at(5)],
          children: [
            { name: 'Box', kind: 'part', placements: [at(1)], file: '0000.step' },
          ],
        },
        { name: 'Box again', kind: 'part', placements: [at(50)], file: '0000.step' },
        { name: 'Gasket', kind: 'part' },
      ],
    });
    expect([...built.files]).toEqual([['0000.step', 'o/box.step']]);
  });

  it('a sub-assembly can be checked on its own, and an unknown line gives nothing', () => {
    expect(assemblyTree('S', ROWS)!.tree.children).toHaveLength(1);
    expect(assemblyTree('nope', ROWS)).toBeNull();
  });

  it('a placement that is not 12 numbers is left out (one instance where its parent is), never guessed', () => {
    const built = assemblyTree('A', [
      row({ id: 'A', itemType: 'assembly' }),
      row({ id: 'P', parentId: 'A', placements: [[1, 2, 3]], stepPath: 'p.step' }),
    ])!;
    expect(built.tree.children?.[0]).toEqual({
      name: 'P',
      kind: 'part',
      file: '0000.step',
    });
  });

  it('a loop in stored data is cut', () => {
    const built = assemblyTree('A', [
      row({ id: 'A', parentId: 'B', itemType: 'assembly' }),
      row({ id: 'B', parentId: 'A', itemType: 'assembly' }),
    ])!;
    expect(built.tree.children?.[0]?.children).toEqual([]);
  });
});

describe("the engine's interference as findings", () => {
  const hit = (a: string, b: string, volume: number) => ({
    a: { name: a, path: `Top > ${a}` },
    b: { name: b, path: `Top > ${b}` },
    volume_mm3: volume,
    centre_mm: [1, 2, 3],
    extent_mm: [1, 1, 1],
  });
  const result = (over: Partial<InterferenceResult> = {}): InterferenceResult => ({
    version: 'clash_2',
    status: 'complete',
    instances: 12,
    pairs: { apart_by_box: 40, compared: 6, no_shared_volume: 3, failed: 0 },
    interferences: [],
    not_checked: [],
    skipped_parts: [],
    ...over,
  });

  it('the same two parts at several places are one finding, the largest volume first; each stands on the solids', () => {
    const { findings, check } = interferenceFindings(
      result({
        interferences: [
          hit('Insert', 'Housing', 160.26),
          hit('Housing', 'Insert', 160.26),
          hit('Dowel', 'Housing', 4.82),
        ],
      }),
    );
    expect(findings.map((f) => f.title)).toEqual([
      '2 places where Housing and Insert share volume: up to 160.26 mm³',
      'Dowel and Housing share volume: 4.82 mm³',
    ]);
    expect(findings[0]).toMatchObject({
      check: 'Interference',
      path: '3d',
      severity: 'major',
      confidence: 'verified',
    });
    expect(findings[0]!.evidence[0]).toMatchObject({
      source: 'cad_geometry',
      knowledge: 'verified',
      says: '160.26 mm³ shared around (1, 2, 3) mm',
    });
    expect(check).toMatchObject({
      status: 'failed',
      detail: '3 interferences; 12 placed instances, 6 pairs compared',
    });
  });

  it('passes only when every part was checked and none shares volume', () => {
    expect(interferenceFindings(result()).check.status).toBe('passed');
    const partial = interferenceFindings(
      result({
        status: 'partial',
        skipped_parts: [{ name: 'Gasket', reason: 'no_file' }],
        not_checked: [{ reason: 'time_budget', count: 4, detail: '' }],
      }),
    ).check;
    expect(partial).toMatchObject({
      status: 'not_evaluated',
      detail:
        '12 placed instances, 6 pairs compared; 1 part not checked (no file); 4 pairs not compared (time budget)',
    });
  });
});
