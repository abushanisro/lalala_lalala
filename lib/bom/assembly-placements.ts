// Where each instance of a part sits in an assembly, composed down the tree. Pure.
//
// A STEP assembly holds each part once and places it many times. The upload keeps those placements on the part's BOM item
// (`instancePlacements`, 12 numbers per instance in its parent's frame: the rotation row by row, then the translation, mm). A part's
// instances in the view are every combination of its own placements and those of the sub-assemblies it sits in, outermost first.
// An item without placements counts as one instance at its parent's origin: what an upload made before they were kept still shows.

import type { TreeItem, TreeNode } from './assembly-tree';

/** A 4 x 4 matrix, row by row (m11 m12 m13 m14 m21 ... m44). */
export type Matrix16 = readonly number[];

/** Most instances one part is drawn as: a malformed file cannot ask a browser for millions of copies. */
export const MAX_INSTANCES = 2000;

export const IDENTITY: Matrix16 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

export type WithPlacements = TreeItem & { instancePlacements?: readonly (readonly number[])[] | undefined };

/** The 12-number placement (rotation row by row, then translation) as a 4 x 4 matrix; null when it is not 12 finite numbers. */
export function placementMatrix(p: readonly number[]): Matrix16 | null {
  if (p.length !== 12 || !p.every(Number.isFinite)) return null;
  const [r11, r12, r13, r21, r22, r23, r31, r32, r33, tx, ty, tz] = p as [number, number, number, number, number, number, number, number, number, number, number, number];
  return [r11, r12, r13, tx, r21, r22, r23, ty, r31, r32, r33, tz, 0, 0, 0, 1];
}

/** a * b: b is applied first. */
export function multiply(a: Matrix16, b: Matrix16): Matrix16 {
  const out: number[] = [];
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += (a[r * 4 + k] ?? 0) * (b[k * 4 + c] ?? 0);
      out.push(sum);
    }
  }
  return out;
}

/** The nodes from `root`'s child down to `id`, or null when `id` is not below `root`. */
export function pathTo<T extends TreeItem>(root: TreeNode<T>, id: string): TreeNode<T>[] | null {
  for (const child of root.children) {
    if (child.id === id) return [child];
    const below = pathTo(child, id);
    if (below) return [child, ...below];
  }
  return null;
}

const placementsOf = (item: WithPlacements): Matrix16[] => {
  const matrices = (item.instancePlacements ?? []).flatMap((p) => { const m = placementMatrix(p); return m ? [m] : []; });
  return matrices.length > 0 ? matrices : [IDENTITY];
};

/** Every instance of part `id` in the view of `root`: its transform from the part's own frame to the view's. At least one; at most MAX_INSTANCES. */
export function instanceMatrices<T extends WithPlacements>(root: TreeNode<T>, id: string): Matrix16[] {
  const path = pathTo(root, id);
  if (!path) return [IDENTITY];
  let acc: Matrix16[] = [IDENTITY];
  for (const node of path) {
    const own = placementsOf(node);
    const next: Matrix16[] = [];
    for (const outer of acc) {
      for (const inner of own) {
        if (next.length >= MAX_INSTANCES) break;
        next.push(multiply(outer, inner));
      }
    }
    acc = next;
  }
  return acc;
}
