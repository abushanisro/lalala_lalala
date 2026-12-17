import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

// The part page's model lights one thing: a tree row's own visual (operationVisual) when there is one, else the highlight a card asked
// for (selectedDirectV2Feature): `highlightOccurrences={operationVisual?.highlight ?? selectedV2Feature ...}`. So each way of selecting
// must clear the other's, or the one selected earlier stays on the model and the later click shows nothing. A click on a tree row has
// always cleared the card's highlight; a card's highlight (onSelectHighlight: the Cost tab's rows, a cost line's CAM eye, the DFM
// findings) left the row's visual standing, so after any tree click nothing asked from a card was ever lit.
const PAGE = readFileSync(join(__dirname, "..", "..", "app/(dashboard)/projects/[id]/bom/[bomId]/items/[itemId]/manufacturing-intelligence/page.tsx"), "utf8");

/** The body of a `const name = (...) => { ... };` declared in the page, by its opening line. */
function bodyOf(opening: string): string {
  const start = PAGE.indexOf(opening);
  if (start < 0) throw new Error(`the page has no ${opening}`);
  const end = PAGE.indexOf("\n  };", start);
  return PAGE.slice(start, end);
}

describe("the model lights the latest thing asked for", () => {
  it("gives a tree row's visual first place on the model, which is why the two must clear each other", () => {
    expect(PAGE).toContain("highlightOccurrences={operationVisual?.highlight ?? selectedV2Feature ?? facesInNoFeatureShown}");
  });

  it("a highlight asked for by a card clears the tree row's visual and its label", () => {
    const handler = bodyOf("const onSelectHighlight = (node: FeatureNodeV2 | null) => {");
    expect(handler).toContain("setOperationVisual(null);");
    expect(handler).toContain("setVizLabel(null);");
    expect(handler).toContain("setSelectedDirectV2Feature(node);");
    // The row's visual goes before the card's highlight is set, in the same handler.
    expect(handler.indexOf("setOperationVisual(null);")).toBeLessThan(handler.indexOf("setSelectedDirectV2Feature(node);"));
  });

  it("a click on a tree row still clears the card's highlight", () => {
    expect(PAGE).toMatch(/setSelectedDirectV2Feature\(null\);\s*\n\s*setPickedFeature\(null\);\s*\n\s*setPickedFace\(null\);\s*\n\s*setSelectedNodeId\(node\.id\);/);
  });
});
