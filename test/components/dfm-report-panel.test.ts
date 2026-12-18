import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { DfmReportView } from '@/components/features/manufacturing-intelligence/DfmReportPanel';
import type { DfmReport } from '@/lib/api/dfm-reports';

const FINDING: DfmReport['findings'][number] = {
  id: 'f1',
  check: 'ToleranceCapability',
  path: '2d',
  severity: 'critical',
  title: 'Ø12 ±0.001: finer than Stock Machining holds',
  limit: 'IT2; Stock Machining best is IT11',
  reference: 'tblGtolProcessCapabilities',
  recommendation: 'No process in the capability table holds it.',
  confidence: 'inferred',
  evidence: [
    {
      source: 'drawing_reading',
      ref: 'tolerance 1',
      says: 'Ø12 ±0.001',
      knowledge: 'inferred',
    },
  ],
  faces: [],
};
const REPORT: DfmReport = {
  version: 'dfm_1',
  process: 'Stock Machining',
  inputs: { drawing: true, model: false },
  findings: [FINDING],
  checks: [
    {
      check: 'ToleranceCapability',
      name: 'Tolerances the process holds',
      path: '2d',
      status: 'failed',
      detail: '1 of 1',
    },
    {
      check: 'ThinWall',
      name: 'Actual wall thickness',
      path: '2d',
      status: 'unavailable',
      needs: 'model',
      detail: 'Needs the 3D model: a drawing does not show it, and it is not assumed.',
    },
  ],
  missing: [
    {
      what: 'Ø6 × 30 deep: deeper than the part',
      why: 'The block is 20 mm high.',
      path: '2d',
      kind: 'conflict',
      holds: [],
    },
  ],
  summary: {
    critical: 1,
    major: 0,
    minor: 0,
    passed: 0,
    notEvaluated: 0,
    unavailable: 1,
  },
};
const html = (report: DfmReport) =>
  renderToStaticMarkup(createElement(DfmReportView, { report }));

describe("the part's DFM report panel", () => {
  it("says what it was judged as and from what, with each finding's path, confidence and evidence", () => {
    const out = html(REPORT);
    expect(out).toContain('as Stock Machining · from the drawing');
    expect(out).toContain('Ø12 ±0.001: finer than Stock Machining holds');
    expect(out).toContain(
      'Drawing · read from the drawing · limit: IT2; Stock Machining best is IT11',
    );
    expect(out).toContain('Evidence: Ø12 ±0.001');
  });

  it('never shows a check that needs the 3D model as met: it is listed under not judged, and a conflict of the drawing is said', () => {
    const out = html(REPORT);
    expect(out).toContain('0 checks met · 1 not judged');
    expect(out).toContain('Not judged (1)');
    expect(out).toContain('What the drawing leaves open (1)');
  });

  it('a 3D finding reads as measured on the solid', () => {
    const out = html({
      ...REPORT,
      inputs: { drawing: false, model: true },
      findings: [{ ...FINDING, path: '3d', confidence: 'verified' }],
    });
    expect(out).toContain('from the 3D model');
    expect(out).toContain('3D model · measured on the solid');
  });
});
