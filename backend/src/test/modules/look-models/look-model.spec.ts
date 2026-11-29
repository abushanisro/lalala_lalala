import {
  LOOK_TIMEOUT_MS, UNSENT_TIMEOUT_MS, countStarted, dayStart, givenUp, glbProblem, isLookFileOf, isPicture, pictureTypeOf, reusable, shownLook, stateOf,
  type LookRow,
} from '../../../modules/look-models/look-model';

const ITEM = '11111111-1111-4111-8111-111111111111';
const PICTURE = `u/p/bom-items/${ITEM}/2d/1_part.png`;
const row = (over: Partial<LookRow>): LookRow => ({
  id: 'L1', bomItemId: ITEM, organizationId: 'O1', createdBy: 'U1', createdAt: '2026-11-29T10:00:00.000Z', status: 'generating', provider: 'look-engine',
  model: 'open-model', requestId: null, picturePath: PICTURE, pictureSha256: 'a'.repeat(64), filePath: null, fileBytes: null, failure: null, finishedAt: null, ...over,
});
const ready = (id: string, over: Partial<LookRow> = {}): LookRow => row({ id, status: 'ready', requestId: 'r', filePath: `u/p/bom-items/${ITEM}/look/${id}.glb`, fileBytes: 10, ...over });

/** A binary glTF header: the magic, version 2, and the length of the whole file. */
function glb(length = 64, over: { magic?: number; version?: number; stated?: number } = {}): Buffer {
  const bytes = Buffer.alloc(length);
  bytes.writeUInt32LE(over.magic ?? 0x46546c67, 0);
  bytes.writeUInt32LE(over.version ?? 2, 4);
  bytes.writeUInt32LE(over.stated ?? length, 8);
  return bytes;
}

describe('the picture a look is made from', () => {
  it('is a PNG or a JPEG by its name, and nothing else', () => {
    expect(pictureTypeOf('a/b/1_PART.PNG')).toBe('image/png');
    expect(pictureTypeOf('a/b/photo.jpeg')).toBe('image/jpeg');
    expect(pictureTypeOf('a/b/photo.jpg')).toBe('image/jpeg');
    expect(pictureTypeOf('a/b/drawing.pdf')).toBeNull();
    expect(pictureTypeOf(null)).toBeNull();
  });

  it('is what its name says by its first bytes: a renamed file is not sent', () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(8)]);
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(8)]);
    expect(isPicture(png, 'image/png')).toBe(true);
    expect(isPicture(jpeg, 'image/jpeg')).toBe(true);
    expect(isPicture(jpeg, 'image/png')).toBe(false);
    expect(isPicture(Buffer.from('%PDF-1.7 not a picture'), 'image/jpeg')).toBe(false);
  });
});

describe('the mesh that is kept', () => {
  it('is a whole binary glTF 2 within the size limit', () => {
    expect(glbProblem(glb())).toBeNull();
    expect(glbProblem(glb(64, { magic: 0x12345678 }))).toMatch(/not a GLB/);
    expect(glbProblem(glb(64, { version: 1 }))).toMatch(/glTF 2/);
    expect(glbProblem(glb(64, { stated: 128 }))).toMatch(/cut short/);
    expect(glbProblem(Buffer.alloc(4))).toMatch(/empty/);
    expect(glbProblem(glb(64), 32)).toMatch(/larger/);
  });

  it("lies in its part's own look folder", () => {
    expect(isLookFileOf(ITEM, `u/p/bom-items/${ITEM}/look/1_look.glb`)).toBe(true);
    expect(isLookFileOf(ITEM, `u/p/bom-items/${ITEM}/3d/1_model.step`)).toBe(false);
    expect(isLookFileOf(ITEM, 'u/p/bom-items/22222222-2222-4222-8222-222222222222/look/1_look.glb')).toBe(false);
    expect(isLookFileOf(ITEM, `u/p/bom-items/${ITEM}/look/../../other/secret.step`)).toBe(false);
  });
});

describe("a day's looks", () => {
  it('start at 00:00 UTC', () => {
    expect(dayStart(new Date('2026-11-29T23:59:59.000Z'))).toBe('2026-11-29T00:00:00.000Z');
    expect(dayStart(new Date('2026-11-30T00:00:01.000Z'))).toBe('2026-11-30T00:00:00.000Z');
  });

  it('count every look the generator took and every one still being asked, not one refused before it got there', () => {
    expect(countStarted([
      { status: 'ready', requestId: 'r1' }, { status: 'failed', requestId: 'r2' }, { status: 'removed', requestId: 'r3' },
      { status: 'generating', requestId: null }, { status: 'failed', requestId: null },
    ])).toBe(4);
  });
});

describe('a look still being made', () => {
  const at = (ms: number) => new Date(new Date('2026-11-29T10:00:00.000Z').getTime() + ms);

  it('is given up when the generator has had it too long, or never took it', () => {
    expect(givenUp(row({ requestId: 'r' }), at(LOOK_TIMEOUT_MS - 1000))).toBeNull();
    expect(givenUp(row({ requestId: 'r' }), at(LOOK_TIMEOUT_MS + 1000))).toMatch(/took too long/);
    expect(givenUp(row({ requestId: null }), at(UNSENT_TIMEOUT_MS - 1000))).toBeNull();
    expect(givenUp(row({ requestId: null }), at(UNSENT_TIMEOUT_MS + 1000))).toMatch(/not reached/);
    expect(givenUp(ready('L2'), at(LOOK_TIMEOUT_MS * 2))).toBeNull();
  });
});

describe('the look a new asking would only repeat', () => {
  it('is the one being made, whatever its picture', () => {
    const making = row({ id: 'L2', pictureSha256: 'b'.repeat(64) });
    expect(reusable([making, ready('L1')], 'c'.repeat(64))).toBe(making);
  });

  it('is a ready look of the same picture, and no other', () => {
    const same = ready('L1');
    expect(reusable([same], 'a'.repeat(64))).toBe(same);
    expect(reusable([same], 'b'.repeat(64))).toBeNull();
    expect(reusable([row({ status: 'failed' }), row({ status: 'removed' })], 'a'.repeat(64))).toBeNull();
  });
});

describe('what the page is told', () => {
  const part = { picturePath: PICTURE };

  it('nothing yet: whether a look can be made at all', () => {
    expect(stateOf([], part, true, null)).toEqual({ enabled: true, picture: true, look: null, attempt: null });
    expect(stateOf([], { picturePath: 'x/drawing.pdf' }, false, null)).toEqual({ enabled: false, picture: false, look: null, attempt: null });
  });

  it('the newest ready look is the one shown, with its link', () => {
    const rows = [ready('L2', { createdAt: '2026-11-29T11:00:00.000Z' }), row({ id: 'L1', status: 'removed' })];
    expect(shownLook(rows)?.id).toBe('L2');
    expect(stateOf(rows, part, true, 'https://files/L2')).toEqual({
      enabled: true, picture: true, attempt: null,
      look: { id: 'L2', url: 'https://files/L2', createdAt: '2026-11-29T11:00:00.000Z', model: 'open-model', stale: false },
    });
  });

  it('a look being made after it is told beside it, and a failure with its reason', () => {
    const making = stateOf([row({ id: 'L3' }), ready('L2')], part, true, 'https://files/L2');
    expect(making.look?.id).toBe('L2');
    expect(making.attempt).toEqual({ id: 'L3', status: 'generating', createdAt: '2026-11-29T10:00:00.000Z', failure: null });
    const failed = stateOf([row({ id: 'L3', status: 'failed', failure: 'The 3D generator took too long. Make the 3D look again.' })], part, true, null);
    expect(failed.look).toBeNull();
    expect(failed.attempt).toMatchObject({ status: 'failed', failure: 'The 3D generator took too long. Make the 3D look again.' });
  });

  it('a look of a picture that was replaced is said to be stale', () => {
    expect(stateOf([ready('L2')], { picturePath: `u/p/bom-items/${ITEM}/2d/2_new.png` }, true, 'https://files/L2').look?.stale).toBe(true);
  });

  it('no link, no look: a mesh that cannot be linked to is not shown', () => {
    expect(stateOf([ready('L2')], part, true, null).look).toBeNull();
  });
});
