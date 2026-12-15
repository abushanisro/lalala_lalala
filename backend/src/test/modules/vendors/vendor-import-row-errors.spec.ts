import { VendorsService } from '../../../modules/vendors/vendors.service';
import { fakeClient } from '../../support/fake-db-client';

// A row the import could not save is reported to the person in a 200 answer: in plain words, with the database's own words in
// the log only (they name tables, columns and constraints).
const DB_WORDS = 'null value in column "supplier_code" of relation "vendors" violates not-null constraint';

function importing(handler: Parameters<typeof fakeClient>[0]) {
  const warnings: string[] = [];
  const logger = { log: () => undefined, warn: (m: string) => { warnings.push(m); }, error: () => undefined };
  const db = fakeClient(handler);
  const service = new (VendorsService as any)({ getClient: () => db.client }, logger) as VendorsService;
  const file = { originalname: 'v.csv', mimetype: 'text/csv', buffer: Buffer.from('S.No,Supplier Name\n1,Acme Castings\n') } as Express.Multer.File;
  return { run: () => service.importFromCsv(file, 'u', 't', 'org-1'), warnings };
}

describe('vendor import row errors', () => {
  it("a save the database refuses is reported in plain words; its words go to the log", async () => {
    const { run, warnings } = importing((call) => (call.op === 'insert' ? { data: null, error: { message: DB_WORDS } } : { data: null, error: null }));
    const result = await run();
    expect(result.failed).toBe(1);
    expect(result.errors).toEqual([{ row: 2, name: 'Acme Castings', error: 'Could not save "Acme Castings" just now.' }]);
    expect(JSON.stringify(result)).not.toMatch(/supplier_code|relation|constraint/);
    expect(warnings.join('\n')).toContain('supplier_code');
  });

  it('a duplicate check that fails is reported in plain words too', async () => {
    const { run, warnings } = importing(() => ({ data: null, error: { code: '42501', message: 'permission denied for table vendors' } }));
    const result = await run();
    expect(result.errors).toEqual([{ row: 2, name: 'Acme Castings', error: 'Could not check for an existing vendor just now.' }]);
    expect(JSON.stringify(result)).not.toMatch(/permission denied/);
    expect(warnings.join('\n')).toContain('permission denied for table vendors');
  });

  it('a duplicate name is still named as one', async () => {
    const { run } = importing((call) => (call.op === 'insert'
      ? { data: null, error: { message: 'duplicate key value violates unique constraint "vendors_name_key"' } } : { data: null, error: null }));
    expect((await run()).errors).toEqual([{ row: 2, name: 'Acme Castings', error: 'Vendor "Acme Castings" already exists.' }]);
  });
});
