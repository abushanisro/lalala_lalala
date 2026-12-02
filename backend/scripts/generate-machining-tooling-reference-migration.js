/**
 * Writes the machining tooling reference migrations from memory/machining/tooling/*.csv:
 *   node scripts/generate-machining-tooling-reference-migration.js
 *
 * The reference export prices a cutting tool as a tool life (min) and the cost of one tool life (USD) on each operation's own lookup
 * table (tblGeneralTurning, tblReaming, tblTapping, ...). It has no price for a tool those tables do not hold (an HSS twist drill, a
 * solid end mill between its two rows, a centre drill, a countersink, a knurl, a keyway broach, a saw blade), and none at all for India.
 * The project owner's decisions of 2026-12-02: tool wear is costed by the minutes a tool cuts, and where the reference has no price the
 * price is researched and recorded with the page it was read on, for the USA and for India (India reads its own row first; where no
 * Indian price is published the USA figure is converted, and the line says so).
 *
 * The same folder holds what a machined part's workholding is chosen and costed from (the project owner's decisions of 2026-12-02): the
 * rules that choose a workholder for each setup, each with its source (tblWorkholdingRules); the published prices of the items made for
 * one part (soft jaws, fixture locators and clamps: tblWorkholdingItemPrices); and the values a dedicated fixture is costed with, as a
 * part is (tblFixtureRecipe). The reference export has install times for its workholders and no price for any.
 *
 * Each CSV is staged whole as one lookup_table row of machining_reference_data, the shape MachiningLookupService.loadTable reads. Every
 * table names its own migration: a migration never changes once applied, and a table added later ships in a file of its own, written by
 * this same script from the same folder.
 *
 * MACHINING_TOOLING_MEMORY / MACHINING_TOOLING_OUT: another copy of memory/ to read and a folder to write to (to check that another
 * copy of the reference data, CI's, writes the committed files byte for byte).
 */
const { writeFileSync } = require('fs');
const { join } = require('path');
const { readCsv } = require('../migrations/scripts/lib/memory-machine-seed.js');

const MEMORY = process.env.MACHINING_TOOLING_MEMORY ?? join(__dirname, '../../memory');
const DIR = 'machining/tooling';
const MIGRATIONS = process.env.MACHINING_TOOLING_OUT ?? join(__dirname, '../migrations');

// A region's prices are in its own currency: the engine converts at the exchange rate on file when it reads a row, never here.
const CURRENCY = { USA: 'USD', India: 'INR' };
// How a tool is made, which decides what one tool life costs: an insert has LivesPerTool cutting edges; a solid tool has one life, and
// more only where a regrind count and a regrind price are both on file; a wheel is dressed; a blade and a wire are used up.
const CONSTRUCTIONS = ['Solid', 'Insert-Based', 'Wheel', 'Blade'];
// Tool types the reference export's tool list (tblSystemToolDeclarations) does not name, each with the operation that needs it.
const OWN_TOOL_TYPES = {
  'Center Drill': 'Center Drilling',
  Countersink: 'Countersinking',
  'Knurling Wheel': 'Knurling',
  'Push Type Keyway Broach': 'Keyway Broaching',
  'Router Bit': 'Routering',
  'Band Saw Blade': 'Band Saw (Stock Machining)',
};

// What a workholding rule can charge: an item made for the one part, costed and spread over its lifetime volume.
const CHARGED_ITEMS = ['dedicated_fixture', 'soft_jaws', 'mandrel', 'machine_record_fixture'];
// The priced items a charged item is made of.
const PRICED_ITEMS = ['lathe_soft_jaws', 'vise_soft_jaws', 'rest_button', 'round_locating_pin', 'strap_clamp_assembly'];
const MACHINE_KINDS = ['mill', 'lathe', 'lathe_bar_fed', 'surface_grinder', 'gear_machine', 'other'];
const SUPPORTS = ['none', 'tailstock centre', 'steady rest'];
// The reference export's own workholder lists (install-and-remove minutes): a rule that names one of them names a row of it.
const INSTALL_TABLES = ['tblInstallingMillingWorkholders', 'tblInstallingTurningWorkholders'];
// The values a dedicated fixture cannot be costed without.
const RECIPE_KEYS = [
  'primaryLocators', 'secondaryLocators', 'tertiaryLocators', 'clampsUpToThreshold', 'clampsAboveThreshold', 'clampCountThresholdVariable',
  'plateMarginPerClampedSideMm', 'clampedSides', 'plateThicknessMm', 'plateMaterials', 'fixturesPerSetup', 'indiaBuildRate',
];
const WORKHOLDING = {
  migration: 1188, file: '1188_machining_workholding_reference.sql',
  title: 'workholding rules, item prices and the fixture recipe',
  why: [
    'A machined part is held in a workholder for each of its setups, and a part that no standard holder suits needs something made for',
    'it. The project owner\'s decisions of 2026-12-02: the workholder is chosen from the raw material\'s form and the part; a vise, a chuck,',
    'a collet chuck, a rotary table and a magnetic chuck belong to the machine (their install time is the reference export\'s own); the',
    'items made for the one part are charged and spread over its lifetime volume: soft jaws, a mandrel, a dedicated fixture. A dedicated',
    'fixture is costed as a part is: a base plate, locators by the 3-2-1 rule and clamps, machined at the fixture build rate.',
    '',
    'tblWorkholdingRules: one row per rule, the workholder it chooses (a row of the reference export\'s own install tables where it names',
    'one), the item it charges and where the rule is from: a reference variable or table, the project owner\'s table, or a published page.',
    'tblWorkholdingItemPrices: prices read on the seller\'s own page on the day in RetrievedOn, in the region\'s own currency; India has',
    'no sized, priced locator or clamp set on a seller\'s page, so those read the USA row converted, and the line says so.',
    'tblFixtureRecipe: the locators of the 3-2-1 rule, and the four values no source states, which are the project owner\'s decisions:',
    'the clamps by part size, the plate margin, the plate thickness and the rate India\'s fixture hours are costed at.',
  ],
};

const TABLES = [
  {
    key: 'tblWorkholdingRules', ...WORKHOLDING,
    from: 'the rule that chooses a workholder for each setup of a machined part, each with its source',
    required: ['Rule', 'MachineKind', 'Condition', 'Source'],
  },
  {
    key: 'tblWorkholdingItemPrices', ...WORKHOLDING,
    from: 'published prices of the workholding items made for one part (soft jaws, fixture locators and clamps), each with its URL',
    required: ['Item', 'Region', 'SizeMinMm', 'SizeMaxMm', 'Price', 'Currency', 'PackQty', 'Seller', 'Source', 'RetrievedOn', 'Basis'],
  },
  {
    key: 'tblFixtureRecipe', ...WORKHOLDING,
    from: 'the values a dedicated fixture is costed with, as a part is: locators, clamps, plate margin, thickness and materials',
    required: ['Key', 'Value', 'Unit', 'Source'],
  },
  {
    key: 'tblToolPrice', migration: 1184, file: '1184_machining_tool_prices.sql',
    title: 'researched cutting tool prices, USA and India',
    from: 'published distributor and maker prices of the cutting tools the reference export does not price, one row per tool and size with its URL',
    required: ['Region', 'ToolType', 'ToolSeries', 'ToolMaterial', 'Construction', 'DiameterMinMm', 'DiameterMaxMm', 'Price', 'Currency', 'LivesPerTool', 'Regrinds', 'Seller', 'Source', 'RetrievedOn', 'Basis'],
    why: [
      'Tool wear is costed by the minutes a tool cuts (the project owner\'s decision of 2026-12-02): minutes in cut / tool life = tool lives',
      'used per part, times the price of one tool life. The reference export gives both on each operation\'s own lookup table, in USD. Where',
      'it holds no row for the tool an operation is cut with, and for every tool in India, the price is a researched one: each row is a',
      'price read on the seller\'s or maker\'s own page on the day in RetrievedOn, with the page (Source) and what the page says (Basis).',
      '',
      'One tool life costs (Price + Regrinds x RegrindPrice) / (LivesPerTool x (1 + Regrinds)). LivesPerTool is the insert\'s cutting edges',
      '(1 for a solid tool); Regrinds is 0 unless a regrind price is on file, so a solid tool is priced as used once, which is the dearer',
      'reading and is said on the line. ToolLifeMin is filled only where the reference export has no tool life for that tool: the life then',
      'comes from the published basis LifeBasis names. A row covers the diameters DiameterMinMm to DiameterMaxMm (0 to 0: any size).',
      'Prices are in the region\'s own currency and are converted when read, at the exchange rate on file.',
    ],
  },
];

const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v));
const fail = (t, i, text) => { throw new Error(`${t.key} row ${i + 2}: ${text}`); };

const toolTypes = new Set(readCsv(join(MEMORY, 'machining/lookup/tblSystemToolDeclarations.csv')).rows.map((r) => r.ToolType));

const tables = TABLES.map((t) => {
  const { rows } = readCsv(join(MEMORY, DIR, `${t.key}.csv`));
  if (rows.length === 0) throw new Error(`${t.key}: no rows`);
  rows.forEach((r, i) => {
    const missing = t.required.filter((c) => r[c] == null);
    if (missing.length) fail(t, i, `${missing.join(', ')} empty`);
  });
  return { ...t, rows };
});

for (const t of tables.filter((x) => x.key === 'tblToolPrice')) {
  const bands = new Map();
  t.rows.forEach((r, i) => {
    if (!CURRENCY[r.Region]) fail(t, i, `Region "${r.Region}" is not one of ${Object.keys(CURRENCY).join(', ')}`);
    if (r.Currency !== CURRENCY[r.Region]) fail(t, i, `${r.Region} prices are in ${CURRENCY[r.Region]}, not ${r.Currency}`);
    if (!toolTypes.has(r.ToolType) && !OWN_TOOL_TYPES[r.ToolType]) fail(t, i, `ToolType "${r.ToolType}" is neither in tblSystemToolDeclarations nor a tool type this file adds`);
    if (!CONSTRUCTIONS.includes(r.Construction)) fail(t, i, `Construction "${r.Construction}" is not one of ${CONSTRUCTIONS.join(', ')}`);
    if (!(typeof r.Price === 'number' && r.Price > 0)) fail(t, i, `Price "${r.Price}" is not a price`);
    if (!(Number.isInteger(r.LivesPerTool) && r.LivesPerTool >= 1)) fail(t, i, `LivesPerTool "${r.LivesPerTool}" is not a whole number of lives`);
    if (!(Number.isInteger(r.Regrinds) && r.Regrinds >= 0)) fail(t, i, `Regrinds "${r.Regrinds}" is not a whole number`);
    if (r.Regrinds > 0 && !(typeof r.RegrindPrice === 'number' && r.RegrindPrice > 0)) fail(t, i, 'a tool counted as reground needs the price of a regrind');
    if (r.Regrinds === 0 && r.RegrindPrice != null) fail(t, i, 'a regrind price with no regrinds counted');
    if (!(typeof r.DiameterMinMm === 'number' && typeof r.DiameterMaxMm === 'number' && r.DiameterMinMm >= 0 && r.DiameterMaxMm >= r.DiameterMinMm)) {
      fail(t, i, `diameters ${r.DiameterMinMm}-${r.DiameterMaxMm} are not a band`);
    }
    if (r.ToolLifeMin != null && !(typeof r.ToolLifeMin === 'number' && r.ToolLifeMin > 0)) fail(t, i, `ToolLifeMin "${r.ToolLifeMin}" is not a tool life`);
    if ((r.ToolLifeMin == null) !== (r.LifeBasis == null)) fail(t, i, 'ToolLifeMin and LifeBasis go together: a life this file gives names where it is published');
    if (r.LifeBasis != null && !/https:[/][/]/.test(r.LifeBasis)) fail(t, i, 'LifeBasis names no URL');
    if (!/^https:[/][/]/.test(r.Source)) fail(t, i, 'Source is not a URL');
    if (!isDate(r.RetrievedOn)) fail(t, i, `RetrievedOn "${r.RetrievedOn}" is not a date (YYYY-MM-DD)`);
    const key = [r.Region, r.ToolType, r.ToolSeries, r.Construction].join(' | ');
    bands.set(key, [...(bands.get(key) ?? []), { ...r, row: i + 2 }]);
  });
  // One tool's rows are its sizes: their bands must not overlap, or a size would have two prices.
  for (const [key, rows] of bands) {
    const sorted = [...rows].sort((a, b) => a.DiameterMinMm - b.DiameterMinMm);
    sorted.forEach((r, i) => {
      if (i > 0 && r.DiameterMinMm <= sorted[i - 1].DiameterMaxMm) throw new Error(`${t.key} ${key}: rows ${sorted[i - 1].row} and ${r.row} both cover ${r.DiameterMinMm} mm`);
    });
  }
}

const workholders = new Map(INSTALL_TABLES.map((name) => [name, new Set(readCsv(join(MEMORY, `machining/lookup/${name}.csv`)).rows.map((r) => r.Name))]));
const url = (v) => /^https:[/][/]/.test(String(v));

for (const t of tables.filter((x) => x.key === 'tblWorkholdingRules')) {
  const seen = new Set();
  t.rows.forEach((r, i) => {
    if (seen.has(r.Rule)) fail(t, i, `rule ${r.Rule} is listed twice`);
    seen.add(r.Rule);
    if (!MACHINE_KINDS.includes(r.MachineKind)) fail(t, i, `MachineKind "${r.MachineKind}" is not one of ${MACHINE_KINDS.join(', ')}`);
    if (r.InstallTable != null) {
      if (!workholders.has(r.InstallTable)) fail(t, i, `InstallTable "${r.InstallTable}" is not one of ${INSTALL_TABLES.join(', ')}`);
      if (!workholders.get(r.InstallTable).has(r.Workholder)) fail(t, i, `"${r.Workholder}" is no row of ${r.InstallTable}`);
    }
    if (r.ChargedItem != null && !CHARGED_ITEMS.includes(r.ChargedItem)) fail(t, i, `ChargedItem "${r.ChargedItem}" is not one of ${CHARGED_ITEMS.join(', ')}`);
    if (r.Support != null && !SUPPORTS.includes(r.Support)) fail(t, i, `Support "${r.Support}" is not one of ${SUPPORTS.join(', ')}`);
    if (r.Workholder == null && r.Support == null) fail(t, i, 'a rule chooses a workholder or a support');
    if (r.SourceUrl != null && !url(r.SourceUrl)) fail(t, i, 'SourceUrl is not a URL');
  });
}

for (const t of tables.filter((x) => x.key === 'tblWorkholdingItemPrices')) {
  const bands = new Map();
  t.rows.forEach((r, i) => {
    if (!PRICED_ITEMS.includes(r.Item)) fail(t, i, `Item "${r.Item}" is not one of ${PRICED_ITEMS.join(', ')}`);
    if (!CURRENCY[r.Region]) fail(t, i, `Region "${r.Region}" is not one of ${Object.keys(CURRENCY).join(', ')}`);
    if (r.Currency !== CURRENCY[r.Region]) fail(t, i, `${r.Region} prices are in ${CURRENCY[r.Region]}, not ${r.Currency}`);
    if (!(typeof r.Price === 'number' && r.Price > 0)) fail(t, i, `Price "${r.Price}" is not a price`);
    if (!(Number.isInteger(r.PackQty) && r.PackQty >= 1)) fail(t, i, `PackQty "${r.PackQty}" is not a whole number of pieces`);
    if (!(typeof r.SizeMinMm === 'number' && typeof r.SizeMaxMm === 'number' && r.SizeMinMm >= 0 && r.SizeMaxMm >= r.SizeMinMm)) fail(t, i, `sizes ${r.SizeMinMm}-${r.SizeMaxMm} are not a band`);
    if (!url(r.Source)) fail(t, i, 'Source is not a URL');
    if (!isDate(r.RetrievedOn)) fail(t, i, `RetrievedOn "${r.RetrievedOn}" is not a date (YYYY-MM-DD)`);
    const key = `${r.Region} | ${r.Item}`;
    bands.set(key, [...(bands.get(key) ?? []), { ...r, row: i + 2 }]);
  });
  // An item's rows are its sizes (a chuck's jaws): their bands must not overlap, or a size would have two prices.
  for (const [key, rows] of bands) {
    const sorted = [...rows].sort((a, b) => a.SizeMinMm - b.SizeMinMm);
    sorted.forEach((r, i) => {
      if (i > 0 && r.SizeMinMm <= sorted[i - 1].SizeMaxMm) throw new Error(`${t.key} ${key}: rows ${sorted[i - 1].row} and ${r.row} both cover ${r.SizeMinMm} mm`);
    });
  }
  // The USA prices every item: a region with no row of its own reads it.
  for (const item of PRICED_ITEMS) {
    if (!t.rows.some((r) => r.Region === 'USA' && r.Item === item)) throw new Error(`${t.key}: no USA price for ${item}`);
  }
}

for (const t of tables.filter((x) => x.key === 'tblFixtureRecipe')) {
  const keys = t.rows.map((r) => r.Key);
  const twice = keys.find((k, i) => keys.indexOf(k) !== i);
  if (twice) throw new Error(`${t.key}: ${twice} is listed twice`);
  const absent = RECIPE_KEYS.filter((k) => !keys.includes(k));
  if (absent.length) throw new Error(`${t.key}: no ${absent.join(', ')}`);
  t.rows.forEach((r, i) => { if (r.SourceUrl != null && !url(r.SourceUrl)) fail(t, i, 'SourceUrl is not a URL'); });
}

const insert = (t) => `INSERT INTO machining_reference_data (category, source_region, source_version, key, value, notes, raw)
VALUES ('lookup_table', 'USA', '2026-03', '${t.key}', '${t.rows.length}',
  $str$Machining tooling: ${t.from}$str$,
  $jsonb$${JSON.stringify(t.rows)}$jsonb$::jsonb)
ON CONFLICT (category, source_region, source_version, key) DO UPDATE SET value = EXCLUDED.value, notes = EXCLUDED.notes, raw = EXCLUDED.raw;`;

const byMigration = new Map();
for (const t of tables) byMigration.set(t.migration, [...(byMigration.get(t.migration) ?? []), t]);

for (const [n, own] of byMigration) {
  const { file, title, why } = own[0];
  const sql = `-- ============================================================================
-- Migration ${n}: ${title}
-- ============================================================================
-- Generated by scripts/generate-machining-tooling-reference-migration.js from memory/${DIR}/*.csv; re-run it and diff instead of editing.
--
${why.map((l) => (l ? `-- ${l}` : '--')).join('\n')}
--
${own.map((t) => `--   ${t.key.padEnd(24)} ${String(t.rows.length).padStart(3)} rows  ${t.from}`).join('\n')}
--
-- Staged under source_region USA like every other lookup table (MachiningLookupService reads them by key, for every location); each
-- row names its own Region.
-- Idempotent: each table is re-set to the CSV.
-- ============================================================================

${own.map(insert).join('\n\n')}

DO $tooling_check$
DECLARE absent text[];
BEGIN
  SELECT array_agg(k ORDER BY k) INTO absent FROM unnest(ARRAY[${own.map((t) => `'${t.key}'`).join(', ')}]) AS k
   WHERE NOT EXISTS (SELECT 1 FROM machining_reference_data
                      WHERE category = 'lookup_table' AND source_version = '2026-03' AND key = k
                        -- other lookup tables stage an object (tblDrilling): the length is only taken of an array
                        AND CASE WHEN jsonb_typeof(raw) = 'array' THEN jsonb_array_length(raw) > 0 ELSE false END);
  IF absent IS NOT NULL THEN RAISE EXCEPTION 'Machining tooling tables not staged: %', absent; END IF;
END $tooling_check$;
`;
  writeFileSync(join(MIGRATIONS, file), sql);
  console.log(`wrote ${file} (${own.length} tables, ${own.reduce((k, t) => k + t.rows.length, 0)} rows)`);
}
