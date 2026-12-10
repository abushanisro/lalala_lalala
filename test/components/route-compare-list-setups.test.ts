import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { RouteCompareList } from '@/components/features/workflow/RouteCompareList';
import type { RouteNode } from '@/lib/routing/route-tree';

// The route list says how many times the part is clamped on each route, and names both machines of a route made on two mills.
function node(over: Partial<RouteNode> & Pick<RouteNode, 'id' | 'label'>): RouteNode {
  return {
    kind: 'required', processFamily: 'cutting', selectable: true, selectionNote: null, toolingVolumeNote: null, feasible: true, infeasibleReason: null,
    processIncompatibilities: [], incompatible: false, compatibilityWarnings: [],
    cost: 1, cycleTimeMin: 1, machineName: null, hourlyRate: null, machineClass: null,
    badges: { lowestCost: false, fastest: false, bestQuality: false }, children: [],
    ...over,
  };
}
const html = (nodes: RouteNode[]) => renderToStaticMarkup(createElement(RouteCompareList, {
  nodes, selectedId: null, onSelect: () => undefined, recommendedIds: [], sortMode: 'cost', onSortModeChange: () => undefined, currencySymbol: '$',
}));
/** The markup of one route's row. */
const row = (markup: string, id: string) => markup.slice(markup.indexOf(`data-route-id="${id}"`)).split('data-route-id=')[1] ?? '';

const pair = node({ id: '3_axis_mill', label: '3 Axis Mill', cost: 3.47, setupCount: 5, machines: [{ label: '3 Axis Mill', setups: 4 }, { label: '5 Axis Mill', setups: 1 }] });
const single = node({ id: '5_axis_mill', label: '5 Axis Mill', cost: 3.88, setupCount: 2, machines: [{ label: '5 Axis Mill', setups: 2 }] });
const laser = node({ id: 'sm-laser', label: 'Fiber Laser + Press Brake', cost: 9 });

describe('the route list shows each route\'s setups', () => {
  const markup = html([pair, single, laser]);

  it('a route made on two mills names both, with the setups each takes', () => {
    expect(row(markup, '3_axis_mill')).toContain('3 Axis Mill + 5 Axis Mill');
    expect(row(markup, '3_axis_mill')).toContain('5 setups: 3 Axis Mill 4 + 5 Axis Mill 1');
  });

  it('a route on one machine keeps its name and says its setups', () => {
    expect(row(markup, '5_axis_mill')).toContain('>5 Axis Mill<');
    expect(row(markup, '5_axis_mill')).toContain('2 setups');
    expect(row(markup, '5_axis_mill')).not.toContain('2 setups:');
  });

  it('a route that counts no setups shows none', () => {
    expect(row(markup, 'sm-laser')).toContain('Fiber Laser + Press Brake');
    expect(row(markup, 'sm-laser')).not.toMatch(/\d+ setups?/);
  });
});
