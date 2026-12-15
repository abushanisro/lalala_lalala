/**
 * A calculator input says where its value was read ("CAD: hole depth"). On a part with only its 2D drawing nothing was read off a CAD
 * model: every size is what the drawing's reading states, or was worked out from those sizes (drawing-measure.ts). The engines write
 * their source lines for a model, so the summary of such a part has them put right here, once, where it leaves the engine, instead of
 * each of the engines' lines being given the origin.
 */
const WORDING: ReadonlyArray<readonly [RegExp, string]> = [
  [/^CAD\/drawing: /, 'Drawing: '],
  [/^CAD: /, 'Drawing: '],
  [/^CAD and the machine's axes: /, "Drawing and the machine's axes: "],
  [/the stock envelope the cad-engine measured round the part/g, "the stock envelope round the part's overall size as the drawing states it"],
  [/\bStock volume less the CAD part volume\b/g, 'Stock volume less the part volume worked out from the drawing'],
  [/\(CAD\)/g, '(drawing)'],
  [/\btotal length of sharp B-Rep edges \(seams and tangent edges excluded\)/g, "total length of the form's sharp edges, worked out from the drawing's sizes"],
];

const reworded = (text: string): string => WORDING.reduce((said, [from, to]) => said.replace(from, to), text);

/** The summary with every source line that names a CAD model as where a size was read naming the drawing. The summary given is not changed. */
export function measuredFromDrawing<T>(summary: T): T {
  if (typeof summary === 'string') return reworded(summary) as T;
  if (Array.isArray(summary)) return summary.map(measuredFromDrawing) as T;
  if (summary !== null && typeof summary === 'object') {
    return Object.fromEntries(Object.entries(summary).map(([key, value]) => [key, measuredFromDrawing(value)])) as T;
  }
  return summary;
}
