const WORDING: ReadonlyArray<readonly [RegExp, string]> = [
  [/^CAD\/drawing: /, 'Drawing: '],
  [/^CAD: /, 'Drawing: '],
  [/^CAD and the machine's axes: /, "Drawing and the machine's axes: "],
  [
    /the stock envelope the cad-engine measured round the part/g,
    "the stock envelope round the part's overall size as the drawing states it",
  ],
  [
    /\bStock volume less the CAD part volume\b/g,
    'Stock volume less the part volume worked out from the drawing',
  ],
  [/\(CAD\)/g, '(drawing)'],
  [
    /\btotal length of sharp B-Rep edges \(seams and tangent edges excluded\)/g,
    "total length of the form's sharp edges, worked out from the drawing's sizes",
  ],
];

const reworded = (text: string): string =>
  WORDING.reduce((said, [from, to]) => said.replace(from, to), text);

export function measuredFromDrawing<T>(summary: T): T {
  if (typeof summary === 'string') return reworded(summary) as T;
  if (Array.isArray(summary)) return summary.map(measuredFromDrawing) as T;
  if (summary !== null && typeof summary === 'object') {
    return Object.fromEntries(
      Object.entries(summary).map(([key, value]) => [key, measuredFromDrawing(value)]),
    ) as T;
  }
  return summary;
}
