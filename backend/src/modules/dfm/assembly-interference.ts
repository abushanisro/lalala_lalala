// Interference between the parts of a BOM assembly, as the unified DFM report states it. Pure: the BOM rows in, the engine's result out.
//
// A BOM made from an import keeps each part's own STEP file and where its instances sit (bom_items.instance_placements, in the parent's
// frame; parent_item_id), not the assembly file: the assembly is described to the CAD engine as that tree (/assembly/interference/tree,
// contract clash_2), and every interference it measures on the solids is a finding (cad_geometry, verified).

import type { DfmCheck, DfmFinding } from './dfm-report';

/** One BOM line as the tree reads it. */
export interface AssemblyRow {
  id: string;
  parentId: string | null;
  name: string;
  itemType: string;
  placements: number[][] | null;
  /** The part's own STEP file (its stored path); null when it has none (a line with no 3D model, a mesh only). */
  stepPath: string | null;
}

export interface TreeNode { name: string; kind: 'assembly' | 'part'; placements?: number[][]; children?: TreeNode[]; file?: string }

/** The engine's interference result (cad-engine contract/interference.schema.json, clash_2), as far as the report reads it. */
export interface InterferenceResult {
  version: string;
  status: 'complete' | 'partial';
  instances: number;
  pairs: { apart_by_box: number; compared: number; no_shared_volume: number; failed: number };
  interferences: Array<{ a: { name: string; path: string }; b: { name: string; path: string }; volume_mm3: number; centre_mm: number[]; extent_mm: number[] }>;
  not_checked: Array<{ reason: string; count: number; detail: string }>;
  skipped_parts: Array<{ name: string; reason: string }>;
}

const ASSEMBLY_TYPES: ReadonlySet<string> = new Set(['assembly', 'sub_assembly']);
export const isAssemblyRow = (itemType: unknown): boolean => typeof itemType === 'string' && ASSEMBLY_TYPES.has(itemType);
const fmt = (n: number, digits = 2) => String(Number(n.toFixed(digits)));
const validPlacements = (p: number[][] | null): number[][] | undefined =>
  Array.isArray(p) && p.length > 0 && p.every((x) => Array.isArray(x) && x.length === 12 && x.every((v) => typeof v === 'number' && Number.isFinite(v))) ? p : undefined;

/**
 * The assembly under `rootId` as the engine's tree, and the part files it names (file name -> stored path, one per distinct path).
 * A specification line (no body) is left out; a part with no STEP file is sent without a file, so the engine lists it as not checked.
 */
export function assemblyTree(rootId: string, rows: readonly AssemblyRow[]): { tree: TreeNode; files: Map<string, string> } | null {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const root = byId.get(rootId);
  if (!root) return null;
  const children = new Map<string, AssemblyRow[]>();
  for (const r of rows) if (r.parentId) children.set(r.parentId, [...(children.get(r.parentId) ?? []), r]);
  const files = new Map<string, string>();
  const fileOf = new Map<string, string>();
  const seen = new Set<string>();
  const node = (row: AssemblyRow, isRoot: boolean): TreeNode | null => {
    if (seen.has(row.id)) return null;                                                   // a loop in stored data is cut, never followed
    seen.add(row.id);
    const placements = isRoot ? undefined : validPlacements(row.placements);
    const kids = children.get(row.id) ?? [];
    if (isAssemblyRow(row.itemType) || kids.length > 0) {
      return { name: row.name, kind: 'assembly', ...(placements ? { placements } : {}), children: kids.map((k) => node(k, false)).filter((n): n is TreeNode => n !== null) };
    }
    if (row.itemType === 'specification') return null;
    let file: string | undefined;
    if (row.stepPath) {
      file = fileOf.get(row.stepPath) ?? `${String(fileOf.size).padStart(4, '0')}.step`;
      fileOf.set(row.stepPath, file);
      files.set(file, row.stepPath);
    }
    return { name: row.name, kind: 'part', ...(placements ? { placements } : {}), ...(file ? { file } : {}) };
  };
  const tree = node(root, true);
  return tree ? { tree, files } : null;
}

const REFERENCE = 'CAD engine interference of the placed parts (/assembly/interference/tree, the solids as modelled at nominal size)';

/**
 * The engine's result as findings and the Interference check. Interferences of the same two parts are one finding with their count, the
 * largest volume first. A part not checked (no STEP file, unreadable) or a work bound reached keeps the check from reading as passed.
 */
export function interferenceFindings(result: InterferenceResult): { findings: Omit<DfmFinding, 'id'>[]; check: DfmCheck } {
  const groups = new Map<string, { a: string; b: string; volumes: number[]; first: InterferenceResult['interferences'][number] }>();
  for (const hit of result.interferences) {
    const [a, b] = [hit.a.name, hit.b.name].sort();
    const key = `${a}\u0000${b}`;
    const g = groups.get(key) ?? { a: a!, b: b!, volumes: [], first: hit };
    g.volumes.push(hit.volume_mm3);
    groups.set(key, g);
  }
  const findings = [...groups.values()].sort((x, y) => Math.max(...y.volumes) - Math.max(...x.volumes)).map((g): Omit<DfmFinding, 'id'> => {
    const most = Math.max(...g.volumes);
    const where = g.first.centre_mm.map((v) => fmt(v, 1)).join(', ');
    return {
      check: 'Interference', path: '3d', severity: 'major',
      title: `${g.volumes.length > 1 ? `${g.volumes.length} places where ` : ''}${g.a} and ${g.b} share volume: ${g.volumes.length > 1 ? 'up to ' : ''}${fmt(most)} mm³`,
      limit: 'no shared volume between two placed parts', reference: REFERENCE,
      recommendation: 'Where this is a fastener, a thread insert or a press fit modelled at its nominal size, it is intended and needs no change; otherwise move or resize one of the parts so they do not share volume.',
      confidence: 'verified',
      evidence: [{ source: 'cad_geometry', ref: `${g.first.a.path} / ${g.first.b.path}`, says: `${fmt(most)} mm³ shared around (${where}) mm`, knowledge: 'verified' }],
      faces: [],
    };
  });
  const skipped = result.skipped_parts.length, left = result.not_checked.reduce((n, x) => n + x.count, 0), failed = result.pairs.failed;
  const gaps = [
    skipped ? `${skipped} part${skipped === 1 ? '' : 's'} not checked (${[...new Set(result.skipped_parts.map((p) => p.reason.replace('_', ' ')))].join(', ')})` : '',
    left ? `${left} pair${left === 1 ? '' : 's'} not compared (${result.not_checked.map((x) => x.reason.replace(/_/g, ' ')).join(', ')})` : '',
    failed ? `${failed} pair${failed === 1 ? '' : 's'} the kernel could not compare` : '',
  ].filter(Boolean);
  const measured = `${result.instances} placed instances, ${result.pairs.compared} pairs compared`;
  const status: DfmCheck['status'] = findings.length > 0 ? 'failed' : result.status === 'complete' ? 'passed' : 'not_evaluated';
  return {
    findings,
    check: {
      check: 'Interference', name: 'Geometric interference', path: '3d', status,
      detail: `${findings.length > 0 ? `${result.interferences.length} interference${result.interferences.length === 1 ? '' : 's'}; ` : ''}${measured}${gaps.length ? `; ${gaps.join('; ')}` : ''}`,
    },
  };
}
