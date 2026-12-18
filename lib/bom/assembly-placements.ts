import type { TreeItem, TreeNode } from './assembly-tree';

export type Matrix16 = readonly number[];

export const MAX_INSTANCES = 2000;

export const IDENTITY: Matrix16 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

export type WithPlacements = TreeItem & {
  instancePlacements?: readonly (readonly number[])[] | undefined;
};

export function placementMatrix(p: readonly number[]): Matrix16 | null {
  if (p.length !== 12 || !p.every(Number.isFinite)) return null;
  const [r11, r12, r13, r21, r22, r23, r31, r32, r33, tx, ty, tz] = p as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  return [r11, r12, r13, tx, r21, r22, r23, ty, r31, r32, r33, tz, 0, 0, 0, 1];
}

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

export function pathTo<T extends TreeItem>(
  root: TreeNode<T>,
  id: string,
): TreeNode<T>[] | null {
  for (const child of root.children) {
    if (child.id === id) return [child];
    const below = pathTo(child, id);
    if (below) return [child, ...below];
  }
  return null;
}

const placementsOf = (item: WithPlacements): Matrix16[] => {
  const matrices = (item.instancePlacements ?? []).flatMap((p) => {
    const m = placementMatrix(p);
    return m ? [m] : [];
  });
  return matrices.length > 0 ? matrices : [IDENTITY];
};

export function instanceMatrices<T extends WithPlacements>(
  root: TreeNode<T>,
  id: string,
): Matrix16[] {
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
