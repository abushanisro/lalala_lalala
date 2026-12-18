import { CadUploadsController } from './cad-uploads.controller';
import { PackDrawingsService } from './pack-drawings.service';

import type { CadUploadRow } from './cad-upload.types';
import type { CadUploadDrawingRow } from './pack-drawings.service';

const upload: CadUploadRow = {
  id: 'up-1',
  organization_id: 'org-1',
  created_by: 'user-1',
  bom_id: 'bom-1',
  held: false,
  approved_at: null,
  project_id: 'proj-1',
  file_name: 'pack.zip',
  sha256: 'h',
  size_bytes: 10,
  storage_path: 'cad-uploads/org-1/h.zip',
  status: 'done',
  attempts: 1,
  materialize_attempts: 0,
  error_code: null,
  error_detail: null,
  result: { skipped: [] },
  created_item_ids: ['item-1'],
  created_at: '2026-12-01',
  started_at: null,
  finished_at: null,
  source_deleted_at: null,
};
const drawing = (over: Partial<CadUploadDrawingRow>): CadUploadDrawingRow => ({
  id: 'd1',
  upload_id: 'up-1',
  organization_id: 'org-1',
  path: 'Pack/cover.pdf',
  sha256: 'a'.repeat(64),
  size_bytes: 1200,
  storage_path: 'u/p/2d/cover.pdf',
  paired_by: 'same_name',
  paired_file: 'Pack/cover.step',
  paired_definition: '0:2',
  paired_name: 'Cover with inserts',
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
const READING = {
  isDrawing: true,
  partName: 'FRONT COVER',
  partNumber: '805-01-00303',
  revision: '1',
  material: 'POLY CARBONET(UL94 V0 CERTIFIED)',
  units: 'mm',
  quantity: null,
  process: { family: 'plastic_molding', reason: 'Draft and ejector marks are noted.' },
  shape: { kind: 'block', lengthMm: 126, widthMm: 95, heightMm: 31 },
  holes: [],
  tightestToleranceMm: 0.15,
  surfaceFinishRaUm: null,
  weightG: 39,
  finish: 'VDI 27',
  notes: ['12 INSERTS FLUSH WITHIN 0.15'],
  unsure: [],
};

function controller(rows: CadUploadDrawingRow[], note: string | null = null) {
  const uploads = {
    get: jest.fn(() => Promise.resolve(upload)),
    drawings: jest.fn(() => Promise.resolve(rows)),
  };
  const readings = {
    read: jest.fn((_id: string, _caller: unknown) =>
      Promise.resolve({ drawings: rows, note }),
    ),
  };
  return {
    api: new CadUploadsController(uploads as never, readings as never),
    uploads,
    readings,
  };
}

describe("CadUploadsController: a pack's drawings in what an upload answers", () => {
  it('tells each drawing with the part it is of, what it states once it was read, and why it has no reading', async () => {
    const { api } = controller([
      drawing({ reading: READING, reader: 'claude-opus-5-5:2', read_at: 'now' }),
      drawing({
        id: 'd2',
        path: 'Pack/lid.pdf',
        paired_definition: '1:1',
        paired_name: 'lid',
        read_error: 'The AI service declined to read this file.',
      }),
      drawing({
        id: 'd3',
        path: 'Pack/photo.jpg',
        storage_path: null,
        paired_by: null,
        paired_definition: null,
        paired_name: null,
        bom_item_id: null,
        reason: 'no part or model file of the pack shares its name',
      }),
    ]);
    const answered = await api.get('up-1', 'token');
    expect(answered.drawings).toEqual([
      {
        path: 'Pack/cover.pdf',
        sizeBytes: 1200,
        attached: true,
        pairedWith: 'Cover with inserts',
        pairedBy: 'same_name',
        partKey: '0:2',
        bomItemId: 'item-1',
        reason: null,
        states: {
          partName: 'FRONT COVER',
          material: 'POLY CARBONET(UL94 V0 CERTIFIED)',
          finish: 'VDI 27',
          weightG: 39,
          process: 'plastic_molding: Draft and ejector marks are noted.',
          notes: ['12 INSERTS FLUSH WITHIN 0.15'],
          unsure: [],
        },
        readError: null,
      },
      {
        path: 'Pack/lid.pdf',
        sizeBytes: 1200,
        attached: true,
        pairedWith: 'lid',
        pairedBy: 'same_name',
        partKey: '1:1',
        bomItemId: 'item-1',
        reason: null,
        states: null,
        readError: 'The AI service declined to read this file.',
      },
      {
        path: 'Pack/photo.jpg',
        sizeBytes: 1200,
        attached: false,
        pairedWith: null,
        pairedBy: null,
        partKey: null,
        bomItemId: null,
        reason: 'no part or model file of the pack shares its name',
        states: null,
        readError: null,
      },
    ]);
    expect(JSON.stringify(answered.drawings)).not.toMatch(/lengthMm|805-01-00303/);
  });

  it('answers a row written before readings were kept (no reading columns at all) as not read', async () => {
    const {
      reading: _reading,
      reader: _reader,
      read_at: _at,
      read_by: _by,
      read_error: _error,
      ...older
    } = drawing({});
    const { api } = controller([older as CadUploadDrawingRow]);
    expect((await api.get('up-1', 'token')).drawings[0]).toMatchObject({
      states: null,
      readError: null,
    });
  });

  it("has a pack's drawings read for the person who asks, with their own token and what the AI is spent on, and answers every drawing with the note", async () => {
    const rows = [
      drawing({ reading: READING, reader: 'claude-opus-5-5:2', read_at: 'now' }),
    ];
    const { api, readings } = controller(
      rows,
      "Not every drawing was read: This month's AI budget is used up.",
    );
    const answered = await api.readDrawings(
      'up-1',
      { id: 'user-1' },
      'their-token',
      'org-1',
      { chatId: 'chat-1' },
    );
    expect(readings.read).toHaveBeenCalledWith('up-1', {
      userId: 'user-1',
      organizationId: 'org-1',
      accessToken: 'their-token',
      spentOn: { chatId: 'chat-1' },
    });
    expect(answered.note).toBe(
      "Not every drawing was read: This month's AI budget is used up.",
    );
    expect(answered.drawings.map((d) => [d.path, d.states?.material])).toEqual([
      ['Pack/cover.pdf', 'POLY CARBONET(UL94 V0 CERTIFIED)'],
    ]);
  });
});

describe('PackDrawingsService: a reading kept on its drawing, and found again for the same file', () => {
  function service(found: unknown[] = [], held?: Record<string, unknown>) {
    const asked: unknown[][] = [];
    const patched: { id: string; patch: Record<string, unknown> }[] = [];
    const select = {
      eq: (...a: unknown[]) => {
        asked.push(['eq', ...a]);
        return select;
      },
      not: (...a: unknown[]) => {
        asked.push(['not', ...a]);
        return select;
      },
      order: (...a: unknown[]) => {
        asked.push(['order', ...a]);
        return select;
      },
      limit: (n: number) => {
        asked.push(['limit', n]);
        return Promise.resolve({ data: found, error: null });
      },
      maybeSingle: () => Promise.resolve({ data: held ?? null, error: null }),
    };
    const admin = {
      from: (table: string) => ({
        select: (columns: string) => {
          asked.push(['select', table, columns]);
          return select;
        },
        update: (patch: Record<string, unknown>) => ({
          eq: (_c: string, id: string) => {
            patched.push({ id, patch });
            return Promise.resolve({ error: null });
          },
        }),
      }),
    };
    return {
      drawings: new PackDrawingsService(
        { getPrivilegedClient: () => admin } as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      ),
      asked,
      patched,
    };
  }

  it('finds the latest reading of the same file by the same organization and reader, or none', async () => {
    const { drawings, asked } = service([{ reading: { material: 'PC' } }]);
    await expect(
      drawings.readBefore('org-1', 'a'.repeat(64), 'claude-opus-5-5:2'),
    ).resolves.toEqual({ material: 'PC' });
    expect(asked).toEqual([
      ['select', 'cad_upload_drawings', 'reading'],
      ['eq', 'organization_id', 'org-1'],
      ['eq', 'sha256', 'a'.repeat(64)],
      ['eq', 'reader', 'claude-opus-5-5:2'],
      ['not', 'reading', 'is', null],
      ['order', 'read_at', { ascending: false }],
      ['limit', 1],
    ]);
    await expect(
      service([]).drawings.readBefore('org-1', 'b'.repeat(64), 'claude-opus-5-5:2'),
    ).resolves.toBeNull();
  });

  it('a reading of another reader that the row holds is kept beside the new one, and a reading that failed leaves it in use', async () => {
    const v2 = {
      reading: { material: 'PC' },
      reader: 'claude-opus-5-5:2',
      read_at: '2026-12-01T00:00:00.000Z',
      read_by: 'user-1',
    };
    const again = service([], { ...v2, earlier_readings: [] });
    await again.drawings.keepReading('d1', {
      reading: { material: 'PC', tolerances: [] },
      reader: 'claude-opus-5-5:3',
      readBy: 'user-2',
    });
    expect(again.patched[0]?.patch).toMatchObject({
      reading: { material: 'PC', tolerances: [] },
      reader: 'claude-opus-5-5:3',
      read_by: 'user-2',
      earlier_readings: [v2],
    });
    const v3 = {
      reading: { material: 'PC', tolerances: [] },
      reader: 'claude-opus-5-5:3',
      read_at: '2026-12-03T00:00:00.000Z',
      read_by: 'user-2',
    };
    const third = service([], { ...v3, earlier_readings: [v2] });
    await third.drawings.keepReading('d1', {
      reading: { material: 'PC' },
      reader: 'claude-opus-5-5:4',
      readBy: 'user-2',
    });
    expect(third.patched[0]?.patch.earlier_readings).toEqual([v2, v3]);
    const same = service([], { ...v2, earlier_readings: [] });
    await same.drawings.keepReading('d1', {
      reading: { material: 'PC' },
      reader: 'claude-opus-5-5:2',
      readBy: 'user-1',
    });
    expect(same.patched[0]?.patch).not.toHaveProperty('earlier_readings');
    const failed = service([], { ...v2, earlier_readings: [] });
    await failed.drawings.keepReading('d1', {
      error: 'This drawing could not be read just now.',
    });
    expect(failed.patched).toEqual([]);
  });

  it('keeps a reading with its reader, when and for whom; or why there is none, and never both', async () => {
    const { drawings, patched } = service();
    await drawings.keepReading('d1', {
      reading: { material: 'PC' },
      reader: 'claude-opus-5-5:2',
      readBy: 'user-1',
    });
    await drawings.keepReading('d2', { error: 'x'.repeat(900) });
    expect(patched[0]).toEqual({
      id: 'd1',
      patch: {
        reading: { material: 'PC' },
        reader: 'claude-opus-5-5:2',
        read_at: expect.any(String) as string,
        read_by: 'user-1',
        read_error: null,
      },
    });
    expect(patched[1]?.patch).toMatchObject({
      reading: null,
      reader: null,
      read_at: null,
      read_by: null,
    });
    expect(String(patched[1]?.patch.read_error)).toHaveLength(500);
  });
});
