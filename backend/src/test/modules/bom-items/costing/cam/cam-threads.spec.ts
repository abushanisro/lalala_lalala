import { camThreadsOf } from '../../../../../modules/bom-items/costing/cam/cam-threads';

const drawing = (threads: Record<string, unknown>[]) => ({ threads });

describe("the threads a part's programs are planned with", () => {
  it("sends a drawing's tapped threads with the pitch each states, else the coarse pitch of its size", () => {
    expect(
      camThreadsOf(
        drawing([
          { size: 'M8', count: 4, pitch: 1, lengthMm: 12 },
          { size: 'M4', count: 2 },
        ]),
      ),
    ).toEqual({
      threads: [
        { size: 'M8', nominal_mm: 8, pitch_mm: 1, count: 4, length_mm: 12 },
        { size: 'M4', nominal_mm: 4, pitch_mm: 0.7, count: 2 },
      ],
      unread: [],
    });
  });

  it("leaves a misread thread unread, and still sends the others: one bad thread does not stop the part's programs", () => {
    const got = camThreadsOf(
      drawing([
        { size: 'M8', count: 16, pitch: 1.25 },
        { size: 'M65', count: 1, pitch: 14 },
        { size: 'M6', count: 2, pitch: 0.05 },
      ]),
    );
    expect(got?.threads).toEqual([
      { size: 'M8', nominal_mm: 8, pitch_mm: 1.25, count: 16 },
    ]);
    expect(got?.unread).toEqual(['M65', 'M6']);
  });

  it('leaves out a thread length the engine would refuse, and keeps the thread', () => {
    expect(
      camThreadsOf(drawing([{ size: 'M8', count: 1, lengthMm: 2500 }]))?.threads,
    ).toEqual([{ size: 'M8', nominal_mm: 8, pitch_mm: 1.25, count: 1 }]);
  });
});
