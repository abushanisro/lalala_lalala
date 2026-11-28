import { describe, expect, it } from "vitest";

import { FIT, MAX_SCALE, MIN_SCALE, STEP, inSight, moved, scaleLabel, zoomed } from "@/lib/viewer/picture-view";

const BOX = { width: 800, height: 600 };

describe("looking at a picture", () => {
  it("enlarges and reduces about the middle of the box in steps, between the smallest and the largest view", () => {
    expect(zoomed(FIT, STEP, BOX)).toEqual({ scale: 1.25, x: 0, y: 0 });
    expect(zoomed(FIT, 1 / STEP, BOX)).toEqual({ scale: 0.8, x: 0, y: 0 });
    let view = FIT;
    for (let i = 0; i < 40; i++) view = zoomed(view, STEP, BOX);
    expect(view.scale).toBe(MAX_SCALE);
    for (let i = 0; i < 80; i++) view = zoomed(view, 1 / STEP, BOX);
    expect(view).toEqual({ scale: MIN_SCALE, x: 0, y: 0 });
  });

  it("keeps what is under the pointer under it while it enlarges", () => {
    const about = { x: 200, y: -100 };                // right of the middle, above it
    const view = zoomed(FIT, 2, BOX, about);
    expect(view).toEqual({ scale: 2, x: -200, y: 100 });
    // The point of the picture that was under the pointer: (about - move) / scale is the same before and after.
    expect({ x: (about.x - view.x) / view.scale, y: (about.y - view.y) / view.scale }).toEqual({ x: about.x, y: about.y });
  });

  it("lets an enlarged picture be moved only as far as its edges reach, and a picture that fits not at all", () => {
    const twice = { scale: 2, x: 0, y: 0 };
    expect(moved(twice, 150, -80, BOX)).toEqual({ scale: 2, x: 150, y: -80 });
    expect(moved(twice, 5000, -5000, BOX)).toEqual({ scale: 2, x: 400, y: -300 });       // half the enlarged picture's overhang
    expect(moved(FIT, 120, 40, BOX)).toEqual(FIT);
    expect(moved({ scale: 0.5, x: 0, y: 0 }, 120, 40, BOX)).toEqual({ scale: 0.5, x: 0, y: 0 });
  });

  it("brings a moved picture back into sight as it is reduced", () => {
    const corner = moved({ scale: 4, x: 0, y: 0 }, 5000, 5000, BOX);
    expect(corner).toEqual({ scale: 4, x: 1200, y: 900 });
    expect(zoomed(corner, 0.25, BOX)).toEqual(FIT);
    expect(inSight({ scale: 99, x: 1e6, y: -1e6 }, BOX)).toEqual({ scale: MAX_SCALE, x: 2800, y: -2100 });
  });

  it("says the enlargement in words", () => {
    expect([FIT, { scale: 1.5, x: 0, y: 0 }, { scale: 0.5, x: 0, y: 0 }, { scale: 1.5625, x: 0, y: 0 }].map(scaleLabel)).toEqual(["Fit", "150%", "50%", "156%"]);
  });
});
