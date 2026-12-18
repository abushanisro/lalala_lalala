import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { RouteCompareList } from '@/components/features/workflow/RouteCompareList';
import type { RouteNode } from '@/lib/routing/route-tree';

const REASON =
  'The reference lists no SlideBundle for Compression Molding: this process has no tooling for it.';
const WARNING =
  'SharpEdge is not assessed from the CAD yet, so Injection Molding is not excluded or confirmed for it.';

function node(over: Partial<RouteNode> & Pick<RouteNode, 'id' | 'label'>): RouteNode {
  return {
    kind: 'required',
    processFamily: 'cutting',
    selectable: true,
    selectionNote: null,
    toolingVolumeNote: null,
    feasible: true,
    infeasibleReason: null,
    processIncompatibilities: [],
    incompatible: false,
    compatibilityWarnings: [],
    cost: 1,
    cycleTimeMin: 1,
    machineName: null,
    hourlyRate: null,
    machineClass: null,
    badges: { lowestCost: false, fastest: false, bestQuality: false },
    children: [],
    ...over,
  };
}

const incompatible = node({
  id: 'im-compression-molding',
  label: 'Compression Molding',
  cost: 0.5,
  selectable: false,
  incompatible: true,
  processIncompatibilities: [
    {
      featureType: 'SlideBundle',
      variant: '',
      count: 2,
      featureIds: ['sb'],
      kind: 'not_in_process_vocabulary',
      reason: REASON,
    },
  ],
});
const compatible = node({
  id: 'im-small',
  label: 'Small Press',
  cost: 0.7,
  compatibilityWarnings: [WARNING],
  badges: { lowestCost: true, fastest: true, bestQuality: false },
});

const html = (
  nodes: RouteNode[],
  props: { noCompatibleMessage?: string | null; recommendedIds?: string[] } = {},
) =>
  renderToStaticMarkup(
    createElement(RouteCompareList, {
      nodes,
      selectedId: null,
      onSelect: () => undefined,
      recommendedIds: props.recommendedIds ?? [],
      sortMode: 'cost',
      onSortModeChange: () => undefined,
      currencySymbol: '$',
      noCompatibleMessage: props.noCompatibleMessage ?? null,
    }),
  );

describe('route list: a route the engine does not recommend', () => {
  const NEEDS_5_AXIS =
    'Features need a 5 axis mill or higher: 1 oblique setup (a 3 or 4 axis mill takes none).';
  const OVERRIDE =
    'Not recommended, but you can set it: what it cannot make is applied as not costed.';
  const threeAxis = node({
    id: '3_axis_mill',
    label: '3 Axis Mill',
    cost: 384.12,
    feasible: false,
    infeasibleReason: NEEDS_5_AXIS,
    selectable: true,
    selectionNote: OVERRIDE,
  });
  const lathe = node({
    id: '2_axis_lathe',
    label: '2 Axis Lathe',
    cost: null,
    cycleTimeMin: null,
    feasible: false,
    infeasibleReason: 'no Rounding',
    selectable: false,
    selectionNote: 'Not priced, so it cannot be set.',
  });

  it('can be picked when it is priced: it reads "Not recommended", with the reason and what setting it means', () => {
    const out = html([threeAxis]);
    expect(out).toContain('Not recommended');
    expect(out).not.toContain('Not usable');
    expect(out).toContain('aria-disabled="false"');
    expect(out).toContain(NEEDS_5_AXIS);
    expect(out).toContain(OVERRIDE);
  });

  it('cannot be picked when nothing of it is priced: it reads "Not usable" and says why', () => {
    const out = html([lathe]);
    expect(out).toContain('Not usable');
    expect(out).toContain('aria-disabled="true"');
    expect(out).toContain('Not priced, so it cannot be set.');
  });

  it('keeps a recommended route free of both labels and of any note', () => {
    const out = html([
      node({
        id: '5_axis_mill',
        label: '5 Axis Mill',
        selectionNote: 'kept for the step editor',
      }),
    ]);
    expect(out).not.toContain('Not recommended');
    expect(out).not.toContain('Not usable');
    expect(out).not.toContain('kept for the step editor');
  });
});

describe('route list: compatibility', () => {
  it('marks an incompatible route and shows the exact feature, how many, and why', () => {
    const out = html([incompatible, compatible]);
    expect(out).toContain('Incompatible');
    expect(out).toContain('2 × SlideBundle');
    expect(out).toContain(REASON);
  });

  it('lists the incompatible route after the compatible one, although it is cheaper', () => {
    const out = html([incompatible, compatible]);
    expect(out.indexOf('Small Press')).toBeLessThan(out.indexOf('Compression Molding'));
  });

  it('shows an unassessed feature as a warning on a route that is still offered', () => {
    const out = html([compatible]);
    expect(out).toContain(WARNING);
    expect(out).not.toContain('Incompatible');
  });

  it('says "No compatible manufacturing process found." when every route is incompatible, and recommends nothing', () => {
    const out = html([incompatible], {
      noCompatibleMessage: 'No compatible manufacturing process found.',
    });
    expect(out).toContain('No compatible manufacturing process found.');
    expect(out).toContain('role="alert"');
    expect(out).not.toContain('Recommended</span>');
  });

  it('shows no such message when there is a compatible route', () => {
    expect(html([incompatible, compatible])).not.toContain(
      'No compatible manufacturing process',
    );
  });
});
