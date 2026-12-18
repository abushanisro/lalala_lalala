import { measuredFromDrawing } from '../../../../../modules/bom-items/costing/shared/core/measured-from-drawing';

describe('a part costed from its drawing names the drawing, not CAD, as where its sizes were read', () => {
  it('rewords every source line, wherever it sits in the summary', () => {
    const summary = {
      processLines: [
        {
          process: 'Drilling',
          calculatorRun: {
            inputs: {
              Holes: { value: 4, source: 'CAD: holes of this diameter' },
              Threads: { value: 2, source: 'CAD/drawing: threads of this size' },
              Setups: { value: 3, source: "CAD and the machine's axes: 3 sides to cut" },
            },
          },
          steps: [
            {
              label: 'Stock length',
              source:
                'CAD: the stock envelope the cad-engine measured round the part: its length along the stock',
            },
            { label: 'Removed', source: 'Stock volume less the CAD part volume' },
            {
              label: 'Depth',
              source: "The stock around the part over the part's surface area (CAD)",
            },
            {
              label: 'Edges',
              source:
                'CAD: total length of sharp B-Rep edges (seams and tangent edges excluded)',
            },
          ],
        },
      ],
    };
    const said = measuredFromDrawing(summary);
    const text = JSON.stringify(said);
    expect(text).not.toMatch(/\bCAD\b|cad-engine|B-Rep/);
    const inputs = said.processLines[0].calculatorRun.inputs;
    expect(inputs.Holes).toEqual({ value: 4, source: 'Drawing: holes of this diameter' });
    expect(inputs.Threads.source).toBe('Drawing: threads of this size');
    expect(inputs.Setups.source).toBe("Drawing and the machine's axes: 3 sides to cut");
    expect(said.processLines[0].steps.map((step) => step.source)).toEqual([
      "Drawing: the stock envelope round the part's overall size as the drawing states it: its length along the stock",
      'Stock volume less the part volume worked out from the drawing',
      "The stock around the part over the part's surface area (drawing)",
      "Drawing: total length of the form's sharp edges, worked out from the drawing's sizes",
    ]);
  });

  it('changes no number, no other text, and not the summary it was given', () => {
    const summary = {
      total: 12.5,
      lines: [
        {
          process: 'CAD Review',
          minutes: 3,
          note: 'A CADENCE of cuts',
          none: null,
          on: true,
        },
      ],
    };
    const frozen = JSON.stringify(summary);
    expect(measuredFromDrawing(summary)).toEqual(summary);
    expect(JSON.stringify(summary)).toBe(frozen);
  });
});
