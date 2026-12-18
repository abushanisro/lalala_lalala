import { describe, expect, it } from 'vitest';

import {
  IDENTITY,
  instanceMatrices,
  multiply,
  placementMatrix,
  type WithPlacements,
} from '@/lib/bom/assembly-placements';
import { buildTree } from '@/lib/bom/assembly-tree';

const at = (x: number, y = 0, z = 0) => [1, 0, 0, 0, 1, 0, 0, 0, 1, x, y, z];
const item = (
  id: string,
  parentItemId: string | undefined,
  instancePlacements?: number[][],
): WithPlacements => ({ id, parentItemId, file3dPath: 'a.stl', instancePlacements });

const treeOf = (items: WithPlacements[]) => {
  const tree = buildTree(items, 'top');
  if (!tree) throw new Error('no root');
  return tree;
};

describe('where the instances of a part sit', () => {
  it('reads 12 numbers as a matrix and refuses anything else', () => {
    expect(placementMatrix(at(5, 6, 7))).toEqual([
      1, 0, 0, 5, 0, 1, 0, 6, 0, 0, 1, 7, 0, 0, 0, 1,
    ]);
    expect(placementMatrix([1, 2, 3])).toBeNull();
    expect(
      placementMatrix(
        [...at(1), Number.NaN].slice(0, 12).map((v, i) => (i === 3 ? Number.NaN : v)),
      ),
    ).toBeNull();
  });

  it('draws a part once at the origin when no placement was kept', () => {
    const tree = treeOf([item('top', undefined), item('p', 'top')]);
    expect(instanceMatrices(tree, 'p')).toEqual([IDENTITY]);
  });

  it('draws one copy per placement', () => {
    const tree = treeOf([item('top', undefined), item('p', 'top', [at(10), at(-10)])]);
    const m = instanceMatrices(tree, 'p');
    expect(m.map((x) => x[3])).toEqual([10, -10]);
  });

  it('composes the sub-assemblies a part sits in, outermost first', () => {
    const tree = treeOf([
      item('top', undefined),
      item('sub', 'top', [at(100), at(200)]),
      item('p', 'sub', [at(1), at(2)]),
    ]);
    expect(
      instanceMatrices(tree, 'p')
        .map((x) => x[3])
        .sort((a, b) => a - b),
    ).toEqual([101, 102, 201, 202]);
  });

  it('applies the inner placement first when the outer one turns', () => {
    const turn90 = [0, -1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0];
    const tree = treeOf([
      item('top', undefined),
      item('sub', 'top', [turn90]),
      item('p', 'sub', [at(10)]),
    ]);
    const [m] = instanceMatrices(tree, 'p');
    expect([m?.[3], m?.[7]]).toEqual([0, 10]);
    expect(multiply(IDENTITY, IDENTITY)).toEqual(IDENTITY);
  });
});
