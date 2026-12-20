import * as fs from 'fs';
import { parseEnv } from 'util';

import { DbTokenMinter } from '../../src/common/db/db-token';
import { S3ObjectStore } from '../../src/common/storage/s3-object-store';

const env = parseEnv(fs.readFileSync(process.env.LOCAL_ENV_FILE as string, 'utf8'));
let failed = false;
async function check(name: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed = true;
    console.log(`FAIL ${name}  ${e instanceof Error ? e.message : String(e)}`);
  }
}
const must = (c: boolean, m: string) => {
  if (!c) throw new Error(m);
};

async function main(): Promise<void> {
  const minter = new DbTokenMinter(env.DB_JWT_SECRET as string);
  const api = async (path: string, token: string, init: RequestInit = {}) =>
    fetch(`${env.POSTGREST_URL}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...(init.headers ?? {}),
      },
    });

  await check(
    'the data API answers a service-role token and shows the migrations that ran after the baseline',
    async () => {
      const res = await api(
        '/schema_migrations?select=name&order=name',
        minter.forService(),
      );
      must(res.ok, `HTTP ${res.status}`);
      const names = ((await res.json()) as { name: string }[]).map((r) => r.name);
      must(
        names.some((n) => n.startsWith('918_')) &&
          names.some((n) => n.startsWith('932_')),
        `got ${names.join(',')}`,
      );
    },
  );
  await check(
    'migration 975 linked the injection calculator to its Plastic Molding row, and 978 gave the seeded plastic its cut code',
    async () => {
      const map = (await (
        await api(
          '/process_calculator_mappings?process_group=eq.Plastic%20Molding&operation=eq.Injection%20Molding&select=calculator_name,calculator_id',
          minter.forService(),
        )
      ).json()) as { calculator_name: string; calculator_id: string | null }[];
      must(
        map.length === 1 &&
          map[0]!.calculator_name === 'Injection Molding - Cycle Time' &&
          map[0]!.calculator_id !== null,
        `mapping ${JSON.stringify(map)}`,
      );
      const mat = (await (
        await api(
          '/raw_materials?name=eq.Generic%20Nylon%2C%20Type%2011%2040%25%20Glass&select=cut_code',
          minter.forService(),
        )
      ).json()) as { cut_code: number | string | null }[];
      must(
        mat.length === 1 && Number(mat[0]!.cut_code) === 41.11,
        `material ${JSON.stringify(mat)}`,
      );
    },
  );
  await check(
    'migration 1273 added the five derived glass tapes and tows at 20.30 USD/m², each with its 15 properties',
    async () => {
      const glass = (await (
        await api(
          '/raw_materials?material_group=eq.Composites&name=like.Glass%20-%20*&select=name,base_cost_per_unit_usd,raw_material_properties(property_key)',
          minter.forService(),
        )
      ).json()) as {
        name: string;
        base_cost_per_unit_usd: number | string | null;
        raw_material_properties: { property_key: string }[];
      }[];
      const added = glass.filter((g) => /Tape|Tow/.test(g.name));
      must(
        added.length === 5 &&
          added.every(
            (g) =>
              Number(g.base_cost_per_unit_usd) === 20.3 &&
              g.raw_material_properties.length === 15,
          ),
        `glass ${JSON.stringify(added.map((g) => [g.name, g.base_cost_per_unit_usd, g.raw_material_properties.length]))}`,
      );
    },
  );
  await check(
    'migration 984 restored the counterbore, countersink, PEM and tapping catalog rows, each bound to its calculator',
    async () => {
      const rows = (await (
        await api(
          '/process_calculator_mappings?machine_class=in.(drill_press,pem_press,tapping)&select=operation,calculator_id',
          minter.forService(),
        )
      ).json()) as { operation: string; calculator_id: string | null }[];
      const restored = new Set([
        'Counterboring',
        'Countersinking',
        'PEM Insertion',
        'Tapping',
      ]);
      const bound = rows
        .filter((r) => r.calculator_id !== null && restored.has(r.operation))
        .map((r) => r.operation)
        .sort();
      must(
        JSON.stringify(bound) ===
          JSON.stringify([
            'Counterboring',
            'Countersinking',
            'PEM Insertion',
            'Tapping',
            'Tapping',
          ]),
        `rows ${JSON.stringify(rows)}`,
      );
    },
  );
  await check(
    'migration 981 gave the Black Oxide machine the labor rate its wage grade carries',
    async () => {
      const rows = (await (
        await api(
          '/mhr_records?machine_class=eq.surface_black_oxide&select=usd_labor_rate_per_hr,usd_lhr_total',
          minter.forService(),
        )
      ).json()) as {
        usd_labor_rate_per_hr: number | string | null;
        usd_lhr_total: number | string | null;
      }[];
      must(
        rows.length === 1 &&
          Number(rows[0]!.usd_labor_rate_per_hr) === 29.95 &&
          Number(rows[0]!.usd_lhr_total) === 29.95,
        `rows ${JSON.stringify(rows)}`,
      );
    },
  );
  await check(
    "migration 1094 added the Multi-Spindle Machining row with Machining's material groups, and 1095 bound it to the cycle calculator",
    async () => {
      const rows = (await (
        await api(
          '/process_calculator_mappings?process_group=eq.Multi-Spindle%20Machining&select=operation,calculator_name,is_active',
          minter.forService(),
        )
      ).json()) as {
        operation: string;
        calculator_name: string | null;
        is_active: boolean;
      }[];
      must(
        rows.length === 1 &&
          rows[0]!.operation === 'Simultaneous Turning' &&
          rows[0]!.calculator_name === 'Multi-Spindle Machining - Cycle' &&
          rows[0]!.is_active,
        `rows ${JSON.stringify(rows)}`,
      );
      const groups = (await (
        await api(
          '/process_material_groups?process_group=eq.Multi-Spindle%20Machining&select=material_group&order=material_group',
          minter.forService(),
        )
      ).json()) as { material_group: string }[];
      must(
        JSON.stringify(groups.map((g) => g.material_group)) ===
          JSON.stringify(['Ferrous & Non-Ferrous', 'Machining']),
        `groups ${JSON.stringify(groups)}`,
      );
    },
  );
  await check(
    'migration 1153 put Knurling//Ring beside Thread Turning//Ring on each of the six lathes',
    async () => {
      const rows = (await (
        await api(
          '/process_taxonomy_operations?operation_category=eq.Knurling&select=raw_compound_string,feature_type&order=raw_compound_string',
          minter.forService(),
        )
      ).json()) as { raw_compound_string: string; feature_type: string }[];
      const expected = [
        '2 Axis Bar Feed Lathe with Sub Spindle',
        '2 Axis Lathe',
        '3 Axis Bar Feed Lathe with Sub Spindle',
        '3 Axis Lathe',
        'MillTurn',
        'Simultaneous Turning',
      ].map((lathe) => `${lathe}:Knurling//Ring`);
      must(
        JSON.stringify(rows.map((r) => r.raw_compound_string)) ===
          JSON.stringify(expected) && rows.every((r) => r.feature_type === 'Ring'),
        `rows ${JSON.stringify(rows)}`,
      );
    },
  );
  await check(
    'migration 1156 put Concave Fillet Milling//Edge beside Rounding//Edge on each of the three mills',
    async () => {
      const rows = (await (
        await api(
          '/process_taxonomy_operations?operation_category=eq.Concave%20Fillet%20Milling&select=raw_compound_string,feature_type&order=raw_compound_string',
          minter.forService(),
        )
      ).json()) as { raw_compound_string: string; feature_type: string }[];
      const expected = ['3 Axis Mill', '4 Axis Mill', '5 Axis Mill'].map(
        (mill) => `${mill}:Concave Fillet Milling//Edge`,
      );
      must(
        JSON.stringify(rows.map((r) => r.raw_compound_string)) ===
          JSON.stringify(expected) && rows.every((r) => r.feature_type === 'Edge'),
        `rows ${JSON.stringify(rows)}`,
      );
    },
  );
  await check(
    'migration 1154 staged the ball nose data and 1155 bound Concave Fillet Milling to the mills and Plunging to the six lathes',
    async () => {
      const table = (await (
        await api(
          '/machining_reference_data?key=eq.tblBallNoseCutData&select=value',
          minter.forService(),
        )
      ).json()) as { value: string }[];
      const maps = (await (
        await api(
          '/process_calculator_mappings?calculator_name=in.(%22Machining%20-%20Concave%20Fillet%20Milling%22,%22Machining%20-%20Plunging%22)&is_active=eq.true&select=operation',
          minter.forService(),
        )
      ).json()) as { operation: string }[];
      const count = (op: string) => maps.filter((m) => m.operation === op).length;
      must(
        table.length === 1 &&
          table[0]!.value === '68' &&
          count('Concave Fillet Milling') === 3 &&
          count('Plunging') === 6,
        `table ${JSON.stringify(table)} mappings ${JSON.stringify(maps)}`,
      );
    },
  );
  await check(
    'migration 1099 gave the 9 Part Assembly rows their machine classes, and 1100 bound each one to its calculator',
    async () => {
      const rows = (await (
        await api(
          '/process_calculator_mappings?process_group=eq.Part%20Assembly&select=operation,machine_class,calculator_name,is_active&order=operation',
          minter.forService(),
        )
      ).json()) as {
        operation: string;
        machine_class: string | null;
        calculator_name: string | null;
        is_active: boolean;
      }[];
      const bad = rows.filter(
        (r) =>
          !r.machine_class ||
          !r.is_active ||
          !r.calculator_name?.startsWith('Part Assembly - '),
      );
      must(rows.length === 9 && bad.length === 0, `rows ${JSON.stringify(rows)}`);
    },
  );
  await check(
    "migration 1101 twinned the 16 Powder Metal machines in India at memory's crews, and 1102 linked the process to its powders",
    async () => {
      const rows = (await (
        await api(
          '/mhr_records?process_group=eq.Powder%20Metal&location=eq.India&select=machine_name,operators,usd_labor_rate_per_hr',
          minter.forService(),
        )
      ).json()) as {
        machine_name: string;
        operators: number | string;
        usd_labor_rate_per_hr: number | string;
      }[];
      const press = rows.find((r) => r.machine_name === 'Gasbarre DSP - 100 ton');
      must(
        rows.length === 16 &&
          Number(press?.operators) === 0.5 &&
          rows.every((r) => Number(r.usd_labor_rate_per_hr) === 2.3),
        `rows ${JSON.stringify(rows)}`,
      );
      const groups = (await (
        await api(
          '/process_material_groups?process_group=eq.Powder%20Metal&select=material_group',
          minter.forService(),
        )
      ).json()) as { material_group: string }[];
      must(
        JSON.stringify(groups) === JSON.stringify([{ material_group: 'Powder Metal' }]),
        `groups ${JSON.stringify(groups)}`,
      );
    },
  );
  await check(
    'migrations 1103 and 1106 twinned every Rapid Prototyping and Roto & Blow Molding machine in India, and 1105 and 1108 bound their calculators',
    async () => {
      for (const group of ['Rapid Prototyping', 'Roto & Blow Molding']) {
        const q = encodeURIComponent(group);
        const machines = (await (
          await api(
            `/mhr_records?process_group=eq.${q}&select=location`,
            minter.forService(),
          )
        ).json()) as { location: string }[];
        const usa = machines.filter((m) => m.location === 'USA').length;
        must(
          usa > 0 && machines.filter((m) => m.location === 'India').length === usa,
          `${group} machines ${JSON.stringify(machines)}`,
        );
        const rows = (await (
          await api(
            `/process_calculator_mappings?process_group=eq.${q}&select=operation,calculator_name`,
            minter.forService(),
          )
        ).json()) as { operation: string; calculator_name: string | null }[];
        must(
          rows.length === 5 &&
            rows.every((r) => r.calculator_name?.startsWith(`${group} - `)),
          `${group} catalog ${JSON.stringify(rows)}`,
        );
      }
    },
  );
  await check(
    'migration 1109 rated the hydroform presses (Netherlands overheads, 36.30 labour, forming time) and twinned all 56 Hydroforming machines in India',
    async () => {
      const q = encodeURIComponent('Sheet Metal - Hydroforming');
      const rows = (await (
        await api(
          `/mhr_records?process_group=eq.${q}&select=location,machine_class,machine_name,mhr_usd_per_hour,usd_labor_rate_per_hr,specs`,
          minter.forService(),
        )
      ).json()) as {
        location: string;
        machine_class: string;
        machine_name: string;
        mhr_usd_per_hour: number | string | null;
        usd_labor_rate_per_hr: number | string | null;
        specs: Record<string, unknown> | null;
      }[];
      const press = (location: string) =>
        rows.find(
          (r) =>
            r.location === location &&
            r.machine_name === 'Hydroform Press - Deep Draw - 456 Dia',
        );
      must(
        rows.filter((r) => r.location === 'India').length === 56,
        `India rows ${rows.filter((r) => r.location === 'India').length}`,
      );
      must(
        Number(press('USA')?.mhr_usd_per_hour) === 87.9 &&
          Number(press('USA')?.usd_labor_rate_per_hr) === 36.3 &&
          Number(press('USA')?.specs?.machine_forming_cycle_time_s) === 45,
        `USA press ${JSON.stringify(press('USA'))}`,
      );
      must(
        Number(press('India')?.mhr_usd_per_hour) === 54.02 &&
          Number(press('India')?.usd_labor_rate_per_hr) === 1.73,
        `India press ${JSON.stringify(press('India'))}`,
      );
    },
  );
  await check(
    'migration 1112 rated the Roll Forming machines (Netherlands overheads, 43.21 / 36.30 labour), twinned all 125 in India and linked its material group',
    async () => {
      const q = encodeURIComponent('Sheet Metal Roll Forming');
      const rows = (await (
        await api(
          `/mhr_records?process_group=eq.${q}&select=location,machine_name,mhr_usd_per_hour,usd_labor_rate_per_hr`,
          minter.forService(),
        )
      ).json()) as {
        location: string;
        machine_name: string;
        mhr_usd_per_hour: number | string | null;
        usd_labor_rate_per_hr: number | string | null;
      }[];
      const mill = (location: string) =>
        rows.find(
          (r) =>
            r.location === location &&
            r.machine_name === 'Bradbury 2.5" Shaft Diameter 12 stand',
        );
      must(
        rows.filter((r) => r.location === 'India').length === 125,
        `India rows ${rows.filter((r) => r.location === 'India').length}`,
      );
      must(
        Number(mill('USA')?.mhr_usd_per_hour) === 40.01 &&
          Number(mill('USA')?.usd_labor_rate_per_hr) === 43.21,
        `USA mill ${JSON.stringify(mill('USA'))}`,
      );
      must(
        Number(mill('India')?.mhr_usd_per_hour) === 3.6596 &&
          Number(mill('India')?.usd_labor_rate_per_hr) === 2.3,
        `India mill ${JSON.stringify(mill('India'))}`,
      );
      const groups = (await (
        await api(
          `/process_material_groups?process_group=eq.${q}&select=material_group`,
          minter.forService(),
        )
      ).json()) as { material_group: string }[];
      must(
        groups.length === 1 && groups[0]?.material_group === 'Sheet Metal Roll Forming',
        `material groups ${JSON.stringify(groups)}`,
      );
    },
  );
  await check(
    'migration 1110 bound the Hydroform and Offline Blank catalog rows to their hydroforming calculators',
    async () => {
      const q = encodeURIComponent('Sheet Metal - Hydroforming');
      const rows = (await (
        await api(
          `/process_calculator_mappings?process_group=eq.${q}&select=operation,calculator_name&order=operation`,
          minter.forService(),
        )
      ).json()) as { operation: string; calculator_name: string | null }[];
      must(
        JSON.stringify(rows.map((r) => [r.operation, r.calculator_name])) ===
          JSON.stringify([
            ['Hydroform', 'Hydroforming - Hydroform'],
            ['Offline Blank', 'Hydroforming - Offline blank'],
          ]),
        `rows ${JSON.stringify(rows)}`,
      );
    },
  );
  await check(
    'migration 1113 bound the ten Sheet Metal Roll Forming catalog rows to their roll forming calculators',
    async () => {
      const q = encodeURIComponent('Sheet Metal Roll Forming');
      const rows = (await (
        await api(
          `/process_calculator_mappings?process_group=eq.${q}&select=operation,calculator_name&order=operation`,
          minter.forService(),
        )
      ).json()) as { operation: string; calculator_name: string | null }[];
      const welding = (o: string) => o.startsWith('Integrated ');
      must(
        rows.length === 10 &&
          rows.every(
            (r) =>
              r.calculator_name ===
              (welding(r.operation)
                ? 'Roll Forming - Integrated Welding'
                : `Roll Forming - ${r.operation}`),
          ),
        `rows ${JSON.stringify(rows)}`,
      );
    },
  );
  await check(
    "migration 1114 staged the rest of Stock Machining's reference data, added its Material Stock machine in USA and India and classed its catalog rows",
    async () => {
      const q = encodeURIComponent('Stock Machining');
      const staged = (await (
        await api(
          '/machining_reference_data?source_version=eq.2026-Stock-Machining&select=category,key,value&order=category,key',
          minter.forService(),
        )
      ).json()) as { category: string; key: string; value: string | null }[];
      const tables = Object.fromEntries(
        staged
          .filter((r) => r.category === 'lookup_table')
          .map((r) => [r.key, Number(r.value)]),
      );
      must(
        tables.tblPreferredSizes === 814 &&
          tables.tblPartingRingWidth === 3 &&
          tables.tblPartSpacing === 199 &&
          tables.validationDisplayControls === 11,
        `lookup tables ${JSON.stringify(tables)}`,
      );
      must(
        staged.filter((r) => r.category === 'process').length === 3 &&
          staged.filter((r) => r.category === 'operation').length === 3,
        `staged ${staged.length} rows`,
      );
      const stock = (await (
        await api(
          `/mhr_records?process_group=eq.${q}&machine_class=eq.stock_machining_material_stock&select=location,machine_name,mhr_usd_per_hour,wage_grade,specs&order=location`,
          minter.forService(),
        )
      ).json()) as {
        location: string;
        machine_name: string;
        mhr_usd_per_hour: number | string | null;
        wage_grade: string | null;
        specs: { standard_stock_length_mm?: number } | null;
      }[];
      must(
        JSON.stringify(stock.map((r) => r.location)) === JSON.stringify(['India', 'USA']),
        `Material Stock rows ${JSON.stringify(stock)}`,
      );
      must(
        stock.every(
          (r) =>
            r.machine_name === 'Default Material Stock' &&
            Number(r.mhr_usd_per_hour) === 0 &&
            r.wage_grade === '0 - Metal' &&
            r.specs?.standard_stock_length_mm === 6096,
        ),
        `Material Stock ${JSON.stringify(stock)}`,
      );
      const rows = (await (
        await api(
          `/process_taxonomy?process_group=eq.${q}&select=process_name,machine_class&order=process_name`,
          minter.forService(),
        )
      ).json()) as { process_name: string; machine_class: string | null }[];
      must(
        JSON.stringify(rows.map((r) => [r.process_name, r.machine_class])) ===
          JSON.stringify([
            ['Band Saw', 'band_saw'],
            ['Material Stock', 'stock_machining_material_stock'],
            ['User-Defined Process', null],
          ]),
        `catalog rows ${JSON.stringify(rows)}`,
      );
    },
  );
  await check(
    'migration 1115 classed the two Stock Machining catalog mappings, and 1116 bound each to its calculator and made it active',
    async () => {
      const q = encodeURIComponent('Stock Machining');
      const rows = (await (
        await api(
          `/process_calculator_mappings?process_group=eq.${q}&select=operation,machine_class,calculator_name,is_active&order=operation`,
          minter.forService(),
        )
      ).json()) as {
        operation: string;
        machine_class: string | null;
        calculator_name: string | null;
        is_active: boolean;
      }[];
      must(
        JSON.stringify(
          rows.map((r) => [r.operation, r.machine_class, r.calculator_name, r.is_active]),
        ) ===
          JSON.stringify([
            ['Band Saw', 'band_saw', 'Stock Machining - Band Saw', true],
            [
              'Material Stock',
              'stock_machining_material_stock',
              'Stock Machining - Material Stock',
              true,
            ],
          ]),
        `rows ${JSON.stringify(rows)}`,
      );
    },
  );
  await check(
    'the carried user directory is readable through migration 932 (same id as the source)',
    async () => {
      const res = await api('/rpc/directory_find_by_email', minter.forService(), {
        method: 'POST',
        body: JSON.stringify({ p_email: 'Alice@Example.com' }),
      });
      must(
        res.ok && (await res.json()) === '11111111-1111-4111-8111-111111111111',
        `HTTP ${res.status}`,
      );
    },
  );
  await check(
    'a signed-in user token is subject to row-level security (Alice sees her project, Bob does not)',
    async () => {
      const alice = (await (
        await api(
          '/projects?select=name',
          minter.forUser('11111111-1111-4111-8111-111111111111'),
        )
      ).json()) as { name: string }[];
      const bob = (await (
        await api(
          '/projects?select=name',
          minter.forUser('22222222-2222-4222-8222-222222222222'),
        )
      ).json()) as { name: string }[];
      must(
        alice.length === 1 && bob.length === 0,
        `alice ${alice.length}, bob ${bob.length}`,
      );
    },
  );
  const PCB_ASSEMBLY = [
    'Stencil Print',
    'Solder Paste Inspection',
    'Pick and Place',
    'Reflow Solder',
    'Assembly AOI',
    'Wave Solder',
    'Selective Solder',
    'In-Circuit Test',
    'Assembly Flying Probe',
    'Depanel Router',
    'THT Insertion',
    'Hand Solder',
  ];
  await check(
    'migration 1129 twinned the 98 PCB fabrication machines in India at the 3 - Metal / 4 - Metal India labour, and 1130 staged the sourced PCB reference',
    async () => {
      const india = (
        (await (
          await api(
            '/mhr_records?process_group=eq.PCB&location=eq.India&select=machine_class,machine_name,usd_labor_rate_per_hr',
            minter.forService(),
          )
        ).json()) as {
          machine_class: string;
          machine_name: string;
          usd_labor_rate_per_hr: number | string | null;
        }[]
      ).filter((r) => !r.machine_class.startsWith('pcba_'));
      must(india.length === 98, `India PCB rows ${india.length}`);
      must(
        india.every((r) => [0, 1.73, 2.3].includes(Number(r.usd_labor_rate_per_hr))),
        `India labour ${JSON.stringify([...new Set(india.map((r) => r.usd_labor_rate_per_hr))])}`,
      );
      must(
        india.some(
          (r) =>
            r.machine_class === 'cure_plugged_vias' &&
            r.machine_name === 'Tampprinter PCB Drying Oven',
        ),
        'the dryer is twinned under its USA name',
      );
      const staged = (await (
        await api(
          '/machining_reference_data?source_version=eq.2026-PCB&category=eq.lookup_table&select=key,value&order=key',
          minter.forService(),
        )
      ).json()) as { key: string; value: string | null }[];
      const tables = Object.fromEntries(staged.map((r) => [r.key, Number(r.value)]));
      must(
        tables.consumables > 0 && tables.process_times > 0 && tables.yield > 0,
        `staged ${JSON.stringify(tables)}`,
      );
    },
  );
  await check(
    'migration 1132 linked the PCB calculators to every PCB catalog row but Material Stock and made each active',
    async () => {
      const rows = (await (
        await api(
          '/process_calculator_mappings?process_group=eq.PCB&select=operation,calculator_name,is_active&order=operation',
          minter.forService(),
        )
      ).json()) as {
        operation: string;
        calculator_name: string | null;
        is_active: boolean;
      }[];
      const linked = rows.filter(
        (r) => r.operation !== 'Material Stock' && !PCB_ASSEMBLY.includes(r.operation),
      );
      must(
        linked.length === 31 &&
          linked.every(
            (r) => r.calculator_name === `PCB - ${r.operation}` && r.is_active,
          ),
        `rows ${JSON.stringify(rows.filter((r) => !r.is_active || !r.calculator_name))}`,
      );
    },
  );
  await check(
    'migration 1133 seeded the 24 PCB assembly machines in USA and India, staged the assembly reference and added 12 catalog processes, and 1134 bound each',
    async () => {
      const machines = (await (
        await api(
          '/mhr_records?process_group=eq.PCB&machine_class=like.pcba_*&select=location,machine_class,mhr_usd_per_hour,usd_labor_rate_per_hr',
          minter.forService(),
        )
      ).json()) as {
        location: string;
        machine_class: string;
        mhr_usd_per_hour: number | string | null;
        usd_labor_rate_per_hr: number | string | null;
      }[];
      const at = (loc: string) => machines.filter((m) => m.location === loc);
      must(
        at('USA').length === 24 && at('India').length === 24,
        `USA ${at('USA').length}, India ${at('India').length}`,
      );
      must(
        machines.every((m) => Number(m.mhr_usd_per_hour) > 0),
        'every assembly machine has its machine hour rate',
      );
      must(
        at('India').every((m) =>
          [1.0621, 1.1261].includes(Number(m.usd_labor_rate_per_hr)),
        ),
        `India labour ${JSON.stringify([...new Set(at('India').map((m) => m.usd_labor_rate_per_hr))])}`,
      );
      const staged = (await (
        await api(
          '/machining_reference_data?source_version=eq.2026-PCB&category=eq.lookup_table&key=in.(assembly_rates,assembly_costs)&select=key,value',
          minter.forService(),
        )
      ).json()) as { key: string; value: string | null }[];
      must(
        staged.length === 2 && staged.every((r) => Number(r.value) > 0),
        `staged ${JSON.stringify(staged)}`,
      );
      const rows = (await (
        await api(
          '/process_calculator_mappings?process_group=eq.PCB&select=operation,calculator_name,machine_class,is_active',
          minter.forService(),
        )
      ).json()) as {
        operation: string;
        calculator_name: string | null;
        machine_class: string | null;
        is_active: boolean;
      }[];
      const assembly = rows.filter((r) => PCB_ASSEMBLY.includes(r.operation));
      must(
        assembly.length === 12 &&
          assembly.every(
            (r) =>
              r.calculator_name === `PCB - ${r.operation}` &&
              r.machine_class &&
              r.is_active,
          ),
        `rows ${JSON.stringify(assembly.filter((r) => !r.is_active || !r.calculator_name))}`,
      );
    },
  );
  await check(
    "migration 1145 seeded the XRF work centres: India at the workbook's 91.6 / 96.14 INR an hour, USA at its built 15.2794 / 43.21 USD",
    async () => {
      const rows = (await (
        await api(
          '/mhr_records?machine_class=eq.xrf_analyzer&select=location,machine_name,mhr_usd_per_hour,usd_lhr_total&order=location',
          minter.forService(),
        )
      ).json()) as {
        location: string;
        machine_name: string;
        mhr_usd_per_hour: number | string;
        usd_lhr_total: number | string;
      }[];
      const at = (loc: string) => rows.find((r) => r.location === loc);
      must(rows.length === 2, `rows ${JSON.stringify(rows)}`);
      must(
        at('India')?.machine_name === 'XRF-0000-0001P' &&
          Number(at('India')?.mhr_usd_per_hour) === 0.9752 &&
          Number(at('India')?.usd_lhr_total) === 1.0235,
        `India ${JSON.stringify(at('India'))}`,
      );
      must(
        Number(at('USA')?.mhr_usd_per_hour) === 15.2794 &&
          Number(at('USA')?.usd_lhr_total) === 43.21,
        `USA ${JSON.stringify(at('USA'))}`,
      );
    },
  );
  await check(
    "migration 1205 twinned the Machining machines India lacked, and a twin of a class bought abroad with no reference price keeps the reference's rates",
    async () => {
      const classes =
        'jig_bore,shaver,threaded_wheel_gear_grinder,profile_gear_grinder,machining_inspection,special_inspection,stock_prep_lathe,stock_prep_mill,4_axis_mill';
      const rows = (await (
        await api(
          `/mhr_records?process_group=eq.Machining&location=eq.India&machine_class=in.(${classes})&select=machine_class,machine_name,country_code,direct_overhead_rate,indirect_overhead_rate,mhr_usd_per_hour,usd_labor_rate_per_hr,specs`,
          minter.forService(),
        )
      ).json()) as {
        machine_class: string;
        machine_name: string;
        country_code: string;
        direct_overhead_rate: number | string;
        indirect_overhead_rate: number | string;
        mhr_usd_per_hour: number | string;
        usd_labor_rate_per_hr: number | string;
        specs: Record<string, unknown> | null;
      }[];
      const rates = (cls: string, name: string) => {
        const r = rows.find((x) => x.machine_class === cls && x.machine_name === name);
        return r
          ? [
              r.direct_overhead_rate,
              r.indirect_overhead_rate,
              r.mhr_usd_per_hour,
              r.usd_labor_rate_per_hr,
            ]
              .map(Number)
              .join(' ')
          : 'missing';
      };
      must(
        rows.length === 16 && rows.every((r) => r.country_code === 'IN'),
        `rows ${JSON.stringify(rows.map((r) => [r.machine_class, r.machine_name, r.country_code]))}`,
      );
      must(
        rates('jig_bore', 'Virtual CNC Jig Bore') === '19.51 1.09 20.6 1.65',
        `jig bore ${rates('jig_bore', 'Virtual CNC Jig Bore')}`,
      );
    },
  );
  await check(
    "migration 1227 staged India's tool room beside the reference's where the reference's is staged, under keys of its own",
    async () => {
      type Staged = {
        key: string;
        source_region: string;
        raw: { rows: Record<string, unknown>[] };
      };
      const staged = (await (
        await api(
          '/machining_reference_data?source_version=eq.2026-Plastic&category=eq.lookup_table&key=like.digital_factory_*&select=key,source_region,raw&order=key',
          minter.forService(),
        )
      ).json()) as Staged[];
      if (staged.length === 0) return;
      must(
        staged.map((x) => `${x.key}:${x.source_region}`).join() ===
          'digital_factory_settings_india:India,digital_factory_settings_usa:USA,digital_factory_tool_materials_india:India,digital_factory_tool_materials_usa:USA',
        `the four tables ${JSON.stringify(staged.map((x) => [x.key, x.source_region]))}`,
      );
      const profile = (key: string) =>
        staged.find((x) => x.key === key)?.raw.rows.find((r) => r.name === 'Default');
      const india = profile('digital_factory_settings_india');
      const usa = profile('digital_factory_settings_usa');
      must(
        Number(india?.machiningRateUsdPerHr) === 8.0916 &&
          Number(india?.designRateUsdPerHr) === 6.4733 &&
          india?.markUpRate === usa?.markUpRate &&
          Number(usa?.machiningRateUsdPerHr) === 100.55,
        `the rates ${JSON.stringify({ india, usa }).slice(0, 400)}`,
      );
      const steel = (key: string, name: string) =>
        Number(
          staged.find((x) => x.key === key)?.raw.rows.find((r) => r.name === name)
            ?.materialCostUsdPerKg,
        );
      must(
        steel('digital_factory_tool_materials_india', 'AISI P20') === 1.942 &&
          steel('digital_factory_tool_materials_usa', 'AISI P20') === 1.86 &&
          steel('digital_factory_tool_materials_india', 'AISI 4140') ===
            steel('digital_factory_tool_materials_usa', 'AISI 4140'),
        'the steel prices',
      );
    },
  );
  await check(
    "migration 1225 rated India's Machining machines from Indian inputs for the default state (Maharashtra), in USD at the budget rate, and kept every state's figures",
    async () => {
      const classes = 'special_inspection,stock_prep_mill,4_axis_mill';
      const rows = (await (
        await api(
          `/mhr_records?process_group=eq.Machining&location=eq.India&machine_class=in.(${classes})&select=id,machine_class,machine_name,direct_overhead_rate,indirect_overhead_rate,mhr_usd_per_hour,usd_labor_rate_per_hr,mhr_source,specs`,
          minter.forService(),
        )
      ).json()) as {
        id: string;
        machine_class: string;
        machine_name: string;
        direct_overhead_rate: number | string;
        indirect_overhead_rate: number | string;
        mhr_usd_per_hour: number | string;
        usd_labor_rate_per_hr: number | string;
        mhr_source: string;
        specs: Record<string, unknown> | null;
      }[];
      const row = (cls: string, name: string) =>
        rows.find((x) => x.machine_class === cls && x.machine_name === name);
      const cmm = row('special_inspection', 'Default');
      must(
        !!cmm &&
          [cmm.direct_overhead_rate, cmm.indirect_overhead_rate, cmm.mhr_usd_per_hour]
            .map(Number)
            .join(' ') === '4.7622 0.5715 5.3337',
        `special inspection ${JSON.stringify(cmm)}`,
      );
      must(
        Number(cmm?.specs?.machine_price_local) === 3200000 &&
          Number(cmm?.specs?.machine_rate_local) === 500.99 &&
          cmm?.specs?.rate_currency === 'INR',
        `its rupee figures ${JSON.stringify(cmm?.specs)}`,
      );
      for (const [cls, name] of [
        ['special_inspection', 'Default'],
        ['stock_prep_mill', 'Stand-in Mill'],
        ['4_axis_mill', 'Stand-in 4 Axis Mill'],
      ] as const) {
        const r = row(cls, name);
        must(
          !!r &&
            r.mhr_source === 'calculated' &&
            r.specs?.rate_region === 'Maharashtra' &&
            String(r.specs?.rate_basis ?? '').startsWith(
              'Calculated from Indian inputs for Maharashtra',
            ),
          `${cls} basis ${JSON.stringify(r)}`,
        );
        must(
          Number(r?.direct_overhead_rate) > 0 &&
            Math.abs(
              Number(r?.direct_overhead_rate) +
                Number(r?.indirect_overhead_rate) -
                Number(r?.mhr_usd_per_hour),
            ) < 0.0001,
          `${cls} rate ${JSON.stringify(r)}`,
        );
      }
      const states = (await (
        await api(
          `/machine_region_rates?machine_id=eq.${cmm?.id}&select=region,machine_rate,currency&order=region`,
          minter.forService(),
        )
      ).json()) as { region: string; machine_rate: number | string; currency: string }[];
      must(
        states.length === 11 &&
          states.every((x) => x.currency === 'INR' && Number(x.machine_rate) > 450) &&
          Number(states.find((x) => x.region === 'Maharashtra')?.machine_rate) ===
            500.99 &&
          Number(states.find((x) => x.region === 'Punjab')?.machine_rate) < 500.99,
        `the machine in each region (Coimbatore since migration 1226), cheaper where power is ${JSON.stringify(states)}`,
      );
      const person = minter.forUser('11111111-1111-4111-8111-111111111111');
      const regions = (await (
        await api(
          '/cost_regions?select=location,region,name,state,cluster,is_default&location=eq.India',
          person,
        )
      ).json()) as { region: string; is_default: boolean }[];
      must(
        regions.length === 11 &&
          regions
            .filter((x) => x.is_default)
            .map((x) => x.region)
            .join() === 'Maharashtra',
        `the regions a person reads ${JSON.stringify(regions)}`,
      );
      const inputs = (await (
        await api(
          '/region_cost_inputs?select=region,currency,electricity_per_kwh,rent_per_m2_month,as_of&location=eq.India',
          person,
        )
      ).json()) as { region: string }[];
      must(inputs.length === 11, `the inputs a person reads ${JSON.stringify(inputs)}`);
      const inRegion = (await (
        await api(
          '/machine_region_rates?select=machine_id,region,currency,machine_price,direct_rate,indirect_rate,machine_rate,labour_rate,components,machine:mhr_records!inner(location,rate_fx:specs->>rate_fx)' +
            '&region=eq.Karnataka&machine.location=eq.India&order=machine_id.asc',
          person,
        )
      ).json()) as {
        machine_id: string;
        machine_rate: number | string;
        machine: { location: string; rate_fx: string | null };
      }[];
      const cmmThere = Array.isArray(inRegion)
        ? inRegion.find((x) => x.machine_id === cmm?.id)
        : undefined;
      must(
        !!cmmThere &&
          Number(cmmThere.machine_rate) > 450 &&
          cmmThere.machine.location === 'India' &&
          Number(cmmThere.machine.rate_fx) === 93.93,
        `one region's machines ${JSON.stringify(inRegion).slice(0, 400)}`,
      );
      const elsewhere = (await (
        await api(
          '/machine_region_rates?select=machine_id,machine:mhr_records!inner(location)&region=eq.Karnataka&machine.location=eq.USA',
          person,
        )
      ).json()) as unknown[];
      must(
        Array.isArray(elsewhere) && elsewhere.length === 0,
        `no other location's machines ${JSON.stringify(elsewhere).slice(0, 200)}`,
      );
    },
  );
  await check(
    "migration 1226 names India's regions by city, adds Coimbatore, and gives India an electricity price for melting and per-kilogram market ranges",
    async () => {
      const person = minter.forUser('11111111-1111-4111-8111-111111111111');
      const regions = (await (
        await api(
          '/cost_regions?select=region,name,is_default&location=eq.India&order=region',
          person,
        )
      ).json()) as { region: string; name: string; is_default: boolean }[];
      const nameOf = (region: string) => regions.find((x) => x.region === region)?.name;
      must(
        nameOf('Maharashtra') === 'Pune (Maharashtra)' &&
          nameOf('Coimbatore') === 'Coimbatore (Tamil Nadu)' &&
          nameOf('Karnataka') === 'Bengaluru (Karnataka)',
        `the regions by city ${JSON.stringify(regions)}`,
      );
      const labour = (await (
        await api(
          '/region_labour_rates?select=wage_grade,rate_per_hour&region=eq.Coimbatore&order=wage_grade',
          person,
        )
      ).json()) as { rate_per_hour: number | string }[];
      must(
        labour.length === 6 && Number(labour[5]?.rate_per_hour) === 103.37,
        `Coimbatore's labour ${JSON.stringify(labour)}`,
      );
      const power = (await (
        await api(
          '/location_electricity_prices?select=location,price_per_kwh,currency&location=eq.India',
          minter.forService(),
        )
      ).json()) as { price_per_kwh: number | string; currency: string }[];
      must(
        power.length === 1 &&
          Number(power[0]?.price_per_kwh) === 13.1 &&
          power[0]?.currency === 'INR',
        `India's electricity price ${JSON.stringify(power)}`,
      );
      const market = (await (
        await api(
          '/process_market_prices?select=process,material,price_kind&location=eq.India',
          person,
        )
      ).json()) as unknown[];
      must(
        Array.isArray(market) && market.length === 15,
        `the market ranges a person reads ${JSON.stringify(market).slice(0, 200)}`,
      );
      const groups = (await (
        await api(
          '/location_cost_parameters?select=rated_process_groups&location=eq.India',
          person,
        )
      ).json()) as { rated_process_groups: string[] }[];
      must(
        groups[0]?.rated_process_groups.slice(0, 5).join() ===
          'Machining,Stock Machining,Forging,Sand Casting,Die Casting',
        `the groups India rates ${JSON.stringify(groups)}`,
      );
    },
  );
  await check(
    "migration 1228 set India's rates to a small job shop: labour is the pay over 208 hours, machines work 5,040 hours",
    async () => {
      const person = minter.forUser('11111111-1111-4111-8111-111111111111');
      const params = (await (
        await api(
          '/location_cost_parameters?select=productive_hours,installation_pct,maintenance_pct&location=eq.India',
          person,
        )
      ).json()) as Record<string, number | string>[];
      must(
        Number(params[0]?.productive_hours) === 5040 &&
          Number(params[0]?.installation_pct) === 5 &&
          Number(params[0]?.maintenance_pct) === 3,
        `the parameters ${JSON.stringify(params)}`,
      );
      const labour = (await (
        await api(
          '/region_labour_rates?select=wage_grade,gross_per_month,burden_pct,productive_hours,rate_per_hour&region=eq.Maharashtra&order=wage_grade',
          person,
        )
      ).json()) as Record<string, number | string>[];
      must(
        labour.length === 6 &&
          labour.every(
            (l) =>
              Number(l.burden_pct) === 0 &&
              Number(l.productive_hours) === 2496 &&
              Math.abs(Number(l.rate_per_hour) - Number(l.gross_per_month) / 208) < 0.006,
          ),
        `Pune's labour is the pay over 208 hours ${JSON.stringify(labour)}`,
      );
      const grades = (await (
        await api(
          '/location_machine_class_economics?select=machine_class,labour_grade&location=eq.India&machine_class=in.(2_axis_lathe,3_axis_mill,4_axis_mill,5_axis_mill)&order=machine_class',
          person,
        )
      ).json()) as { machine_class: string; labour_grade: number | null }[];
      must(
        grades.map((g) => `${g.machine_class}:${String(g.labour_grade)}`).join() ===
          '2_axis_lathe:3,3_axis_mill:3,4_axis_mill:4,5_axis_mill:null',
        `the grade of the person at a class ${JSON.stringify(grades)}`,
      );
    },
  );

  await check(
    'migration 1229 rates Sheet Metal per region: the group is listed, the classes have their economics and the cutting classes their hourly ranges',
    async () => {
      const person = minter.forUser('11111111-1111-4111-8111-111111111111');
      const groups = (await (
        await api(
          '/location_cost_parameters?select=rated_process_groups&location=eq.India',
          person,
        )
      ).json()) as { rated_process_groups: string[] }[];
      must(
        groups[0]?.rated_process_groups.filter((g) => g === 'Sheet Metal').length === 1,
        `the groups India rates ${JSON.stringify(groups)}`,
      );
      const laser = (await (
        await api(
          '/location_machine_class_economics?select=price_typical,productive_hours,footprint_m2,running_kw_typical&location=eq.India&machine_class=eq.fiber_laser',
          person,
        )
      ).json()) as Record<string, number | string>[];
      must(
        Number(laser[0]?.price_typical) === 2700000 &&
          Number(laser[0]?.productive_hours) === 1250 &&
          Number(laser[0]?.footprint_m2) === 27 &&
          Number(laser[0]?.running_kw_typical) === 11,
        `the fiber laser's economics ${JSON.stringify(laser)}`,
      );
      const bands = (await (
        await api(
          '/machine_rate_market_bands?select=machine_class&location=eq.India&machine_class=in.(fiber_laser,co2_laser,turret_punch,waterjet,plasma_cut,laser_3d)&order=machine_class',
          person,
        )
      ).json()) as { machine_class: string }[];
      must(
        bands.map((b) => b.machine_class).join() ===
          'co2_laser,fiber_laser,plasma_cut,turret_punch,waterjet',
        `the hourly ranges ${JSON.stringify(bands)}`,
      );
    },
  );
  await check(
    'migration 1230 rates the moulding groups per region: the four groups are listed, the classes that span very different sizes are placed by price',
    async () => {
      const person = minter.forUser('11111111-1111-4111-8111-111111111111');
      const groups = (await (
        await api(
          '/location_cost_parameters?select=rated_process_groups&location=eq.India',
          person,
        )
      ).json()) as { rated_process_groups: string[] }[];
      const listed = groups[0]?.rated_process_groups ?? [];
      must(
        [
          'Plastic Molding',
          'Assembly Molding',
          'Assembly Plastic Molding',
          'Roto & Blow Molding',
        ].every((g) => listed.filter((l) => l === g).length === 1),
        `the groups India rates ${JSON.stringify(groups)}`,
      );
      const classes = (await (
        await api(
          '/location_machine_class_economics?select=machine_class,placement,price_typical,productive_hours,labour_grade&location=eq.India&machine_class=in.(injection_molding,compression_molding,3_axis_mill,reaction_injection_molding)&order=machine_class',
          person,
        )
      ).json()) as Record<string, number | string | null>[];
      must(
        classes.map((c) => `${String(c.machine_class)}:${String(c.placement)}`).join() ===
          '3_axis_mill:rank,compression_molding:price,injection_molding:price,reaction_injection_molding:rank',
        `how the classes are placed ${JSON.stringify(classes)}`,
      );
      const press = classes.find((c) => c.machine_class === 'injection_molding');
      must(
        Number(press?.price_typical) === 4800000 &&
          Number(press?.productive_hours) === 5600 &&
          Number(press?.labour_grade) === 1,
        `the injection press's economics ${JSON.stringify(press)}`,
      );
      const bands = (await (
        await api(
          '/machine_rate_market_bands?select=rate_low,rate_high&location=eq.India&machine_class=eq.injection_molding',
          person,
        )
      ).json()) as Record<string, number | string>[];
      must(
        bands.length === 1 &&
          Number(bands[0]?.rate_low) === 500 &&
          Number(bands[0]?.rate_high) === 1300,
        `what moulders ask for an hour ${JSON.stringify(bands)}`,
      );
    },
  );
  await check(
    'migration 1234 rates the casting groups per region: the two groups are listed, a class of the Casting group holds what the same equipment holds in Die Casting, the pouring furnaces are placed by price',
    async () => {
      const person = minter.forUser('11111111-1111-4111-8111-111111111111');
      const groups = (await (
        await api(
          '/location_cost_parameters?select=rated_process_groups&location=eq.India',
          person,
        )
      ).json()) as { rated_process_groups: string[] }[];
      const listed = groups[0]?.rated_process_groups ?? [];
      must(
        ['Casting', 'Casting Investment'].every(
          (g) => listed.filter((l) => l === g).length === 1,
        ),
        `the groups India rates ${JSON.stringify(groups)}`,
      );
      const classes = (await (
        await api(
          '/location_machine_class_economics?select=machine_class,placement,price_typical,consumables_per_hour,energy_in_rate&location=eq.India&machine_class=in.(casting_die_casting,die_casting_high_pressure_die_casting,casting_investment_metal_pouring,casting_investment_mold_burnout,casting_melting)&order=machine_class',
          person,
        )
      ).json()) as Record<string, number | string | boolean | null>[];
      must(
        classes.map((c) => String(c.machine_class)).join() ===
          'casting_die_casting,casting_investment_metal_pouring,casting_investment_mold_burnout,die_casting_high_pressure_die_casting',
        `the classes with economics ${JSON.stringify(classes)}`,
      );
      const one = (name: string) => classes.find((c) => c.machine_class === name);
      must(
        Number(one('casting_die_casting')?.price_typical) ===
          Number(one('die_casting_high_pressure_die_casting')?.price_typical),
        `one price for a die casting machine ${JSON.stringify(classes)}`,
      );
      must(
        one('casting_investment_metal_pouring')?.placement === 'price' &&
          one('casting_investment_metal_pouring')?.energy_in_rate === false,
        `the pouring furnaces ${JSON.stringify(one('casting_investment_metal_pouring'))}`,
      );
      must(
        Number(one('casting_investment_mold_burnout')?.consumables_per_hour) === 600 &&
          one('casting_investment_mold_burnout')?.energy_in_rate === true,
        `the burnout furnace's gas ${JSON.stringify(one('casting_investment_mold_burnout'))}`,
      );
    },
  );
  await check(
    'migration 1235 rates the bar and tube group per region: the group is listed, a plate roll holds what the sheet metal class holds, the billet heater has a range of consumables and no class seeded before has one',
    async () => {
      const person = minter.forUser('11111111-1111-4111-8111-111111111111');
      const groups = (await (
        await api(
          '/location_cost_parameters?select=rated_process_groups&location=eq.India',
          person,
        )
      ).json()) as { rated_process_groups: string[] }[];
      must(
        (groups[0]?.rated_process_groups ?? []).filter(
          (g) => g === 'Bar and Tube Fabrication',
        ).length === 1,
        `the groups India rates ${JSON.stringify(groups)}`,
      );
      const classes = (await (
        await api(
          '/location_machine_class_economics?select=machine_class,placement,price_typical,consumables_low,consumables_per_hour,consumables_high&location=eq.India&machine_class=in.(bar_tube_fab_3_roll_bending,roll_bending_3,bar_tube_fab_billet_preheat,bar_tube_fab_extrusion,bar_tube_fab_material_stock)&order=machine_class',
          person,
        )
      ).json()) as Record<string, number | string | null>[];
      must(
        classes.map((c) => String(c.machine_class)).join() ===
          'bar_tube_fab_3_roll_bending,bar_tube_fab_billet_preheat,bar_tube_fab_extrusion,roll_bending_3',
        `the classes with economics ${JSON.stringify(classes)}`,
      );
      const one = (name: string) => classes.find((c) => c.machine_class === name);
      must(
        Number(one('bar_tube_fab_3_roll_bending')?.price_typical) ===
          Number(one('roll_bending_3')?.price_typical),
        `one price for a plate roll ${JSON.stringify(classes)}`,
      );
      const heater = one('bar_tube_fab_billet_preheat');
      must(
        Number(heater?.consumables_low) === 400 &&
          Number(heater?.consumables_per_hour) === 1650 &&
          Number(heater?.consumables_high) === 5500,
        `the billet heater's gas ${JSON.stringify(heater)}`,
      );
      must(
        one('bar_tube_fab_extrusion')?.placement === 'price',
        `the presses are placed by price ${JSON.stringify(one('bar_tube_fab_extrusion'))}`,
      );
      const before = (await (
        await api(
          '/location_machine_class_economics?select=machine_class&location=eq.India&machine_class=in.(3_axis_mill,fiber_laser,injection_molding,sand_casting_cleaning)&or=(consumables_low.not.is.null,consumables_high.not.is.null)',
          person,
        )
      ).json()) as { machine_class: string }[];
      must(
        before.length === 0,
        `classes seeded before with a range of consumables ${JSON.stringify(before)}`,
      );
    },
  );
  await check(
    'migration 1236 rates the roll forming and hydroforming groups per region: the two groups are listed, a line press holds what the sheet metal press class holds, a hydroforming press is bought abroad',
    async () => {
      const person = minter.forUser('11111111-1111-4111-8111-111111111111');
      const groups = (await (
        await api(
          '/location_cost_parameters?select=rated_process_groups&location=eq.India',
          person,
        )
      ).json()) as { rated_process_groups: string[] }[];
      const listed = groups[0]?.rated_process_groups ?? [];
      must(
        ['Sheet Metal Roll Forming', 'Sheet Metal - Hydroforming'].every(
          (g) => listed.filter((l) => l === g).length === 1,
        ),
        `the groups India rates ${JSON.stringify(groups)}`,
      );
      const classes = (await (
        await api(
          '/location_machine_class_economics?select=machine_class,price_basis,price_typical,running_kw_typical&location=eq.India&machine_class=in.(sheet_roll_forming_punch_press,standard_press,sheet_roll_forming_roll_forming_mill,hydroform,sheet_roll_forming_coil_material_stock)&order=machine_class',
          person,
        )
      ).json()) as Record<string, number | string | null>[];
      must(
        classes.map((c) => String(c.machine_class)).join() ===
          'hydroform,sheet_roll_forming_punch_press,sheet_roll_forming_roll_forming_mill,standard_press',
        `the classes with economics ${JSON.stringify(classes)}`,
      );
      const one = (name: string) => classes.find((c) => c.machine_class === name);
      must(
        Number(one('sheet_roll_forming_punch_press')?.price_typical) ===
          Number(one('standard_press')?.price_typical),
        `one price for a press ${JSON.stringify(classes)}`,
      );
      must(
        one('hydroform')?.price_basis === 'imported' &&
          one('hydroform')?.price_typical === null,
        `the hydroforming press ${JSON.stringify(one('hydroform'))}`,
      );
      must(
        Number(one('sheet_roll_forming_roll_forming_mill')?.price_typical) === 3300000 &&
          Number(one('sheet_roll_forming_roll_forming_mill')?.running_kw_typical) === 13,
        `the mill ${JSON.stringify(one('sheet_roll_forming_roll_forming_mill'))}`,
      );
    },
  );
  await check(
    'migration 1237 rates the finishing, heat treatment and inspection equipment per region: the three groups are listed, equipment classes have economics, service rows and the CT scanner have none',
    async () => {
      const person = minter.forUser('11111111-1111-4111-8111-111111111111');
      const groups = (await (
        await api(
          '/location_cost_parameters?select=rated_process_groups&location=eq.India',
          person,
        )
      ).json()) as { rated_process_groups: string[] }[];
      const listed = groups[0]?.rated_process_groups ?? [];
      must(
        ['Surface Treatment', 'Heat Treatment', 'Other Secondary Processes'].every(
          (g) => listed.filter((l) => l === g).length === 1,
        ),
        `the groups India rates ${JSON.stringify(groups)}`,
      );
      const classes = (await (
        await api(
          '/location_machine_class_economics?select=machine_class,price_typical,consumables_low,consumables_per_hour,consumables_high&location=eq.India&machine_class=in.(surface_conveyor_oven_cure,surface_shot_blast,sand_casting_cleaning,cmm,heat_treat_age,surface_zinc_plating,heat_treat_carburize,ct_scan)&order=machine_class',
          person,
        )
      ).json()) as Record<string, number | string | null>[];
      must(
        classes.map((c) => String(c.machine_class)).join() ===
          'cmm,heat_treat_age,sand_casting_cleaning,surface_conveyor_oven_cure,surface_shot_blast',
        `the classes with economics ${JSON.stringify(classes)}`,
      );
      const one = (name: string) => classes.find((c) => c.machine_class === name);
      must(
        Number(one('surface_shot_blast')?.price_typical) ===
          Number(one('sand_casting_cleaning')?.price_typical),
        `one price for a hanger shot blast machine ${JSON.stringify(classes)}`,
      );
      const oven = one('surface_conveyor_oven_cure');
      must(
        Number(oven?.consumables_low) === 150 &&
          Number(oven?.consumables_per_hour) === 250 &&
          Number(oven?.consumables_high) === 450,
        `the cure oven's gas ${JSON.stringify(oven)}`,
      );
    },
  );
  await check(
    'migration 1239 rates the additive groups per region: the two groups are listed, the build machines are bought abroad, a hand station has no economics, the metal machine has its hourly range',
    async () => {
      const person = minter.forUser('11111111-1111-4111-8111-111111111111');
      const groups = (await (
        await api(
          '/location_cost_parameters?select=rated_process_groups&location=eq.India',
          person,
        )
      ).json()) as { rated_process_groups: string[] }[];
      const listed = groups[0]?.rated_process_groups ?? [];
      must(
        ['Additive Manufacturing', 'Rapid Prototyping'].every(
          (g) => listed.filter((l) => l === g).length === 1,
        ),
        `the groups India rates ${JSON.stringify(groups)}`,
      );
      const classes = (await (
        await api(
          '/location_machine_class_economics?select=machine_class,price_basis,price_typical,running_kw_typical,consumables_per_hour&location=eq.India&machine_class=in.(metal_sintering,printing,cleaning,breakoff)&order=machine_class',
          person,
        )
      ).json()) as Record<string, number | string | null>[];
      must(
        classes
          .map((c) => `${String(c.machine_class)}:${String(c.price_basis)}`)
          .join() === 'cleaning:local_make,metal_sintering:imported,printing:imported',
        `the classes with economics ${JSON.stringify(classes)}`,
      );
      const metal = classes.find((c) => c.machine_class === 'metal_sintering');
      must(
        Number(metal?.running_kw_typical) === 3.2 &&
          Number(metal?.consumables_per_hour) === 150 &&
          metal?.price_typical === null,
        `the metal machine ${JSON.stringify(metal)}`,
      );
      const bands = (await (
        await api(
          '/machine_rate_market_bands?select=rate_low,rate_high&location=eq.India&machine_class=eq.metal_sintering',
          person,
        )
      ).json()) as Record<string, number | string>[];
      must(
        bands.length === 1 &&
          Number(bands[0]?.rate_low) === 2500 &&
          Number(bands[0]?.rate_high) === 7100,
        `what an hour of metal printing is charged at ${JSON.stringify(bands)}`,
      );
    },
  );
  await check(
    'migration 1240 rates the assembly, composites and powder metal groups per region: the four groups are listed, a Part Assembly welding class holds what Assembly holds, grade 6 classes name grade 5, a hand station has no economics',
    async () => {
      const person = minter.forUser('11111111-1111-4111-8111-111111111111');
      const groups = (await (
        await api(
          '/location_cost_parameters?select=rated_process_groups&location=eq.India',
          person,
        )
      ).json()) as { rated_process_groups: string[] }[];
      const listed = groups[0]?.rated_process_groups ?? [];
      must(
        ['Assembly', 'Part Assembly', 'Composites', 'Powder Metal'].every(
          (g) => listed.filter((l) => l === g).length === 1,
        ),
        `the groups India rates ${JSON.stringify(groups)}`,
      );
      const classes = (await (
        await api(
          '/location_machine_class_economics?select=machine_class,price_basis,price_typical,labour_grade,placement,consumables_low,consumables_high&location=eq.India&machine_class=in.(manual_mig_welding,part_assembly_manual_mig_welding,automated_fiber_placement,autoclave_cure,powder_metal_furnace_sintering,cap_sealing)&order=machine_class',
          person,
        )
      ).json()) as Record<string, number | string | null>[];
      must(
        classes.map((c) => String(c.machine_class)).join() ===
          'autoclave_cure,automated_fiber_placement,manual_mig_welding,part_assembly_manual_mig_welding,powder_metal_furnace_sintering',
        `the classes with economics ${JSON.stringify(classes)}`,
      );
      const one = (name: string) => classes.find((c) => c.machine_class === name);
      must(
        Number(one('manual_mig_welding')?.price_typical) ===
          Number(one('part_assembly_manual_mig_welding')?.price_typical) &&
          Number(one('manual_mig_welding')?.labour_grade) === 5,
        `the MIG set under both groups ${JSON.stringify(classes)}`,
      );
      must(
        one('automated_fiber_placement')?.price_basis === 'imported' &&
          Number(one('automated_fiber_placement')?.labour_grade) === 5,
        `the fibre placement machine ${JSON.stringify(one('automated_fiber_placement'))}`,
      );
      must(
        one('autoclave_cure')?.placement === 'price',
        `the autoclaves are placed by price ${JSON.stringify(one('autoclave_cure'))}`,
      );
      must(
        Number(one('powder_metal_furnace_sintering')?.consumables_low) === 150 &&
          Number(one('powder_metal_furnace_sintering')?.consumables_high) === 450,
        `the sintering furnace's gas ${JSON.stringify(one('powder_metal_furnace_sintering'))}`,
      );
    },
  );
  await check(
    'migration 1241 rates PCB per region, the last group: PCB is listed, a machine sold in India is on its price, a production line is bought abroad, a station has no economics',
    async () => {
      const person = minter.forUser('11111111-1111-4111-8111-111111111111');
      const groups = (await (
        await api(
          '/location_cost_parameters?select=rated_process_groups&location=eq.India',
          person,
        )
      ).json()) as { rated_process_groups: string[] }[];
      must(
        (groups[0]?.rated_process_groups ?? []).filter((g) => g === 'PCB').length === 1,
        `the groups India rates ${JSON.stringify(groups)}`,
      );
      const classes = (await (
        await api(
          '/location_machine_class_economics?select=machine_class,price_basis,price_typical&location=eq.India&machine_class=in.(drill_circuit_holes,copper_plate_and_tin_coat,pcba_pick_and_place,material_stock,pcb_bench_operation)&order=machine_class',
          person,
        )
      ).json()) as Record<string, number | string | null>[];
      must(
        classes
          .map((c) => `${String(c.machine_class)}:${String(c.price_basis)}`)
          .join() ===
          'copper_plate_and_tin_coat:imported,drill_circuit_holes:local_make,pcba_pick_and_place:local_make',
        `the classes with economics ${JSON.stringify(classes)}`,
      );
      const one = (name: string) => classes.find((c) => c.machine_class === name);
      must(
        Number(one('drill_circuit_holes')?.price_typical) === 4000000 &&
          Number(one('pcba_pick_and_place')?.price_typical) === 6000000 &&
          one('copper_plate_and_tin_coat')?.price_typical === null,
        `the prices ${JSON.stringify(classes)}`,
      );
    },
  );
  await check(
    'migration 1181 seeded the vacuum casting machine, oven and bench in USA and India at their built rates and staged the 12 estimates, and 1182 bound the four operations',
    async () => {
      const rows = (await (
        await api(
          '/mhr_records?machine_class=like.vacuum_casting_*&select=location,machine_class,mhr_usd_per_hour,usd_labor_rate_per_hr,operators,specs',
          minter.forService(),
        )
      ).json()) as {
        location: string;
        machine_class: string;
        mhr_usd_per_hour: number | string;
        usd_labor_rate_per_hr: number | string;
        operators: number | string;
        specs: Record<string, unknown>;
      }[];
      const rate = (loc: string, cls: string) =>
        Number(
          rows.find((r) => r.location === loc && r.machine_class === cls)
            ?.mhr_usd_per_hour,
        );
      must(
        rows.length === 6,
        `rows ${JSON.stringify(rows.map((r) => [r.location, r.machine_class]))}`,
      );
      must(
        rate('USA', 'vacuum_casting_machine') === 14.4169 &&
          rate('India', 'vacuum_casting_machine') === 1.3011,
        `machine ${rate('USA', 'vacuum_casting_machine')} / ${rate('India', 'vacuum_casting_machine')}`,
      );
      must(
        rate('USA', 'vacuum_casting_oven') === 14.3191 &&
          rate('India', 'vacuum_casting_oven') === 0.923,
        `oven ${rate('USA', 'vacuum_casting_oven')} / ${rate('India', 'vacuum_casting_oven')}`,
      );
      must(
        rate('USA', 'vacuum_casting_bench') === 14.32 &&
          rate('India', 'vacuum_casting_bench') === 1.1,
        `bench ${rate('USA', 'vacuum_casting_bench')} / ${rate('India', 'vacuum_casting_bench')}`,
      );
      must(
        rows
          .filter((r) => r.specs?.price_basis === 'estimate')
          .map((r) => `${r.location} ${r.machine_class}`)
          .join() === 'USA vacuum_casting_machine',
        'the one estimated price',
      );
      const staged = (await (
        await api(
          '/machining_reference_data?source_version=eq.2026-VacuumCasting&category=eq.variable&select=key,value,raw',
          minter.forService(),
        )
      ).json()) as { key: string; value: string | null; raw: Record<string, unknown> }[];
      const estimates = staged.filter((r) => r.raw?.basis === 'estimate');
      must(
        estimates.length === 12 &&
          estimates.every(
            (r) => Number(r.value) > 0 && String(r.raw.howReached ?? '') !== '',
          ),
        `estimates ${JSON.stringify(estimates.map((r) => r.key))}`,
      );
      const catalog = (await (
        await api(
          '/process_calculator_mappings?process_group=eq.Plastic%20Molding&process_route=eq.Vacuum%20Casting&select=operation,calculator_name,machine_class,is_active',
          minter.forService(),
        )
      ).json()) as {
        operation: string;
        calculator_name: string | null;
        machine_class: string | null;
        is_active: boolean;
      }[];
      must(
        catalog.length === 4 &&
          catalog.every(
            (r) =>
              r.is_active &&
              r.machine_class?.startsWith('vacuum_casting_') &&
              r.calculator_name?.startsWith('Vacuum Casting - '),
          ),
        `catalog ${JSON.stringify(catalog)}`,
      );
    },
  );
  await check(
    "migration 1121 lets a signed-in user read the consumable prices (a waterjet's garnet), and not write them",
    async () => {
      const bob = minter.forUser('22222222-2222-4222-8222-222222222222');
      const rows = (await (
        await api(
          '/consumable_prices?consumable_type=eq.garnet_abrasive&select=location,price_per_unit',
          bob,
        )
      ).json()) as { location: string; price_per_unit: number | string }[];
      must(
        rows.length === 2 &&
          Number(rows.find((r) => r.location === 'India')?.price_per_unit) === 0.48,
        `rows ${JSON.stringify(rows)}`,
      );
      const write = await api('/consumable_prices', bob, {
        method: 'POST',
        body: JSON.stringify({
          consumable_type: 'garnet_abrasive',
          location: 'X',
          price_per_unit: 1,
        }),
      });
      must(
        write.status === 401 || write.status === 403,
        `a user's write answered HTTP ${write.status}`,
      );
    },
  );
  await check(
    'migration 1123 stated the two material prices entered in rupees and yuan in USD per kg, at the INR budget rate',
    async () => {
      const rows = (await (
        await api(
          '/raw_materials?name=in.(304,%22Generic%20Aluminum%2C%20ANSI%206101%22)&material_group=is.null&select=name,cost,cost_usa,cost_india,cost_china&order=name',
          minter.forService(),
        )
      ).json()) as Record<string, number | string | null>[];
      const n = (v: number | string | null | undefined) => (v == null ? null : Number(v));
      const [ss304, al6101] = rows;
      must(
        rows.length === 2 &&
          n(ss304?.cost_india) === 2.0228 &&
          n(ss304?.cost) === 3.4 &&
          n(al6101?.cost_india) === 3.1513 &&
          n(al6101?.cost_china) === 2.7,
        `rows ${JSON.stringify(rows)}`,
      );
    },
  );
  await check(
    'migration 1159 priced the tap from the machining workbook: Rs 100 at the INR budget rate, 300 parts, each with its source',
    async () => {
      const rows = (await (
        await api(
          '/calculator_fields?calculator_id=eq.fe42139c-5675-4a82-94d5-7f2d440ae9bf&field_name=in.(%22Tool%20Cost%22,%22Tool%20Life%22)&select=field_name,default_value,input_config&order=field_name',
          minter.forService(),
        )
      ).json()) as {
        field_name: string;
        default_value: string;
        input_config: { source?: string };
      }[];
      const [cost, life] = rows;
      must(
        rows.length === 2 &&
          cost?.default_value === '1.06' &&
          life?.default_value === '300' &&
          /Threading sheet C10/.test(cost?.input_config.source ?? '') &&
          /Threading sheet C11/.test(life?.input_config.source ?? ''),
        `rows ${JSON.stringify(rows)}`,
      );
    },
  );
  await check(
    "migration 1162 priced the counterbore's wear by the minutes it cuts: USD 6.00 for 15 min (memory/Machining), each default with its source, version 2",
    async () => {
      type Field = {
        field_name: string;
        default_value: string;
        unit: string | null;
        input_config: { source?: string };
      };
      const rows = (await (
        await api(
          '/calculator_fields?calculator_id=eq.edccd27a-c91c-479d-a440-d00053249a3a&select=field_name,default_value,unit,input_config&order=field_name',
          minter.forService(),
        )
      ).json()) as Field[];
      const by = (name: string) => rows.find((r) => r.field_name === name);
      const [calc] = (await (
        await api(
          '/calculators?id=eq.edccd27a-c91c-479d-a440-d00053249a3a&select=version',
          minter.forService(),
        )
      ).json()) as { version: number }[];
      must(
        by('Tool Cost')?.default_value === '6' &&
          by('Tool Life')?.default_value === '15' &&
          by('Tool Life')?.unit === 'min' &&
          by('Tool Cost per Part')?.default_value ===
            'IF({Tool Life} > 0, {Tool Cost} * {No of Uses} * {Machining Time Min} / {Tool Life}, 0)' &&
          /tblCounterboring/.test(by('Tool Cost')?.input_config.source ?? '') &&
          /Knurling sheet K4/.test(by('No of Uses')?.input_config.source ?? '') &&
          calc?.version === 2,
        `rows ${JSON.stringify(rows)} version ${JSON.stringify(calc)}`,
      );
    },
  );
  await check(
    'migration 1163 timed the visual inspection checks by the BasicMOST measure card, each row with its source',
    async () => {
      const rows = (await (
        await api(
          '/inspection_operation_defaults?method=eq.visual&select=feature,cycle_time_sec,equipment,source&order=feature',
          minter.forService(),
        )
      ).json()) as {
        feature: string;
        cycle_time_sec: number;
        equipment: string;
        source: string | null;
      }[];
      const sec = Object.fromEntries(
        rows.map((r) => [r.feature, Number(r.cycle_time_sec)]),
      );
      must(
        sec['hole'] === 5.76 &&
          sec['bend'] === 3.6 &&
          sec['thickness'] === 15.12 &&
          sec['dimension'] === 5.76 &&
          sec['thread'] === 8.64 &&
          sec['visual_base'] === 5 &&
          rows.every((r) => (r.source ?? '').length > 40) &&
          /M16, plug gauge/.test(rows.find((r) => r.feature === 'hole')?.source ?? ''),
        `rows ${JSON.stringify(rows)}`,
      );
    },
  );
  await check(
    'migration 1171 lets the backend queue, claim and finish a model preview through the data API, and nobody else',
    async () => {
      const rpc = (
        name: string,
        body: Record<string, unknown>,
        token = minter.forService(),
      ) => api(`/rpc/${name}`, token, { method: 'POST', body: JSON.stringify(body) });
      type Row = {
        source_path: string;
        kind: string;
        status: string;
        attempts: number;
        mesh_path: string | null;
      };
      const path = 'smoke/3d/1_part.step';
      const [queued] = (await (
        await rpc('request_model_preview', {
          p_path: path,
          p_organization_id: null,
          p_retry: false,
        })
      ).json()) as Row[];
      must(
        queued?.status === 'queued' && queued.kind === 'cad',
        `request ${JSON.stringify(queued)}`,
      );
      const [claimed] = (await (
        await rpc('claim_next_model_preview', { p_stale_seconds: 900, p_max_attempts: 3 })
      ).json()) as Row[];
      must(
        claimed?.source_path === path &&
          claimed.status === 'running' &&
          claimed.attempts === 1,
        `claim ${JSON.stringify(claimed)}`,
      );
      const finished = await (
        await rpc('finish_model_preview', {
          p_source_path: path,
          p_mesh_path: 'smoke/3d/1_part.stl',
          p_poster_path: null,
          p_thumbnail: null,
          p_triangles: 12,
        })
      ).json();
      must(finished === true, `finish ${JSON.stringify(finished)}`);
      const sync = await rpc('sync_model_previews', {});
      must(sync.ok && (await sync.json()) === 0, `sync HTTP ${sync.status}`);
      const bob = minter.forUser('22222222-2222-4222-8222-222222222222');
      const refused = await rpc('sync_model_previews', {}, bob);
      must(
        refused.status === 401 || refused.status === 403 || refused.status === 404,
        `a user's sweep answered HTTP ${refused.status}`,
      );
      const seen = (await (
        await api('/model_previews?select=source_path', bob)
      ).json()) as Row[];
      must(
        Array.isArray(seen) && seen.length === 0,
        `a user outside the organization saw ${JSON.stringify(seen)}`,
      );
      await api(
        `/model_previews?source_path=eq.${encodeURIComponent(path)}`,
        minter.forService(),
        { method: 'DELETE' },
      );
    },
  );
  await check(
    'migration 1278 gave the shared 3 kW fiber laser its aluminium and copper thickness limits',
    async () => {
      const rows = (await (
        await api(
          '/mhr_records?machine_class=eq.fiber_laser&select=power_kw,max_thickness_al_mm,max_thickness_cu_mm',
          minter.forService(),
        )
      ).json()) as Record<string, number | string | null>[];
      const laser = rows.at(0);
      must(
        rows.length === 1 &&
          Number(laser?.max_thickness_al_mm) === 12 &&
          Number(laser?.max_thickness_cu_mm) === 6,
        `rows ${JSON.stringify(rows)}`,
      );
    },
  );
  await check(
    'migration 1279 added EN AW-6101A at the Indian price of the 6101 row, with its four aliases',
    async () => {
      const rows = (await (
        await api(
          '/raw_materials?name=like.Generic%20Aluminum%2C%20ANSI%206101*&material_group=eq.Ferrous%20%26%20Non-Ferrous&select=id,name,price_family,cost_india&order=name',
          minter.forService(),
        )
      ).json()) as Record<string, string | number | null>[];
      const al6101 = rows.at(0);
      const al6101a = rows.at(1);
      const aliases = (await (
        await api(
          `/material_aliases?raw_material_id=eq.${String(al6101a?.id)}&select=alias&order=alias`,
          minter.forService(),
        )
      ).json()) as { alias: string }[];
      must(
        rows.length === 2 &&
          al6101a?.name === 'Generic Aluminum, ANSI 6101A' &&
          al6101a.price_family === 'al_6xxx' &&
          Number(al6101a.cost_india) > 0 &&
          Number(al6101a.cost_india) === Number(al6101?.cost_india) &&
          JSON.stringify(aliases.map((a) => a.alias)) ===
            JSON.stringify(['6101A', 'AA6101A', 'AL6101A', 'EN AW-6101A']),
        `rows ${JSON.stringify(rows)} aliases ${JSON.stringify(aliases)}`,
      );
    },
  );
  await check(
    'the data API refuses an anonymous request to a protected function',
    async () => {
      const res = await fetch(`${env.POSTGREST_URL}/rpc/link_identity`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          p_provider: 'auth0',
          p_sub: 'x',
          p_email: 'alice@example.com',
          p_email_verified: true,
          p_connection: 'company-sso',
          p_trusted_connections: ['company-sso'],
        }),
      });
      must(
        res.status === 401 || res.status === 403 || res.status === 404,
        `HTTP ${res.status}`,
      );
    },
  );
  await check(
    'files round-trip through the local bucket the script created',
    async () => {
      const store = new S3ObjectStore({
        bucket: env.S3_BUCKET as string,
        region: env.S3_REGION as string,
        endpoint: env.S3_ENDPOINT as string,
        accessKeyId: env.S3_ACCESS_KEY_ID as string,
        secretAccessKey: env.S3_SECRET_ACCESS_KEY as string,
        forcePathStyle: true,
      });
      await store.put('bom-files', 'smoke/a.step', Buffer.from([1, 2, 3, 255]), {
        upsert: true,
      });
      must(
        Buffer.compare(
          (await store.get('bom-files', 'smoke/a.step')) as Buffer,
          Buffer.from([1, 2, 3, 255]),
        ) === 0,
        'bytes differ',
      );
      await store.remove('bom-files', ['smoke/a.step']);
    },
  );
  process.exit(failed ? 1 : 0);
}
void main();
