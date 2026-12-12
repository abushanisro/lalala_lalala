// Pure, framework-free Wire EDM routing — no NestJS/DB dependency, mirroring
// deep-hole-routing.ts / keyway-routing.ts's established split-before-
// buildOperationSequence pattern.
//
// Root cause this closes (2026-09-18): "Wire EDM" is a real, staged machine
// category (migrations 737/738/753, 6 real machines, e.g. "Fanuc 0id") with
// real material cutting-physics data (tblWireEDMing, 73 rows: real per-
// material FeedRateMmPerMin for Roughing/Finishing cut passes) but had ZERO
// cost engine — every "slot" feature was priced as an ordinary milled slot
// regardless of material state.
//
// Real, disclosed trigger: the SAME real signal Jig Grind already uses
// (bom_items.heat_treatment — see isRealHeatTreatmentCallout's own doc
// comment) applied to a sibling real feature type. A hardened slot cannot
// be conventionally milled any more than a hardened bore can be
// conventionally bored — wire EDM (an electrical-erosion process, immune to
// material hardness) is the real substitute process, same physical
// reasoning already used for Jig Grind, just for a different real feature
// shape (a 2D profile cut, not a round bore). Scoped to "slot" only (not
// "pocket"): a slot's real length_mm cleanly represents its cut-path
// length; a pocket's real perimeter is a 2D shape with no single-field
// proxy in the data available today — a disclosed, deliberate scope limit,
// not an oversight.

const NO_HEAT_TREAT_CALLOUT_VALUES = new Set([
  'none', 'n/a', 'na', 'as required', 'not required', 'no', 'n/r',
]);

// Real, disclosed classifier for "does this part's own real drawing-
// extracted heatTreatment callout (bom_items.heat_treatment) name an actual
// heat-treat process". These specific placeholder strings are not
// fabricated guesses: 'None' is the DrawingIntelligenceDto's own documented
// example value for "no callout", and 'As Required' is
// process-planning.service.ts's own real fallback string when this field
// is empty — both already mean "no real heat-treat callout" elsewhere in
// this codebase.
export function isRealHeatTreatmentCallout(heatTreatment: string | null | undefined): boolean {
  if (!heatTreatment) return false;
  const normalized = heatTreatment.trim().toLowerCase();
  return normalized.length > 0 && !NO_HEAT_TREAT_CALLOUT_VALUES.has(normalized);
}

interface WireEdmOccurrenceLike {
  length_mm?: number | null;
  width_mm?: number | null;
  depth_mm?: number | null;
  through_wall?: boolean | null;
  /** A cut through a step inside a bore that gives onto the bore (cad-engine internal_step_cuts.py): the cutter is not held to its width. */
  open_to_bore?: boolean | null;
  [key: string]: unknown;
}

/**
 * How far a cutter can reach for its diameter before milling stops being easy, from the reference variables: `easyL2DRatio` (3: at or
 * below this reach to diameter a milling operation is easy) and `toolHolderClearance` (1 mm: added to the reach an operation needs).
 */
export interface MillingReach { easyL2DRatio: number; toolHolderClearanceMm: number }

/**
 * Whether a slot is cut through by wire EDM rather than milled for its shape: it goes through the wall (the wire passes through it),
 * and the cutter that fits it, no wider than the slot, would have to reach further than the reference calls easy: (depth + holder
 * clearance) / width > easyL2DRatio. A 0.8 mm slit through an 8 mm wall needs 11 times its diameter: wire EDM. A 3 mm slot 1.9 mm deep
 * needs about one: milled. A slot whose width or depth is not known stays milled. So does a cut that gives onto a bore (a gap between
 * the lugs of a ring, a lug cut back): the cutter stands in the bore, and the cut's width is how far it cuts, not what it must fit.
 */
export function tooDeepToMill(occ: WireEdmOccurrenceLike, reach: MillingReach | null | undefined): boolean {
  if (!reach || occ.through_wall !== true || occ.open_to_bore === true) return false;
  const width = typeof occ.width_mm === 'number' ? occ.width_mm : null;
  const depth = typeof occ.depth_mm === 'number' ? occ.depth_mm : null;
  if (width == null || depth == null || !(width > 0) || !(depth > 0)) return false;
  return (depth + reach.toolHolderClearanceMm) / width > reach.easyL2DRatio;
}

interface WireEdmFeatureLike {
  id?: string;
  feature_type?: string;
  variant?: string;
  occurrences?: WireEdmOccurrenceLike[];
  [key: string]: unknown;
}

interface WireEdmCandidate {
  lengthMm: number;
  /** The slot's width and the wall it goes through (its depth_mm), and whether it is closed (needs a start hole): the wire EDM time's
   *  cut path and thickness (wire-edm-time.ts). Null when the analysis did not state them. */
  widthMm?: number | null;
  thicknessMm?: number | null;
  opening?: string | null;
  count: number;
  /** The slots cut, as feature_graph_v2 occurrences, so the Wire EDM step lights them in the 3D view. Absent when the feature has no id. */
  occurrences?: { featureId: string; occurrenceIndex: number }[];
}

interface WireEdmSplitResult {
  /** How many slots were sent to wire EDM because they are too deep to mill easily (tooDeepToMill), not for a heat-treat callout. */
  tooDeep: number;
  /** fgv2Features with every real "slot" feature removed entirely (only
   * when a real heat-treat callout is present — see isRealHeatTreatmentCallout)
   * — pass this, not the original array, into buildOperationSequence() so a
   * hardened slot is never milled with ordinary (wrong) physics. */
  filteredFeatures: unknown[];
  wireEdmCandidates: WireEdmCandidate[];
}

export function splitWireEdmOccurrences(
  fgv2Features: unknown[] | null | undefined,
  heatTreatment: string | null | undefined,
  reach?: MillingReach | null,
): WireEdmSplitResult {
  if (!Array.isArray(fgv2Features) || fgv2Features.length === 0) {
    return { filteredFeatures: fgv2Features ?? [], wireEdmCandidates: [], tooDeep: 0 };
  }
  // A heat-treat callout sends every slot to wire EDM. Without one, only a slot too deep for its width to mill easily goes (tooDeepToMill);
  // with no reach rule either, every slot stays an ordinary milled slot, untouched.
  const hardened = isRealHeatTreatmentCallout(heatTreatment);
  if (!hardened && !reach) {
    return { filteredFeatures: fgv2Features, wireEdmCandidates: [], tooDeep: 0 };
  }
  let tooDeep = 0;

  const filteredFeatures: unknown[] = [];
  const groups = new Map<string, WireEdmCandidate>();

  for (const raw of fgv2Features) {
    const f = raw as WireEdmFeatureLike;
    // Elongated slots only (straight/radial); a Slot/groove is a toroidal
    // recess with no cut-path length and is never a Wire EDM candidate.
    const isElongatedSlot = f.feature_type === 'Slot' && (f.variant === 'straight' || f.variant === 'radial');
    if (!isElongatedSlot) {
      filteredFeatures.push(raw);
      continue;
    }

    const occurrences = Array.isArray(f.occurrences) ? f.occurrences : [];
    const unresolved: WireEdmOccurrenceLike[] = [];
    for (const [occurrenceIndex, occ] of occurrences.entries()) {
      const deep = !hardened && tooDeepToMill(occ, reach);
      if (!hardened && !deep) {
        unresolved.push(occ);
        continue;
      }
      const lengthMm = typeof occ.length_mm === 'number' ? occ.length_mm : null;
      // Real cut-path length genuinely missing -- keep as a generic slot
      // rather than silently dropping it.
      if (lengthMm == null || lengthMm <= 0) {
        unresolved.push(occ);
        continue;
      }
      if (deep) tooDeep += 1;
      const widthMm = typeof occ.width_mm === 'number' && occ.width_mm > 0 ? occ.width_mm : null;
      const thicknessMm = typeof occ.depth_mm === 'number' && occ.depth_mm > 0 ? occ.depth_mm : null;
      const opening = typeof occ.opening === 'string' ? occ.opening : null;
      // Slots of one length, width, wall and opening are one group: the same cut, made `count` times.
      const key = `${lengthMm}|${widthMm ?? ''}|${thicknessMm ?? ''}|${opening ?? ''}`;
      const ref = typeof f.id === 'string' ? [{ featureId: f.id, occurrenceIndex }] : [];
      const existing = groups.get(key);
      if (existing) {
        existing.count += 1;
        if (ref.length > 0) existing.occurrences = [...(existing.occurrences ?? []), ...ref];
      } else groups.set(key, {
        lengthMm,
        ...(widthMm != null ? { widthMm } : {}), ...(thicknessMm != null ? { thicknessMm } : {}), ...(opening != null ? { opening } : {}),
        count: 1, ...(ref.length > 0 ? { occurrences: ref } : {}),
      });
    }

    if (unresolved.length > 0) {
      filteredFeatures.push({ ...f, occurrences: unresolved });
    }
    // else: every occurrence of this slot had a real length and was fully
    // consumed by the Wire EDM candidates above -- drop the feature entirely.
  }

  return { filteredFeatures, wireEdmCandidates: [...groups.values()], tooDeep };
}
