import 'reflect-metadata';
import {
  BadRequestException,
  ForbiddenException,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { BOMItemsService } from '../../../modules/bom-items/bom-items.service';
import {
  BOM_ITEM_REORDER_MAX,
  BOM_ITEM_THUMBNAIL_MAX,
  CreateBOMItemDto,
  QueryBOMItemsDto,
  ReorderBOMItemsDto,
  UpdateBOMItemThumbnailDto,
} from '../../../modules/bom-items/dto/bom-items.dto';
import type { DatabaseService } from '../../../common/database/database.service';
import type { MaterialResolutionService } from '../../../modules/bom-items/services/material-resolution.service';

interface Answer {
  data?: unknown;
  error?: { code?: string; message: string } | null;
  count?: number | null;
}
interface Call {
  table?: string;
  rpc?: string;
  args?: unknown;
  steps: [string, ...unknown[]][];
}

function service(answers: Answer[]) {
  const calls: Call[] = [];
  const chain = (call: Call) => {
    calls.push(call);
    const result = {
      data: null,
      error: null,
      count: null,
      ...(answers[calls.length - 1] ?? {}),
    };
    const c: Record<string, unknown> = {
      then: (resolve: (r: unknown) => unknown) => resolve(result),
    };
    for (const method of ['select', 'order', 'eq', 'or', 'range', 'in', 'update'])
      c[method] = (...args: unknown[]) => {
        call.steps.push([method, ...args]);
        return c;
      };
    return c;
  };
  const client = {
    from: (table: string) => chain({ table, steps: [] }),
    rpc: (rpc: string, args: unknown) => chain({ rpc, args, steps: [] }),
  };
  const db = { getUserClient: () => client } as unknown as DatabaseService;
  return { items: new BOMItemsService(db, {} as MaterialResolutionService), calls };
}

const ID_A = '11111111-1111-4111-8111-111111111111';
const ID_B = '22222222-2222-4222-8222-222222222222';
const errorsOf = async (dto: object) =>
  (await validate(dto, { whitelist: true })).map((e) => e.property);

describe('BOMItemsService.findAll', () => {
  const row = {
    id: ID_A,
    bom_id: ID_B,
    name: 'Housing',
    part_number: 'P-1',
    item_type: 'child_part',
    quantity: 1,
    annual_volume: 100,
  };

  it('reads the page and the count of everything that matches in one request, in an order that holds from page to page', async () => {
    const { items, calls } = service([{ data: [row], count: 41 }, { data: [] }]);
    const list = await items.findAll(ID_B, undefined, undefined, 3, 20);
    expect(list).toMatchObject({ total: 41, page: 3, limit: 20 });
    expect(list.items).toHaveLength(1);
    const listed = calls.filter((c) => c.table === 'bom_items');
    expect(listed).toHaveLength(1);
    expect(listed[0]!.steps).toEqual(
      expect.arrayContaining([
        ['select', expect.any(String), { count: 'exact' }],
        ['eq', 'bom_id', ID_B],
        ['order', 'created_at', { ascending: false }],
        ['order', 'id', { ascending: true }],
        ['range', 40, 59],
      ]),
    );
  });

  it('finds a part by its name, its part number or its description', async () => {
    const { items, calls } = service([{ data: [], count: 0 }]);
    await items.findAll(undefined, 'gearbox');
    const or = calls[0]!.steps.find(([method]) => method === 'or')![1] as string;
    for (const column of ['name', 'part_number', 'description'])
      expect(or).toContain(`${column}.ilike.`);
  });

  it('answers a page past the last one with no items and the true total, not an error', async () => {
    const { items } = service([
      { error: { code: 'PGRST103', message: 'Requested range not satisfiable' } },
      { count: 7 },
    ]);
    await expect(items.findAll(ID_B, undefined, undefined, 9, 50)).resolves.toMatchObject(
      { items: [], total: 7, page: 9, limit: 50 },
    );
  });

  it('fails when the items cannot be read', async () => {
    const { items } = service([
      { error: { code: '42501', message: 'permission denied' } },
    ]);
    await expect(items.findAll(ID_B)).rejects.toBeInstanceOf(
      InternalServerErrorException,
    );
  });
});

describe('BOMItemsService.updateSortOrder', () => {
  const order = [
    { id: ID_A, sortOrder: 0 },
    { id: ID_B, sortOrder: 1 },
  ];

  it('hands the order to reorder_bom_items as data and answers how many were placed', async () => {
    const { items, calls } = service([{ data: 2 }]);
    await expect(items.updateSortOrder(order)).resolves.toEqual({ updated: 2 });
    expect(calls).toEqual([
      {
        rpc: 'reorder_bom_items',
        args: {
          p_items: [
            { id: ID_A, sort_order: 0 },
            { id: ID_B, sort_order: 1 },
          ],
        },
        steps: [],
      },
    ]);
  });

  it.each([
    ['P0002', NotFoundException],
    ['22023', BadRequestException],
    ['42501', ForbiddenException],
    ['XX000', InternalServerErrorException],
    ['PGRST202', InternalServerErrorException],
  ])(
    'a refusal of the database (%s) is an error, never a quiet success',
    async (code, kind) => {
      const { items } = service([{ error: { code, message: 'refused' } }]);
      await expect(items.updateSortOrder(order)).rejects.toBeInstanceOf(kind);
    },
  );
});

describe('BOMItemsService.updateThumbnailUrl', () => {
  const picture = 'data:image/png;base64,iVBORw0KGgo=';

  it('saves the picture on the item', async () => {
    const { items, calls } = service([{ data: [{ id: ID_A }] }]);
    await expect(items.updateThumbnailUrl(ID_A, picture)).resolves.toEqual({ ok: true });
    expect(calls[0]!.steps).toEqual(
      expect.arrayContaining([
        ['update', expect.objectContaining({ thumbnail_url: picture })],
        ['eq', 'id', ID_A],
      ]),
    );
  });

  it("an item that is not there, or not the caller's to write, is not found", async () => {
    const { items } = service([{ data: [] }]);
    await expect(items.updateThumbnailUrl(ID_A, picture)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('a write the database refuses is an error, not "ok: false" under a 200', async () => {
    const { items } = service([{ error: { message: 'value too long' } }]);
    await expect(items.updateThumbnailUrl(ID_A, picture)).rejects.toBeInstanceOf(
      InternalServerErrorException,
    );
  });
});

describe('the request bodies', () => {
  const reorder = (items: unknown) => plainToInstance(ReorderBOMItemsDto, { items });

  it('a reorder takes ids and whole places from 0', async () => {
    expect(
      await errorsOf(
        reorder([
          { id: ID_A, sortOrder: 0 },
          { id: ID_B, sortOrder: 1 },
        ]),
      ),
    ).toEqual([]);
  });

  it.each([
    ['no list', undefined],
    ['an empty list', []],
    ['SQL in place of an id', [{ id: "x' OR '1'='1", sortOrder: 0 }]],
    ['SQL in place of a place', [{ id: ID_A, sortOrder: '0; DROP TABLE bom_items' }]],
    ['a negative place', [{ id: ID_A, sortOrder: -1 }]],
    ['a place that is not whole', [{ id: ID_A, sortOrder: 1.5 }]],
    [
      'an item listed twice',
      [
        { id: ID_A, sortOrder: 0 },
        { id: ID_A, sortOrder: 1 },
      ],
    ],
    [
      'more items than a page holds',
      Array.from({ length: BOM_ITEM_REORDER_MAX + 1 }, (_, i) => ({
        id: ID_A.replace(/^.{8}/, String(i).padStart(8, '0')),
        sortOrder: i,
      })),
    ],
    ['something that is not an item', ['x']],
  ])('a reorder with %s is refused', async (_what, items) => {
    expect(await errorsOf(reorder(items))).toEqual(['items']);
  });

  it('a thumbnail is a PNG, JPEG or WebP data URL of bounded size, and nothing else', async () => {
    const thumbnail = (thumbnailUrl: unknown) =>
      errorsOf(plainToInstance(UpdateBOMItemThumbnailDto, { thumbnailUrl }));
    expect(await thumbnail('data:image/png;base64,iVBORw0KGgo=')).toEqual([]);
    expect(await thumbnail('data:image/jpeg;base64,/9j/4AAQ')).toEqual([]);
    for (const bad of [
      undefined,
      42,
      '',
      'https://example.com/pixel.png',
      'javascript:alert(1)',
      'data:text/html;base64,PHNjcmlwdD4=',
      'data:image/svg+xml;base64,PHN2Zz4=',
      'data:image/png;base64,"><script>',
      `data:image/png;base64,${'A'.repeat(BOM_ITEM_THUMBNAIL_MAX)}`,
    ])
      expect(await thumbnail(bad)).toEqual(['thumbnailUrl']);
  });

  it('a list is asked with a bounded search, a whole page number and a bounded page size', async () => {
    const query = (q: object) => errorsOf(plainToInstance(QueryBOMItemsDto, q));
    expect(
      await query({ bomId: ID_A, search: 'gear', page: '2', limit: '1000' }),
    ).toEqual([]);
    expect(await query({ search: 'x'.repeat(201) })).toEqual(['search']);
    expect(await query({ limit: '1001' })).toEqual(['limit']);
    expect(await query({ limit: '0' })).toEqual(['limit']);
    expect(await query({ page: '1.5' })).toEqual(['page']);
    expect(await query({ page: '100001' })).toEqual(['page']);
    expect(await query({ bomId: "1' OR '1'='1" })).toEqual(['bomId']);
  });

  it('a text longer than its column is refused with the field named, not by the database', async () => {
    const create = (extra: object) =>
      errorsOf(
        plainToInstance(CreateBOMItemDto, {
          bomId: ID_A,
          name: 'Housing',
          itemType: 'child_part',
          quantity: 1,
          ...extra,
        }),
      );
    expect(await create({})).toEqual([]);
    expect(await create({ name: 'n'.repeat(256) })).toEqual(['name']);
    expect(await create({ partNumber: 'p'.repeat(101) })).toEqual(['partNumber']);
    expect(await create({ materialGrade: 'g'.repeat(101) })).toEqual(['materialGrade']);
    expect(await create({ unit: 'u'.repeat(51) })).toEqual(['unit']);
  });
});
