import type { CostSummaryDto } from '../../dto/cost-breakdown.dto';

export { ROUTE_TOOLING_NOTE_PREFIX } from '../../../tooling-costs/route-tooling-note';
export const ROUTE_TOOLING_CURRENCY = 'USD';

export interface RouteToolingItem {
  key: string;
  toolingType: string;
  description: string;
  specifications: string;
  investmentUsd: number;
  amortizationParts: number;
  manufacturingProcess: string | null;
  catalogSource: string | null;
}

interface Belongs {
  process?: string | null;
  source?: string | null;
}

function fromPerPart(
  key: string,
  toolingType: string,
  description: string,
  specifications: string,
  investmentUsd: number | null | undefined,
  perPartUsd: number | null | undefined,
  parts?: number | null,
  belongs: Belongs = {},
): RouteToolingItem[] {
  if (!(investmentUsd != null && investmentUsd > 0)) return [];
  const where = {
    manufacturingProcess: belongs.process ?? null,
    catalogSource: belongs.source ?? null,
  };
  if (parts != null && parts >= 1)
    return [
      {
        key,
        toolingType,
        description,
        specifications,
        investmentUsd,
        amortizationParts: Math.round(parts),
        ...where,
      },
    ];
  if (!(perPartUsd != null && perPartUsd >= 0.05)) return [];
  return [
    {
      key,
      toolingType,
      description,
      specifications,
      investmentUsd,
      amortizationParts: Math.round(investmentUsd / perPartUsd),
      ...where,
    },
  ];
}

export function routeToolingItems(
  summary: Pick<
    CostSummaryDto,
    | 'tooling'
    | 'family'
    | 'dieTooling'
    | 'coreboxTooling'
    | 'patternTooling'
    | 'forgingDies'
    | 'firstArticleInspection'
    | 'barTubeTooling'
    | 'rotoBlowTooling'
    | 'vacuumCastingTooling'
    | 'hydroformingTooling'
    | 'rollFormingTooling'
    | 'pcbTooling'
    | 'machiningTooling'
    | 'compositesTooling'
  >,
): RouteToolingItem[] {
  const items: RouteToolingItem[] = [];
  const die = summary.dieTooling;
  if (die?.ok) {
    items.push(
      ...fromPerPart(
        'die',
        'die',
        `Die casting die (${die.complexity})`,
        `${die.diesRequired ?? 1} die(s)${die.dieSizeMm ? `, ${die.dieSizeMm.map((v) => Math.round(v)).join(' x ')} mm` : ''}${die.shotsPerDie != null ? `; one lasts ${die.shotsPerDie.toLocaleString('en-US')} shots` : ''}.`,
        die.totalToolingUsd ?? die.dieCostUsd,
        die.perPartUsd,
        null,
        { process: 'die_casting' },
      ),
    );
  }
  const box = summary.coreboxTooling;
  if (box)
    items.push(
      ...fromPerPart(
        'corebox',
        'die',
        `Corebox (${box.boxes})`,
        box.detail,
        box.costUsd,
        box.perPartUsd,
        null,
        { process: summary.family === 'sand_cast' ? 'sand_casting' : 'die_casting' },
      ),
    );
  const pattern = summary.patternTooling;
  if (pattern)
    items.push(
      ...fromPerPart(
        'wax-pattern-die',
        'die',
        `Wax pattern die (${pattern.tools})`,
        pattern.detail,
        pattern.costUsd,
        pattern.perPartUsd,
      ),
    );
  const dies = summary.forgingDies;
  if (dies)
    items.push(
      ...fromPerPart(
        'forging-dies',
        'die',
        `Forging dies (${dies.sets} set${dies.sets === 1 ? '' : 's'})`,
        dies.detail,
        dies.costUsd,
        dies.perPartUsd,
      ),
    );
  for (const t of summary.barTubeTooling ?? [])
    items.push(
      ...fromPerPart(
        `bar-tube-${t.key}`,
        'die',
        t.description,
        t.detail,
        t.costUsd,
        t.perPartUsd,
      ),
    );
  for (const t of summary.rotoBlowTooling ?? [])
    items.push(
      ...fromPerPart(
        `roto-blow-${t.key}`,
        'mold',
        t.description,
        t.detail,
        t.costUsd,
        t.perPartUsd,
      ),
    );
  for (const t of summary.vacuumCastingTooling ?? []) {
    items.push(
      ...fromPerPart(
        `vacuum-casting-${t.key}`,
        t.key === 'master-pattern' ? 'pattern' : 'mold',
        t.description,
        t.detail,
        t.costUsd,
        t.perPartUsd,
        t.amortizationParts,
      ),
    );
  }
  const PCB_TOOL_TYPE: Readonly<Record<string, string>> = {
    'stamp-die': 'die',
    'bed-of-nails-fixture': 'fixture',
    'flying-probe-program': 'test_program',
    'smt-stencils': 'stencil',
    'ict-fixture': 'fixture',
    'pcba-test-program': 'test_program',
  };
  for (const t of summary.pcbTooling ?? [])
    items.push(
      ...fromPerPart(
        `pcb-${t.key}`,
        PCB_TOOL_TYPE[t.key] ?? 'fixture',
        t.description,
        t.detail,
        t.costUsd,
        t.perPartUsd,
        t.amortizationParts,
      ),
    );
  for (const t of summary.hydroformingTooling ?? []) {
    items.push(
      ...fromPerPart(
        `hydroforming-${t.key}`,
        'die',
        t.description,
        t.detail,
        t.costUsd,
        t.perPartUsd,
        t.amortizationParts,
        { process: 'hydroforming' },
      ),
    );
  }
  for (const t of summary.rollFormingTooling ?? []) {
    items.push(
      ...fromPerPart(
        `roll-forming-${t.key}`,
        'die',
        t.description,
        t.detail,
        t.costUsd,
        t.perPartUsd,
        t.amortizationParts,
        { process: 'sheet_roll_forming' },
      ),
    );
  }
  for (const t of summary.machiningTooling ?? []) {
    items.push(
      ...fromPerPart(
        `machining-${t.key}`,
        'fixture',
        t.description,
        t.detail,
        t.costUsd,
        t.perPartUsd,
        t.amortizationParts,
        { process: 'machining', source: t.catalogSource ?? null },
      ),
    );
  }
  for (const t of summary.compositesTooling ?? []) {
    items.push(
      ...fromPerPart(
        `composites-${t.key}`,
        'mold',
        t.description,
        t.detail,
        t.costUsd,
        t.perPartUsd,
        t.amortizationParts,
      ),
    );
  }
  const fai = summary.firstArticleInspection;
  if (fai)
    items.push(
      ...fromPerPart(
        'first-article-inspection',
        'inspection',
        'First article inspection (CMM)',
        fai.detail,
        fai.costUsd,
        fai.perPartUsd,
      ),
    );
  const t = summary.tooling;
  if (t && t.moldCostUsd > 0) {
    const parts = Math.round(t.annualVolume * t.productionLifeYears);
    if (parts >= 1) {
      items.push({
        key: 'mold',
        toolingType: 'die',
        description: `Injection mold (SPI ${t.moldClass})`,
        specifications: `${t.moldsRequired ?? 1} mold(s); one lasts ${(t.moldToolLifeShots ?? 0).toLocaleString('en-US')} shots. Components ${(t.moldBomSubtotalUsd ?? 0).toFixed(2)} USD plus toolroom labour; excludes mold-base steel (no price table on file).`,
        investmentUsd: t.moldCostUsd,
        amortizationParts: parts,
        manufacturingProcess: 'injection_molding',
        catalogSource: null,
      });
    }
  }
  return items;
}
