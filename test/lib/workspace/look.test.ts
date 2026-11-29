import { describe, expect, it } from "vitest";

import type { LookState } from "@/lib/api/look-models";
import { LOOK_POLL_MS, lookLine, lookOffer, lookPolls, viewOf } from "@/lib/workspace/look";

const NONE: LookState = { enabled: true, picture: true, look: null, attempt: null };
const READY: LookState = { ...NONE, look: { id: "L1", url: "https://files/l1.glb", createdAt: "2026-11-29T10:00:00.000Z", model: "open-model", stale: false } };
const MAKING: LookState = { ...NONE, attempt: { id: "L2", status: "generating", createdAt: "2026-11-29T10:05:00.000Z", failure: null } };
const lit = { label: "Hole", faces: [[3, 4]], occurrence: null } as never;
const unlit = { label: "Hole", faces: [], occurrence: null } as never;

describe("the model the preview shows", () => {
  it("is the costed model while there is no look", () => {
    expect(viewOf(undefined, null, null)).toBe("costed");
    expect(viewOf(NONE, "look", null)).toBe("costed");
    expect(viewOf(MAKING, "look", null)).toBe("costed");
  });

  it("is the look once there is one, until the person chooses", () => {
    expect(viewOf(READY, null, null)).toBe("look");
    expect(viewOf(READY, "costed", null)).toBe("costed");
    expect(viewOf(READY, "look", null)).toBe("look");
  });

  it("turns to the costed model when a feature is lit up: its faces are that solid's", () => {
    expect(viewOf(READY, "look", lit)).toBe("costed");
    expect(viewOf(READY, "look", unlit)).toBe("look");
  });
});

describe("asking after a look", () => {
  it("goes on only while one is being made", () => {
    expect(lookPolls(MAKING)).toBe(LOOK_POLL_MS);
    expect(lookPolls(READY)).toBe(false);
    expect(lookPolls({ ...READY, attempt: { id: "L3", status: "failed", createdAt: "", failure: "x" } })).toBe(false);
    expect(lookPolls(undefined)).toBe(false);
  });
});

describe("what can be asked for", () => {
  it("is a first look, or another one", () => {
    expect(lookOffer(NONE)).toEqual({ label: "Make the 3D look", again: false });
    expect(lookOffer(READY)).toEqual({ label: "Make the 3D look again", again: true });
  });

  it("is nothing with no generator, no picture, or a look being made", () => {
    expect(lookOffer({ ...NONE, enabled: false })).toBeNull();
    expect(lookOffer({ ...NONE, picture: false })).toBeNull();
    expect(lookOffer(MAKING)).toBeNull();
    expect(lookOffer(undefined)).toBeNull();
  });

  it("is another try after one failed", () => {
    expect(lookOffer({ ...NONE, attempt: { id: "L3", status: "failed", createdAt: "", failure: "x" } })).toEqual({ label: "Make the 3D look", again: false });
  });
});

describe("what is said about the look", () => {
  it("says a look is being made, and why one failed", () => {
    expect(lookLine(MAKING, "costed")).toEqual({ text: "The 3D look is being made from your picture. It takes a few minutes.", tone: "busy" });
    expect(lookLine({ ...NONE, attempt: { id: "L3", status: "failed", createdAt: "", failure: "The 3D generator is not running just now. Try again in a moment." } }, "costed"))
      .toEqual({ text: "The 3D generator is not running just now. Try again in a moment.", tone: "problem" });
  });

  it("says a look is made by AI and is not what the cost comes from", () => {
    expect(lookLine(READY, "look")?.text).toBe("Made by AI from your picture: its hidden sides and hole sizes are estimated, not measured.");
    expect(lookLine({ ...READY, look: READY.look ? { ...READY.look, stale: true } : null }, "look")?.text).toMatch(/It shows the earlier picture\.$/);
    expect(lookLine(READY, "costed")?.text).toBe("The costed model: what the cost is computed from.");
  });

  it("says nothing when there is no look and none was asked for", () => {
    expect(lookLine(NONE, "costed")).toBeNull();
    expect(lookLine(undefined, "costed")).toBeNull();
  });
});
