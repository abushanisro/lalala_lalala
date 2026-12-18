import { isStockOption, stockOption, type StockPart } from '../../stock/stock-selection';
import {
  MACHINING_REFERENCE_DOMAIN,
  inputStep,
  resultStep,
} from '../calculators/machining-source-refs';
import { MACHINING_REFERENCE_SOURCE_VERSION } from '../lookup/machining-lookup-tables';
import { priceRegion } from './price-region';

import type {
  ChargedWorkholdingItem,
  WorkholdingSelection,
} from './workholding-selection';
import type { CalculationTraceStep, SourceRef } from '../../../dto/cost-breakdown.dto';
import type { StockReference } from '../../stock/stock-reference';
import type { UnitSystem } from '../../stock/stock-sizing';
import type { CalcSeed } from '../calculators/machining-calculator';

export const WORKHOLDING_ITEM_PRICE_TABLE = 'tblWorkholdingItemPrices';

export interface WorkholdingItemPrice {
  Item: string;
  Region: string;
  SizeMinMm: number;
  SizeMaxMm: number;
  Price: number;
  Currency: string;
  PackQty: number;
  Brand: string | null;
  PartNumber: string | null;
  Seller: string | null;
  Source: string;
  RetrievedOn: string | null;
  Basis: string | null;
}

export interface WorkholdingShop {
  buildRate: { usdPerHr: number; source: string; ref?: SourceRef } | null;
  mandrelBar: {
    material: string;
    densityKgM3: number;
    pricePerKgUsd: number;
    source: string;
  } | null;
  stock: { reference: StockReference; unitSystem: UnitSystem; remnantMm: number } | null;
}

export type WorkholdingCutTimer = (
  operation: string,
  material: string,
  seeds: Record<string, CalcSeed>,
) => { sec: number | null; missing: string[] };

export interface WorkholdingToolingInput {
  selection: WorkholdingSelection;
  location: string;
  prices: readonly WorkholdingItemPrice[];
  shop: WorkholdingShop;
  inrToUsd: number | null;
  amortizationParts: number | null;
  piece: {
    largestMm: number | null;
    barDiameterMm: number | null;
    tubeIdMm: number | null;
  };
  turned: { diameterMm: number; lengthMm: number; throughBoreMm?: number | null } | null;
  machineSetup: { minutes: number; source: string; ref?: SourceRef } | null;
  time: WorkholdingCutTimer;
}

export interface MachiningWorkholdingItem {
  key: string;
  item: ChargedWorkholdingItem;
  setup: number;
  description: string;
  detail: string;
  costUsd: number | null;
  perPartUsd: number | null;
  amortizationParts: number | null;
  notCosted: string | null;
  priceBasis: 'regional' | 'reference_converted' | null;
  sourceUrl: string | null;
  catalogSource: string | null;
  steps: CalculationTraceStep[];
}

const round4 = (v: number): number => Math.round(v * 10000) / 10000;
const mm = (v: number): string => `${Math.round(v * 100) / 100} mm`;

function spread(
  costUsd: number | null,
  parts: number | null,
): Pick<MachiningWorkholdingItem, 'costUsd' | 'perPartUsd' | 'amortizationParts'> {
  const over = parts != null && parts >= 1 ? Math.round(parts) : null;
  return {
    costUsd: costUsd != null ? round4(costUsd) : null,
    perPartUsd: costUsd != null && over != null ? costUsd / over : null,
    amortizationParts: over,
  };
}

function notCosted(
  key: string,
  item: ChargedWorkholdingItem,
  setup: number,
  description: string,
  why: string,
  parts: number | null,
  steps: CalculationTraceStep[] = [],
): MachiningWorkholdingItem {
  return {
    key,
    item,
    setup,
    description,
    detail: `Not costed: ${why}`,
    ...spread(null, parts),
    notCosted: why,
    priceBasis: null,
    sourceUrl: null,
    catalogSource: null,
    steps,
  };
}

function priceRow(
  prices: readonly WorkholdingItemPrice[],
  item: string,
  location: string,
  sizeMm: number,
):
  | { row: WorkholdingItemPrice; basis: 'regional' | 'reference_converted' }
  | { largestMm: number | null } {
  const region = priceRegion(location);
  const rows = prices.filter((r) => r.Item === item);
  const holds = (r: WorkholdingItemPrice) =>
    sizeMm >= r.SizeMinMm && sizeMm <= r.SizeMaxMm;
  const own = rows.find((r) => r.Region === region && holds(r));
  if (own) return { row: own, basis: 'regional' };
  const usa = rows.find((r) => r.Region === 'USA' && holds(r));
  if (usa) return { row: usa, basis: 'reference_converted' };
  const sizes = rows.map((r) => r.SizeMaxMm).filter((v) => Number.isFinite(v));
  return { largestMm: sizes.length > 0 ? Math.max(...sizes) : null };
}

const priceRef = (row: WorkholdingItemPrice): SourceRef => ({
  kind: 'lookup',
  domain: MACHINING_REFERENCE_DOMAIN,
  table: WORKHOLDING_ITEM_PRICE_TABLE,
  column: 'Price',
  row: { Item: row.Item, Region: row.Region, SizeMaxMm: row.SizeMaxMm },
});

function softJaws(
  input: WorkholdingToolingInput,
  setup: number,
): MachiningWorkholdingItem {
  const onMill = input.selection.machineKind === 'mill';
  const key = `soft-jaws-setup-${setup}`;
  const what = onMill ? 'Vise soft jaws' : 'Lathe soft jaws';
  const description = `${what} (setup ${setup})`;
  const sizeMm = onMill
    ? input.piece.largestMm
    : (input.piece.barDiameterMm ?? input.turned?.diameterMm ?? null);
  const sized = onMill
    ? "the piece's largest dimension"
    : input.piece.barDiameterMm != null
      ? "the bar's diameter"
      : "the part's largest turned diameter";
  if (sizeMm == null || !(sizeMm > 0)) {
    return notCosted(
      key,
      'soft_jaws',
      setup,
      description,
      `the size of the piece the jaws hold is not on file, so no set could be picked (${WORKHOLDING_ITEM_PRICE_TABLE}).`,
      input.amortizationParts,
    );
  }
  const found = priceRow(
    input.prices,
    onMill ? 'vise_soft_jaws' : 'lathe_soft_jaws',
    input.location,
    sizeMm,
  );
  if (!('row' in found)) {
    const why =
      found.largestMm != null
        ? `no ${what.toLowerCase()} are priced for a piece of ${mm(sizeMm)} (the largest priced: ${mm(found.largestMm)}; ${WORKHOLDING_ITEM_PRICE_TABLE}).`
        : `no ${what.toLowerCase()} price is on file (${WORKHOLDING_ITEM_PRICE_TABLE}).`;
    return notCosted(key, 'soft_jaws', setup, description, why, input.amortizationParts);
  }
  const { row, basis } = found;
  const toUsd =
    row.Currency === 'USD' ? 1 : row.Currency === 'INR' ? input.inrToUsd : null;
  if (toUsd == null) {
    return notCosted(
      key,
      'soft_jaws',
      setup,
      description,
      `the set is priced in ${row.Currency} and its rate to the US dollar is not on file.`,
      input.amortizationParts,
    );
  }
  const costUsd = row.Price * toUsd;
  const seller = [row.Brand, row.PartNumber].filter(Boolean).join(' ');
  const steps: CalculationTraceStep[] = [
    inputStep('Piece held', 'mm', sizeMm, `The size the set is picked by: ${sized}`),
    inputStep(
      'Price of one set',
      row.Currency,
      row.Price,
      `${row.Seller ?? 'The seller'}: ${seller}${row.Basis ? ` (${row.Basis})` : ''}; read ${row.RetrievedOn ?? "on the seller's page"}`,
      priceRef(row),
    ),
    ...(row.Currency === 'USD'
      ? []
      : [
          inputStep(
            `US dollars per ${row.Currency}`,
            null,
            toUsd,
            "Today's exchange rate on file",
          ),
        ]),
    resultStep(
      'Soft jaws',
      'USD',
      costUsd,
      row.Currency === 'USD'
        ? 'Price of one set'
        : `Price of one set x US dollars per ${row.Currency}`,
    ),
  ];
  const converted =
    basis === 'reference_converted'
      ? ` No ${priceRegion(input.location)} price is on file for it: the USA price, converted.`
      : '';
  const boring = onMill
    ? "Milling the part's shape into the jaws is not costed: the reference gives the vise no time for it."
    : "Boring the jaws to the diameter they grip is inside the holder's install time (3 Jaw Chuck with Soft Jaw), not charged here again.";
  return {
    key,
    item: 'soft_jaws',
    setup,
    description,
    detail: `One set of ${row.PackQty} (${seller !== '' ? seller : (row.Seller ?? 'catalogue')}) for a piece up to ${mm(row.SizeMaxMm)}: ${row.Price} ${row.Currency}.${converted} ${boring}`,
    ...spread(costUsd, input.amortizationParts),
    notCosted: null,
    priceBasis: basis,
    sourceUrl: row.Source,
    catalogSource: `${MACHINING_REFERENCE_SOURCE_VERSION}:${WORKHOLDING_ITEM_PRICE_TABLE}:${input.prices.indexOf(row)}`,
    steps,
  };
}

function mandrel(
  input: WorkholdingToolingInput,
  setup: number,
): MachiningWorkholdingItem {
  const key = `mandrel-setup-${setup}`;
  const description = `Mandrel (setup ${setup})`;
  const none = (why: string, steps: CalculationTraceStep[] = []) =>
    notCosted(key, 'mandrel', setup, description, why, input.amortizationParts, steps);
  const tubeMm = input.piece.tubeIdMm;
  const ofTube = tubeMm != null && tubeMm > 0;
  const boreMm = ofTube ? tubeMm : (input.turned?.throughBoreMm ?? null);
  const boreSource = ofTube
    ? 'The bore of the tube the part is cut from'
    : 'CAD: the hole through the whole part on its turning axis (the largest round that passes it)';
  const lengthMm = input.turned?.lengthMm ?? null;
  if (boreMm == null || !(boreMm > 0))
    return none(
      'the part has no bore for a mandrel to hold it by: its stock is not a tube, and no hole goes through it on its turning axis.',
    );
  if (lengthMm == null || !(lengthMm > 0))
    return none("the part's length along its turning axis is not on file.");
  const { stock, mandrelBar: bar, buildRate } = input.shop;
  if (!stock)
    return none(
      "the stock model's reference is not staged, so the mandrel's bar could not be sized.",
    );
  if (!bar)
    return none(
      `no steel round bar is priced for ${input.location}, so the mandrel's bar has no price.`,
    );
  if (!buildRate) return none('no build rate is on file for the hours of turning it.');
  const lathe = input.machineSetup;
  if (!lathe || !(lathe.minutes > 0))
    return none(
      "the lathe's own setup time is not on file, so setting it up for the one mandrel has no time.",
    );
  const cylinder: StockPart = {
    source: 'bounding box',
    family: 'turned',
    lengthMm,
    roundOdMm: boreMm,
    widthMm: boreMm,
    heightMm: boreMm,
    hexAcrossFlatsMm: null,
    boreMm: null,
    volumeMm3: (Math.PI / 4) * boreMm ** 2 * lengthMm,
  };
  const option = stockOption('round_bar', cylinder, stock.reference, {
    unitSystem: stock.unitSystem,
    cutOff: 'saw',
    remnantMm: stock.remnantMm,
    allowanceMm: null,
    snap: null,
  });
  if (!isStockOption(option))
    return none(
      `the stock model has no round bar for a mandrel of ${mm(boreMm)} x ${mm(lengthMm)}: ${option.unavailable}`,
    );
  const barMm = option.circumscribedMm ?? option.aMm;
  const massKg = (option.purchasedVolumeMm3 / 1e9) * bar.densityKgM3;
  const barUsd = massKg * bar.pricePerKgUsd;
  const geometry: Record<string, CalcSeed> = {
    'Turned Diameter': {
      value: boreMm,
      source: `The mandrel's diameter: the bore it holds the part by (${ofTube ? "the tube's" : 'the hole through the part'})`,
    },
    'Turned Length': {
      value: lengthMm,
      source: "The mandrel's length: the part's length along its turning axis",
    },
    'Bar Diameter': {
      value: barMm,
      source: `The bar the stock model cuts the mandrel from (${option.sizeLabel})`,
    },
  };
  const rough = input.time('Rough Turning', bar.material, geometry);
  const finish = input.time('Finish Turning', bar.material, geometry);
  const steps: CalculationTraceStep[] = [
    inputStep('Mandrel diameter', 'mm', boreMm, boreSource),
    inputStep(
      'Mandrel length',
      'mm',
      lengthMm,
      "The part's length along its turning axis",
    ),
    inputStep(
      'Bar stock',
      null,
      option.sizeLabel,
      `The stock model's round bar for that cylinder (${bar.material}), as for any turned part`,
    ),
    inputStep(
      'Bar bought',
      'kg',
      massKg,
      `The bar bought for one mandrel (${Math.round(option.purchasedVolumeMm3).toLocaleString('en-US')} mm³) x ${bar.densityKgM3} kg/m³`,
    ),
    inputStep('Bar price', 'USD/kg', bar.pricePerKgUsd, bar.source),
    resultStep('Bar cost', 'USD', barUsd, 'Bar bought x Bar price'),
  ];
  const missing = [...new Set([...rough.missing, ...finish.missing])];
  if (rough.sec == null || finish.sec == null)
    return none(
      `its turning could not be timed (missing: ${missing.join('; ') || 'the turning calculators'}).`,
      steps,
    );
  const hours = (rough.sec + finish.sec) / 3600;
  const buildUsd = hours * buildRate.usdPerHr;
  const setupUsd = (lathe.minutes / 60) * buildRate.usdPerHr;
  const costUsd = barUsd + setupUsd + buildUsd;
  steps.push(
    inputStep(
      'Lathe setup',
      'min',
      lathe.minutes,
      `Setting the lathe up for the one mandrel: ${lathe.source}`,
      lathe.ref,
    ),
    inputStep(
      'Rough turning',
      's',
      rough.sec,
      `The Rough Turning calculator on the mandrel, in ${bar.material}`,
    ),
    inputStep(
      'Finish turning',
      's',
      finish.sec,
      `The Finish Turning calculator on the mandrel, in ${bar.material}`,
    ),
    inputStep('Build rate', 'USD/h', buildRate.usdPerHr, buildRate.source, buildRate.ref),
    resultStep('Setup cost', 'USD', setupUsd, 'Lathe setup / 60 x Build rate'),
    resultStep(
      'Turning cost',
      'USD',
      buildUsd,
      '(Rough turning + Finish turning) / 3600 x Build rate',
    ),
    resultStep('Mandrel', 'USD', costUsd, 'Bar cost + Setup cost + Turning cost'),
  );
  return {
    key,
    item: 'mandrel',
    setup,
    description,
    detail:
      `${option.sizeLabel} of ${bar.material}, ${massKg.toFixed(2)} kg at ${round4(bar.pricePerKgUsd)} USD/kg, turned to ${mm(boreMm)} x ${mm(lengthMm)}: ` +
      `${round4(lathe.minutes)} min to set the lathe up for the one piece and ${(hours * 60).toFixed(1)} min of turning, at ${round4(buildRate.usdPerHr)} USD/h. ` +
      'Hardening and grinding it are not costed: the reference has no figure for them.',
    ...spread(costUsd, input.amortizationParts),
    notCosted: null,
    priceBasis: null,
    sourceUrl: null,
    catalogSource: null,
    steps,
  };
}

export function workholdingTooling(
  input: WorkholdingToolingInput,
): MachiningWorkholdingItem[] {
  const items: MachiningWorkholdingItem[] = [];
  for (const setup of input.selection.setups) {
    for (const charged of setup.chargedItems) {
      if (charged === 'soft_jaws') items.push(softJaws(input, setup.setup));
      else if (charged === 'mandrel') items.push(mandrel(input, setup.setup));
      else {
        const description =
          charged === 'dedicated_fixture'
            ? `Dedicated fixture (setup ${setup.setup})`
            : `The machine's own fixture (setup ${setup.setup})`;
        items.push(
          notCosted(
            `${charged.replace(/_/g, '-')}-setup-${setup.setup}`,
            charged,
            setup.setup,
            description,
            'its cost is not worked out yet for this route.',
            input.amortizationParts,
          ),
        );
      }
    }
  }
  return items;
}

export function workholdingToolingPerPartUsd(
  items: readonly MachiningWorkholdingItem[],
): number {
  return items.reduce((sum, i) => sum + (i.perPartUsd ?? 0), 0);
}
