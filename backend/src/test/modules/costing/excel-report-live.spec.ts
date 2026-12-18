import { reportCostFromLive } from '../../../modules/costing/excel-report.service';
import type {
  BomItemCostDto,
  ProcessLine,
} from '../../../modules/costing/cost-aggregation.service';
import type {
  CostSummaryDto,
  ProcessLineCost,
} from '../../../modules/bom-items/dto/cost-breakdown.dto';

const savedLine = { opNbr: 10, location: 'India', batchSize: 25 } as ProcessLine;
const saved = {
  processLines: [savedLine],
  materialLines: [],
  toolingCost: 10,
  packagingCost: 0,
  procuredPartCost: 0,
  rawMaterialCost: 1,
  processCost: 1,
  manufacturingCost: 100,
  sgaCost: 10,
  profitCost: 5,
} as unknown as BomItemCostDto;

const line = (over: Partial<ProcessLineCost> = {}) =>
  ({
    process: 'Hammer',
    operation: 'Hammer',
    hourlyRate: 100,
    labourRate: 50,
    operators: 2,
    cycleTimeMin: 0.6,
    setupTimeMin: 30,
    totalCost: (0.6 / 60) * 100 + (0.6 / 60) * 50 * 2 + (0.5 * (100 + 50 * 2)) / 25 + 0.5,
    ...over,
  }) as ProcessLineCost;

const live = (lines: ProcessLineCost[], over: Partial<CostSummaryDto> = {}) =>
  ({
    processLines: lines,
    materialCost: 20,
    materialCostPerKg: 4,
    materialGrade: '6061',
    grossWeightKg: 5,
    batchSize: 25,
    currency: 'INR',
    currencySymbol: '₹',
    usdToDisplayRate: 80,
    ...over,
  }) as unknown as CostSummaryDto;

describe('reportCostFromLive', () => {
  it('writes the workbook in the scenario currency and converts the USD-stored tooling at its rate', () => {
    const r = reportCostFromLive(saved, live([line()]));
    expect(r.money.code).toBe('INR');
    expect(r.cost.toolingCost).toBe(800);
  });

  it('ties each line to the screen: the rows the sheet adds up equal the line total, the rest is its other cost', () => {
    const l = line();
    const { cost } = reportCostFromLive(saved, live([l]));
    const p = cost.processLines[0];
    const hr = p.cycleTimeSec / 3600;
    const sheet =
      (hr * p.machineRate) / p.partsPerCycle +
      (hr * p.laborRate * p.heads) / p.partsPerCycle +
      ((p.setupTimeMin / 60) * (p.machineRate + p.laborRate * p.setupManning)) /
        p.batchSize +
      (p.otherCostPerPart ?? 0);
    expect(sheet).toBeCloseTo(l.totalCost, 9);
    expect(p.otherCostPerPart).toBeCloseTo(0.5, 9);
    expect(cost.processCost).toBeCloseTo(l.totalCost, 9);
  });

  it('keeps a line with no operator at no labour', () => {
    const { cost } = reportCostFromLive(
      saved,
      live([line({ operators: 0, totalCost: (0.6 / 60) * 100 + (0.5 * 100) / 25 })]),
    );
    expect(cost.processLines[0].heads).toBe(0);
    expect(cost.processLines[0].otherCostPerPart).toBeCloseTo(0, 9);
  });

  it('prices the material as the screen does and totals what the screen totals', () => {
    const l = line();
    const { cost } = reportCostFromLive(saved, live([l]));
    expect(cost.materialLines[0].grossUsage * cost.materialLines[0].unitCost).toBeCloseTo(
      20,
      9,
    );
    expect(cost.manufacturingCost).toBeCloseTo(20 + l.totalCost + 800, 9);
    expect(cost.sgaCost).toBeCloseTo(cost.manufacturingCost * 0.1, 9);
  });
});
