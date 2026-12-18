import {
  BadGatewayException,
  NotFoundException,
  ServiceUnavailableException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';

import {
  DRAWING_READER,
  MAX_PACK_DRAWINGS_READ,
  PackDrawingReadingsService,
} from './pack-drawing-readings.service';
import { AiBudgetExceededException } from '../../common/ai/ai-budget.service';
import { DRAWING_READER_VERSION } from '../drawing-readings/drawing-reading';
import { DRAWING_READING_MODEL } from '../drawing-readings/drawing-readings.service';

import type { CadUploadDrawingRow } from './pack-drawings.service';

const caller = { userId: 'user-1', organizationId: 'org-1', accessToken: 'their-token' };
const reading = (material: string) => ({
  isDrawing: true,
  material,
  weightG: 39,
  finish: 'VDI 27',
  notes: [],
  unsure: [],
});
const row = (over: Partial<CadUploadDrawingRow>): CadUploadDrawingRow => ({
  id: 'd1',
  upload_id: 'up-1',
  organization_id: 'org-1',
  path: 'Pack/cover.pdf',
  sha256: 'a'.repeat(64),
  size_bytes: 100,
  storage_path: 'u/p/2d/cover.pdf',
  paired_by: 'same_name',
  paired_file: 'Pack/cover.step',
  paired_definition: '0:1',
  paired_name: 'cover',
  reason: null,
  bom_item_id: 'item-1',
  created_at: '',
  earlier_readings: [],
  reading: null,
  reader: null,
  read_at: null,
  read_by: null,
  read_error: null,
  ...over,
});

function world(
  rows: CadUploadDrawingRow[],
  options: {
    before?: Record<string, unknown>;
    read?: (name: string) => unknown;
    missing?: string[];
  } = {},
) {
  const table = rows.map((r) => ({ ...r }));
  const uploads = {
    get: jest.fn((id: string, _token: string) =>
      id === 'up-1'
        ? Promise.resolve({ id, organization_id: 'org-1' })
        : Promise.reject(new NotFoundException(`Upload ${id} not found`)),
    ),
    drawings: jest.fn((_id: string, _token: string) =>
      Promise.resolve(table.map((r) => ({ ...r }))),
    ),
  };
  const drawings = {
    readBefore: jest.fn((_org: string, sha256: string, _reader: string) =>
      Promise.resolve(options.before?.[sha256] ?? null),
    ),
    keepReading: jest.fn(
      (
        id: string,
        kept: { reading: unknown; reader: string; readBy: string } | { error: string },
      ) => {
        const at = table.findIndex((r) => r.id === id);
        if (at < 0) return Promise.reject(new Error(`no drawing ${id}`));
        const was = table[at];
        table[at] =
          'reading' in kept
            ? {
                ...was,
                reading: kept.reading,
                reader: kept.reader,
                read_by: kept.readBy,
                read_at: 'now',
                read_error: null,
              }
            : { ...was, reading: null, reader: null, read_error: kept.error };
        return Promise.resolve();
      },
    ),
  };
  const reader = {
    read: jest.fn(
      async (file: { buffer: Buffer; originalname: string }, _caller: unknown) => ({
        fileName: file.originalname,
        model: DRAWING_READING_MODEL,
        reading: options.read
          ? await Promise.resolve(options.read(file.originalname))
          : reading(`material of ${file.originalname}`),
      }),
    ),
  };
  const objects = {
    get: jest.fn((_bucket: string, path: string) =>
      Promise.resolve(
        options.missing?.includes(path) ? null : Buffer.from(`bytes of ${path}`),
      ),
    ),
  };
  const service = new PackDrawingReadingsService(
    uploads as never,
    drawings as never,
    reader as never,
    objects as never,
  );
  return { service, table, uploads, drawings, reader, objects };
}

describe("PackDrawingReadingsService: a pack's drawings read for the person who dropped it", () => {
  it('names its reader by the model and the version of its answer form', () => {
    expect(DRAWING_READER).toBe(`${DRAWING_READING_MODEL}:${DRAWING_READER_VERSION}`);
  });

  it('reads each drawing kept with a part once, as the person, from its stored copy, and keeps the reading with its reader', async () => {
    const { service, table, reader, objects, uploads } = world([
      row({ id: 'd1', path: 'Pack/cover.pdf', storage_path: 'u/p/2d/cover.pdf' }),
      row({
        id: 'd2',
        path: 'Pack/lid.pdf',
        sha256: 'b'.repeat(64),
        storage_path: 'cad-uploads/org-1/up-1/drawings/lid.pdf',
        bom_item_id: null,
      }),
      row({
        id: 'd3',
        path: 'Pack/photo.jpg',
        sha256: 'c'.repeat(64),
        storage_path: null,
        paired_by: null,
        reason: 'no part or model file of the pack shares its name',
      }),
      row({
        id: 'd4',
        path: 'Pack/locked.pdf',
        sha256: null,
        storage_path: null,
        paired_by: null,
        reason: 'it is encrypted, so it was not read',
      }),
    ]);
    const read = await service.read('up-1', caller);
    expect(uploads.get).toHaveBeenCalledWith('up-1', 'their-token');
    expect(
      reader.read.mock.calls.map(([file, who]) => [
        file.originalname,
        file.buffer.toString(),
        who,
      ]),
    ).toEqual([
      ['cover.pdf', 'bytes of u/p/2d/cover.pdf', caller],
      ['lid.pdf', 'bytes of cad-uploads/org-1/up-1/drawings/lid.pdf', caller],
    ]);
    expect(objects.get).toHaveBeenCalledTimes(2);
    expect(
      table.map((r) => [
        r.id,
        r.reader,
        (r.reading as { material?: string } | null)?.material ?? null,
        r.read_by,
      ]),
    ).toEqual([
      ['d1', DRAWING_READER, 'material of cover.pdf', 'user-1'],
      ['d2', DRAWING_READER, 'material of lid.pdf', 'user-1'],
      ['d3', null, null, null],
      ['d4', null, null, null],
    ]);
    expect(read.note).toBeNull();
    expect(read.drawings.map((d) => d.id)).toEqual(['d1', 'd2', 'd3', 'd4']);
  });

  it('does not read a drawing twice: one read by this reader is left, and one of another reader is read again', async () => {
    const { service, reader } = world([
      row({
        id: 'd1',
        reading: reading('PC'),
        reader: DRAWING_READER,
        read_at: 'earlier',
      }),
      row({
        id: 'd2',
        path: 'Pack/lid.pdf',
        sha256: 'b'.repeat(64),
        reading: { isDrawing: true },
        reader: `${DRAWING_READING_MODEL}:1`,
        read_at: 'earlier',
      }),
    ]);
    await service.read('up-1', caller);
    expect(reader.read.mock.calls.map(([file]) => file.originalname)).toEqual([
      'lid.pdf',
    ]);
    await service.read('up-1', caller);
    expect(reader.read).toHaveBeenCalledTimes(1);
  });

  it('takes the reading of the same file made before for the organization, without reading it or opening its copy', async () => {
    const earlier = reading('POLY CARBONATE (PC 2805)');
    const { service, table, reader, objects, drawings } = world([row({ id: 'd1' })], {
      before: { ['a'.repeat(64)]: earlier },
    });
    await service.read('up-1', caller);
    expect(drawings.readBefore).toHaveBeenCalledWith(
      'org-1',
      'a'.repeat(64),
      DRAWING_READER,
    );
    expect(reader.read).not.toHaveBeenCalled();
    expect(objects.get).not.toHaveBeenCalled();
    expect(table[0]).toMatchObject({
      reading: earlier,
      reader: DRAWING_READER,
      read_by: 'user-1',
    });
  });

  it('stops when the AI budget is used up or AI is off, says so, keeps nothing of what it did not read, and still takes an earlier reading', async () => {
    for (const refusal of [
      new AiBudgetExceededException('month'),
      new ServiceUnavailableException('AI is switched off.'),
    ]) {
      let asked = 0;
      const { service, table, reader } = world(
        [
          row({ id: 'd1' }),
          row({ id: 'd2', path: 'Pack/lid.pdf', sha256: 'b'.repeat(64) }),
          row({ id: 'd3', path: 'Pack/tray.pdf', sha256: 'c'.repeat(64) }),
          row({ id: 'd4', path: 'Pack/zz.pdf', sha256: 'd'.repeat(64) }),
        ],
        {
          read: (name) => {
            if (++asked >= 2) throw refusal;
            return reading(`material of ${name}`);
          },
          before: { ['d'.repeat(64)]: reading('read last month') },
        },
      );
      const read = await service.read('up-1', caller);
      expect(reader.read).toHaveBeenCalledTimes(2);
      expect(table.map((r) => [r.id, r.reading !== null, r.read_error])).toEqual([
        ['d1', true, null],
        ['d2', false, null],
        ['d3', false, null],
        ['d4', true, null],
      ]);
      expect(read.note).toBe(`Not every drawing was read: ${refusal.message}`);
    }
  });

  it('keeps why a drawing could not be read on its row, and reads the others', async () => {
    const { service, table } = world(
      [
        row({ id: 'd1', path: 'Pack/a.pdf' }),
        row({ id: 'd2', path: 'Pack/b.pdf', sha256: 'b'.repeat(64) }),
        row({ id: 'd3', path: 'Pack/c.pdf', sha256: 'c'.repeat(64) }),
        row({
          id: 'd4',
          path: 'Pack/d.pdf',
          sha256: 'd'.repeat(64),
          storage_path: 'gone/d.pdf',
        }),
        row({ id: 'd5', path: 'Pack/e.pdf', sha256: 'e'.repeat(64) }),
      ],
      {
        read: (name) => {
          if (name === 'a.pdf')
            throw new UnsupportedMediaTypeException({
              code: 'not_a_drawing_file',
              message: 'A drawing is a PNG, JPEG, WebP or GIF image, or a PDF.',
            });
          if (name === 'b.pdf')
            throw new BadGatewayException('The AI service declined to read this file.');
          if (name === 'c.pdf') throw new Error('socket hang up at 10.0.0.5');
          return reading('ABS');
        },
        missing: ['gone/d.pdf'],
      },
    );
    const read = await service.read('up-1', caller);
    expect(table.map((r) => [r.id, r.read_error])).toEqual([
      ['d1', 'A drawing is a PNG, JPEG, WebP or GIF image, or a PDF.'],
      ['d2', 'The AI service declined to read this file.'],
      ['d3', 'This drawing could not be read just now.'],
      ['d4', 'Its stored copy was not found, so it was not read.'],
      ['d5', null],
    ]);
    expect(table[4]?.reading).toMatchObject({ material: 'ABS' });
    expect(read.note).toBeNull();
  });

  it(`reads at most ${MAX_PACK_DRAWINGS_READ} drawings of a pack, the first by their order, and says how many the pack holds`, async () => {
    const many = Array.from({ length: MAX_PACK_DRAWINGS_READ + 3 }, (_, n) =>
      row({
        id: `d${n}`,
        path: `Pack/p${String(n).padStart(2, '0')}.pdf`,
        sha256: String(n).padStart(64, '0'),
      }),
    );
    const { service, reader, table } = world(many);
    const read = await service.read('up-1', caller);
    expect(reader.read).toHaveBeenCalledTimes(MAX_PACK_DRAWINGS_READ);
    expect(table.filter((r) => r.reading !== null)).toHaveLength(MAX_PACK_DRAWINGS_READ);
    expect(read.note).toBe(
      `The pack holds ${MAX_PACK_DRAWINGS_READ + 3} drawings kept with parts; the first ${MAX_PACK_DRAWINGS_READ} were read.`,
    );
  });

  it('reads a pack once when it is asked for twice at the same moment', async () => {
    const { service, reader } = world([
      row({ id: 'd1' }),
      row({ id: 'd2', path: 'Pack/lid.pdf', sha256: 'b'.repeat(64) }),
    ]);
    const [first, second] = await Promise.all([
      service.read('up-1', caller),
      service.read('up-1', caller),
    ]);
    expect(reader.read).toHaveBeenCalledTimes(2);
    expect(second).toBe(first);
  });

  it('reads nothing of an upload the person cannot see', async () => {
    const { service, reader, drawings } = world([row({ id: 'd1' })]);
    await expect(
      service.read('up-of-another-organization', caller),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(reader.read).not.toHaveBeenCalled();
    expect(drawings.keepReading).not.toHaveBeenCalled();
    await expect(service.read('up-1', caller)).resolves.toMatchObject({ note: null });
  });
});

describe('PackDrawingReadingsService: many drawings', () => {
  it('reads as many at once as the person may run AI requests, never more, and starts none after the AI budget stops it', async () => {
    let running = 0,
      most = 0,
      asked = 0;
    const rows = Array.from({ length: 12 }, (_, i) =>
      row({
        id: `d${i}`,
        path: `Pack/p${String(i).padStart(2, '0')}.pdf`,
        sha256: String(i % 10)
          .repeat(64)
          .slice(0, 64),
      }),
    );
    const { service, reader } = world(rows, {
      read: async (name) => {
        asked++;
        running++;
        most = Math.max(most, running);
        await new Promise<void>((r) => setTimeout(r, 5));
        running--;
        if (asked === 6) throw new AiBudgetExceededException('month');
        return reading(`material of ${name}`);
      },
    });
    await service.read('up-1', caller);
    expect(most).toBe(2);
    expect(reader.read.mock.calls.length).toBeLessThanOrEqual(6 + 1);
    expect(reader.read.mock.calls.length).toBeLessThan(12);
  });
});
