import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { BULK_BOM_ITEM_IDS_MAX, BulkBomItemIdsDto } from './bulk-bom-item-ids.dto';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const check = (body: unknown) => validate(plainToInstance(BulkBomItemIdsDto, body));

describe('BulkBomItemIdsDto', () => {
  it('accepts a list within the limit, an empty list and no list', async () => {
    expect(await check({ bomItemIds: [uuid(1), uuid(2)] })).toHaveLength(0);
    expect(await check({ bomItemIds: [] })).toHaveLength(0);
    expect(await check({})).toHaveLength(0);
  });
  it('refuses a list over the limit, and ids that are not UUIDs', async () => {
    const many = Array.from({ length: BULK_BOM_ITEM_IDS_MAX + 1 }, (_, i) => uuid(i));
    expect(await check({ bomItemIds: many })).not.toHaveLength(0);
    expect(await check({ bomItemIds: ['nope'] })).not.toHaveLength(0);
  });
});
