import { describe, expect, it } from 'vitest';

import { fmtSetups, routeMachinesLabel } from '@/lib/routing/route-format';

describe("a route's setups in words", () => {
  it('one machine: the count alone', () => {
    expect(fmtSetups(1)).toBe('1 setup');
    expect(fmtSetups(3, [{ label: '4 Axis Mill', setups: 3 }])).toBe('3 setups');
  });

  it('two machines: which machine takes how many, in the order they work', () => {
    expect(
      fmtSetups(5, [
        { label: '3 Axis Mill', setups: 4 },
        { label: '5 Axis Mill', setups: 1 },
      ]),
    ).toBe('5 setups: 3 Axis Mill 4 + 5 Axis Mill 1');
  });

  it('a route that counts none shows nothing, never a made-up figure', () => {
    expect([
      fmtSetups(null),
      fmtSetups(undefined),
      fmtSetups(0),
      fmtSetups(Number.NaN),
    ]).toEqual([null, null, null, null]);
  });
});

describe("a route's name with its machines", () => {
  it("is the route's own label on one machine, and names both for a route made on two", () => {
    expect(routeMachinesLabel('5 Axis Mill', [{ label: '5 Axis Mill', setups: 2 }])).toBe(
      '5 Axis Mill',
    );
    expect(
      routeMachinesLabel('3 Axis Mill', [
        { label: '3 Axis Mill', setups: 4 },
        { label: '5 Axis Mill', setups: 1 },
      ]),
    ).toBe('3 Axis Mill + 5 Axis Mill');
    expect(routeMachinesLabel('Fiber Laser + Press Brake')).toBe(
      'Fiber Laser + Press Brake',
    );
  });
});
