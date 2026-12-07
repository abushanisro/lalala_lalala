import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

// The part's analysis starts by itself: useAutoAnalysis asks the backend to make it current (POST /bom-items/:id/analysis-runs?wait=false through
// useAnalysisRun) whenever the status says it is missing or out of date, and the status chip in the top bar is where that hook is mounted. Apply
// Scenario and Apply Route never start one: they wait, or point at the chip after a failure (the backend refuses them too, 409
// analysis_not_ready). This keeps a second way of starting an analysis, and the button people had to press, from coming back.
const ROOT = join(__dirname, "..", "..");
const PAGE = "app/(dashboard)/projects/[id]/bom/[bomId]/items/[itemId]/manufacturing-intelligence/page.tsx";

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "node_modules" || name === ".next" ? [] : sources(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

const files = ["app", "lib", "components"].flatMap((d) => sources(join(ROOT, d)));
const callers = (hook: string, own: string) => files
  .filter((file) => !file.endsWith(own) && new RegExp(`\\b${hook}\\(`).test(readFileSync(file, "utf8")))
  .map((file) => file.replace(ROOT, ""));

describe("the analysis has one entry point, and nobody presses it", () => {
  it("only useAutoAnalysis starts a run, and only the status chip mounts it", () => {
    expect(callers("useAnalysisRun", "useAnalysisRun.ts")).toEqual(["/lib/api/hooks/useAutoAnalysis.ts"]);
    expect(callers("useAutoAnalysis", "useAutoAnalysis.ts")).toEqual(["/components/features/analysis/AnalysisStatusChip.tsx"]);
  });

  it("the manufacturing-intelligence page shows the chip once, gates both Apply buttons, and applies a scenario as one backend request", () => {
    const page = readFileSync(join(ROOT, PAGE), "utf8");
    expect(page.match(/<AnalysisStatusChip /g)?.length).toBe(1);
    expect(page.match(/cueAnalysisStatus\(\)/g)?.length).toBe(2);
    expect(page).toContain("useApplyScenario(item?.id)");
    const removed = ["autoAddMaterialCost", "reapplyExistingOrDefaultRoute", "autoAddProcessCosts", "useCreateRawMaterialCost"];
    expect(removed.filter((text) => page.includes(text))).toEqual([]);
  });

  it("the top bar's buttons are gone: nothing asks to refresh the analysis, recalculate the cost, re-run DFM or show a heatmap", () => {
    expect(existsSync(join(ROOT, "components/features/analysis/RefreshAnalysisButton.tsx"))).toBe(false);
    expect(existsSync(join(ROOT, "lib/heatmap"))).toBe(false);
    const page = readFileSync(join(ROOT, PAGE), "utf8");
    const removed = ["RefreshAnalysisButton", "Recalculate Cost", "Re-run DFM", "Download Cost Report", "heatmap", "Heatmap"];
    expect(removed.filter((text) => page.includes(text))).toEqual([]);
    const naming = files.filter((file) => /Refresh analysis/i.test(readFileSync(file, "utf8"))).map((file) => file.replace(ROOT, ""));
    expect(naming).toEqual([]);
  });
});
