import * as fs from 'fs';
import * as path from 'path';

import { LOCATION_INFO } from '../../modules/bom-items/costing/shared/core/default-rates.constants';
import { STOCK_FORMS } from '../../modules/raw-materials/dto/material-stock-price.dto';

const sql = fs.readFileSync(
  path.resolve(__dirname, '../../../migrations/1282_organization_material_prices.sql'),
  'utf8',
);

const quoted = (list: string) => [...list.matchAll(/'([^']+)'/g)].map((m) => m[1]);

describe('migration 1282 agrees with the costing constants', () => {
  it('a costing location is one of LOCATION_INFO', () => {
    const domain =
      /CREATE DOMAIN public\.costing_location AS text\s+CHECK \(VALUE IN \(([^)]*)\)\)/.exec(
        sql,
      );
    expect(quoted(domain?.[1] ?? '').sort()).toEqual(Object.keys(LOCATION_INFO).sort());
  });

  it('the shared price a location replaces is read from the column LOCATION_INFO names', () => {
    const columns = Object.fromEntries(
      [...sql.matchAll(/WHEN '([^']+)' THEN m\.(cost_\w+)/g)].map((m) => [m[1], m[2]]),
    );
    expect(columns).toEqual(
      Object.fromEntries(
        Object.entries(LOCATION_INFO).map(([location, info]) => [
          location,
          info.materialCol,
        ]),
      ),
    );
  });

  it('a stock form is one of STOCK_FORMS, in the table and in the function', () => {
    const found = [...sql.matchAll(/stock_form (?:NOT )?IN \(([^)]*)\)/g)].map((m) =>
      quoted(m[1]).sort(),
    );
    expect(found).toHaveLength(2);
    for (const forms of found) expect(forms).toEqual([...STOCK_FORMS].sort());
  });
});
