// The operations a generated milling program states (cad-engine cam/catalog.py) are the machining catalog's own, for every mill the
// programs are costed on, and the backend takes exactly the names the planner can state.
import { readFileSync } from 'fs';
import { join } from 'path';

import { CAM_CATALOG_OPERATIONS } from '../../../../../modules/bom-items/costing/cam/cam-time';
import { readMachiningMemoryCsv } from '../machining/real-reference-tables';

// The reference operation catalog (memory/Machining/operations_full__operations.csv): "5 Axis Mill:Rough Milling//PocketV2".
const CATALOG = readMachiningMemoryCsv('operations_full__operations.csv').map((r) => r['processName'] ?? '');
const operationsOf = (machine: string): Set<string> => new Set(
  CATALOG.filter((name) => name.startsWith(`${machine}:`)).map((name) => name.slice(machine.length + 1).split('//')[0] ?? ''),
);

// The planner's own list, read from its source: NAME = "Catalog Name" lines, and the names MILL_OPERATIONS holds.
const ENGINE = readFileSync(join(__dirname, '../../../../../../../cad-engine/cam/catalog.py'), 'utf8');
const NAMED = new Map([...ENGINE.matchAll(/^([A-Z_]+) = "([^"]+)"/gm)].map((m) => [m[1] ?? '', m[2] ?? '']));
const LISTED = (/MILL_OPERATIONS[^=]*=\s*\(([^)]*)\)/.exec(ENGINE)?.[1] ?? '').split(',').map((s) => s.trim()).filter(Boolean);

describe('the catalog operations a generated milling program states', () => {
  it.each(['3 Axis Mill', '4 Axis Mill', '5 Axis Mill'])('each is an operation the catalog lists under a %s', (machine) => {
    const listed = operationsOf(machine);
    expect(listed.size).toBeGreaterThan(20);
    expect(CAM_CATALOG_OPERATIONS.filter((operation) => !listed.has(operation))).toEqual([]);
  });

  it('are the planner\'s own list, name for name: one it states and the backend does not take would be costed under no line', () => {
    expect(LISTED.length).toBeGreaterThan(0);
    expect(LISTED.map((constant) => NAMED.get(constant))).toEqual([...CAM_CATALOG_OPERATIONS]);
    // Every name the planner defines is in its list: none can be stated that the list leaves out.
    expect([...NAMED.keys()].sort()).toEqual([...LISTED].sort());
  });
});
