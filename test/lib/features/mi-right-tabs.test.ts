import { describe, expect, it } from 'vitest';

import {
  RIGHT_TABS,
  isRightTabShown,
  rightTabLabel,
  rightTabOfPart,
  rightTabsFor,
  rightTabsOfPart,
} from '@/lib/features/mi-right-tabs';
import { parseDisabledModules } from '@/lib/features/modules';

describe('the right-hand tabs of the Manufacturing Intelligence page', () => {
  it('are all shown when no module is switched off: the list is what it always was', () => {
    expect(rightTabsFor(new Set()).map((t) => t.label)).toEqual([
      'Cost',
      'CAM',
      'Summary',
      'Validation',
      'Sustain',
      'Detail',
      'Invest',
      'Vendors',
    ]);
    expect(rightTabsFor(new Set())).toEqual([...RIGHT_TABS]);
    expect(isRightTabShown('vendor_network', new Set())).toBe(true);
  });

  it('have no Vendors tab where the vendors module is switched off; every other tab stays, in order', () => {
    const off = parseDisabledModules('vendors');
    expect(rightTabsFor(off).map((t) => t.key)).toEqual([
      'cost',
      'cam',
      'part_summary',
      'design_guidance',
      'sustainability',
      'detail',
      'investment',
    ]);
    expect(isRightTabShown('vendor_network', off)).toBe(false);
    expect(isRightTabShown('cost', off)).toBe(true);
  });

  it('keep the Vendors tab when another module is switched off', () => {
    const off = parseDisabledModules('vave, quality-control, supplier-evaluation');
    expect(isRightTabShown('vendor_network', off)).toBe(true);
    expect(rightTabsFor(off)).toHaveLength(RIGHT_TABS.length);
  });

  it('name the CAM tab "Drawing" for a part with only a drawing; every other tab keeps its name', () => {
    expect(RIGHT_TABS.map((t) => rightTabLabel(t, true))).toEqual([
      'Cost',
      'Drawing',
      'Summary',
      'Validation',
      'Sustain',
      'Detail',
      'Invest',
      'Vendors',
    ]);
    expect(RIGHT_TABS.map((t) => rightTabLabel(t, false))).toEqual(
      RIGHT_TABS.map((t) => t.label),
    );
  });

  it('give a drawing-only part no Validation tab: its guidance and validation are on the Drawing tab, where a request for Validation lands', () => {
    expect(rightTabsOfPart(RIGHT_TABS, true).map((t) => t.key)).toEqual([
      'cost',
      'cam',
      'part_summary',
      'sustainability',
      'detail',
      'investment',
      'vendor_network',
    ]);
    expect(rightTabOfPart('design_guidance', true)).toBe('cam');
    expect(rightTabOfPart('cost', true)).toBe('cost');
  });

  it('leave a part with a 3D model its tabs as they were', () => {
    expect(rightTabsOfPart(RIGHT_TABS, false)).toEqual([...RIGHT_TABS]);
    expect(rightTabOfPart('design_guidance', false)).toBe('design_guidance');
  });
});
