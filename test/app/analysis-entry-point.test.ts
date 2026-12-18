import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..', '..');
const PAGE =
  'app/(dashboard)/projects/[id]/bom/[bomId]/items/[itemId]/manufacturing-intelligence/page.tsx';

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory())
      return name === 'node_modules' || name === '.next' ? [] : sources(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

const files = ['app', 'lib', 'components'].flatMap((d) => sources(join(ROOT, d)));
const callers = (hook: string, own: string) =>
  files
    .filter(
      (file) =>
        !file.endsWith(own) &&
        new RegExp(`\\b${hook}\\(`).test(readFileSync(file, 'utf8')),
    )
    .map((file) => file.replace(ROOT, ''));

describe('the analysis has one entry point, and nobody presses it', () => {
  it('only useAutoAnalysis starts a run, and only the status chip mounts it', () => {
    expect(callers('useAnalysisRun', 'useAnalysisRun.ts')).toEqual([
      '/lib/api/hooks/useAutoAnalysis.ts',
    ]);
    expect(callers('useAutoAnalysis', 'useAutoAnalysis.ts')).toEqual([
      '/components/features/analysis/AnalysisStatusChip.tsx',
    ]);
  });

  it('the manufacturing-intelligence page shows the chip once, gates its Apply button, and applies a scenario as one backend request', () => {
    const page = readFileSync(join(ROOT, PAGE), 'utf8');
    expect(page.match(/<AnalysisStatusChip /g)?.length).toBe(1);
    expect(page.match(/cueAnalysisStatus\(\)/g)?.length).toBe(1);
    expect(page).not.toContain('RouteComparisonCard');
    expect(page).toContain('useApplyScenario(item?.id)');
    const removed = [
      'autoAddMaterialCost',
      'reapplyExistingOrDefaultRoute',
      'autoAddProcessCosts',
      'useCreateRawMaterialCost',
    ];
    expect(removed.filter((text) => page.includes(text))).toEqual([]);
  });

  it('a material chosen in the Material Database asks to apply the way the Apply button does', () => {
    const page = readFileSync(join(ROOT, PAGE), 'utf8');
    expect(page.match(/setConfirmApplyOpen\(true\)/g)?.length).toBe(1);
    expect(page).toContain('onClick={askToApply}');
    expect(page).toMatch(
      /onSelect=\{\(grade\) => \{[\s\S]{0,800}?setMatInputValue\(grade\);[\s\S]{0,200}?if \(grade !== costedGrade\(item\)\) askToApply\(\);/,
    );
  });

  it("the top bar's buttons are gone: nothing asks to refresh the analysis, recalculate the cost, re-run DFM or show a heatmap", () => {
    expect(
      existsSync(join(ROOT, 'components/features/analysis/RefreshAnalysisButton.tsx')),
    ).toBe(false);
    expect(existsSync(join(ROOT, 'lib/heatmap'))).toBe(false);
    const page = readFileSync(join(ROOT, PAGE), 'utf8');
    const removed = [
      'RefreshAnalysisButton',
      'Recalculate Cost',
      'Re-run DFM',
      'Download Cost Report',
      'heatmap',
      'Heatmap',
    ];
    expect(removed.filter((text) => page.includes(text))).toEqual([]);
    const naming = files
      .filter((file) => /Refresh analysis/i.test(readFileSync(file, 'utf8')))
      .map((file) => file.replace(ROOT, ''));
    expect(naming).toEqual([]);
  });
});
