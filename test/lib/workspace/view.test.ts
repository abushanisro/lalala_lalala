import { describe, expect, it } from "vitest";

import type { Entry } from "@/lib/intake/conversation";
import { MAX_VIEW_TABS, madeBefore, minutes, viewSummary, viewTabs, viewsOf, type ViewBlock } from "@/lib/workspace/view";

const view = (id: number, itemId = "I1", blocks: ViewBlock[] = [{ kind: "text", text: "A note." }]): Entry => ({ kind: "view", id, itemId, title: `View ${id}`, blocks, revision: 3 });

describe("the views a conversation holds", () => {
  const thread: Entry[] = [{ kind: "say", id: 1, text: "Hello" }, view(2), view(3, "I2"), view(4), view(5), view(6), view(7), view(8)];

  it("are those of the part that is shown, oldest first", () => {
    expect(viewsOf(thread, "I1").map(v => v.id)).toEqual([2, 4, 5, 6, 7, 8]);
    expect(viewsOf(thread, "I2").map(v => v.id)).toEqual([3]);
    expect(viewsOf(thread, "I3")).toEqual([]);
  });

  it("are offered as tabs: the newest few, and always the one that is open, even an old one opened from its card", () => {
    const views = viewsOf(thread, "I1");
    expect(viewTabs(views, null).map(v => v.id)).toEqual([5, 6, 7, 8]);
    expect(viewTabs(views, 7).map(v => v.id)).toEqual([5, 6, 7, 8]);
    expect(viewTabs(views, 2).map(v => v.id)).toEqual([2, 6, 7, 8]);
    expect(viewTabs(views, 99).map(v => v.id)).toEqual([5, 6, 7, 8]);
    expect(viewTabs(views.slice(0, 2), null)).toHaveLength(2);
    expect(viewTabs([], null)).toEqual([]);
    expect(MAX_VIEW_TABS).toBe(4);
  });

  it("are of before once the part's cost was applied again", () => {
    expect(madeBefore({ revision: 3 }, 3)).toBe(false);
    expect(madeBefore({ revision: 3 }, 4)).toBe(true);
    expect(madeBefore({ revision: 3 }, 0)).toBe(false);
  });
});

describe("a view in words", () => {
  it("writes a cycle in seconds below two minutes, else in minutes", () => {
    expect([0.64, 1.99, 2, 12.3456, null].map(minutes)).toEqual(["38.4 s", "119.4 s", "2 min", "12.3 min", "—"]);
  });

  it("says what a view holds for its card in the chat", () => {
    const route = { id: "r", name: "Route", applied: false, recommended: false, canMake: true, notes: [], fullyCosted: true, costPerPart: 1, costPerPartWithTooling: null,
      material: null, process: null, cycleMinutes: null, setups: null, operations: [], toolingInvestment: null, toolingPerPart: null };
    expect(viewSummary([{ kind: "route", currency: "USD", symbol: "$", route }])).toBe("A route in full");
    expect(viewSummary([
      { kind: "callout", tone: "warning", text: "It cannot make the part." }, { kind: "metrics", items: [] }, { kind: "table", title: "", columns: [], rows: [] },
      { kind: "table", title: "", columns: [], rows: [] }, { kind: "bars", title: "", items: [] },
    ])).toBe("A note, key figures, 2 tables and a comparison");
    expect(viewSummary([{ kind: "routes", currency: "USD", symbol: "$", routes: [] }, { kind: "text", text: "Words." }])).toBe("The routes side by side and text");
    expect(viewSummary([])).toBe("Nothing to show");
  });
});
