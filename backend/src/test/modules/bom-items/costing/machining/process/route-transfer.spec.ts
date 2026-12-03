import { afterOwnMachine, ownMachineLines } from '../../../../../../modules/bom-items/costing/machining/process/route-transfer';

const line = (process: string, machineClass: string, hostMachineClass?: string) => ({ process, machineClass, ...(hostMachineClass ? { hostMachineClass } : {}) });

describe('the lines of a quote that its own machine runs', () => {
  // A milling quote as the engine orders it: the mill's lines lead, then every other machine's.
  const quote = [
    line('5 Axis Mill', '5_axis_mill'), line('Drilling', '5_axis_mill'), line('Part Setup', '5_axis_mill', '5_axis_mill'), line('Tapping', 'tapping', '5_axis_mill'),
    line('Deburring', 'manual_deburr'), line('Reaming', '5_axis_mill'), line('Inspection', 'cmm'),
  ];

  it('are the ones at its head: its cutting, drilling, part setup and the tapping it hosts', () => {
    expect(ownMachineLines(quote, '5_axis_mill').map((l) => l.process)).toEqual(['5 Axis Mill', 'Drilling', 'Part Setup', 'Tapping']);
  });

  it('stop at the first line of another machine: a line the mill runs after it is the route\'s own to state, not this work\'s', () => {
    expect(ownMachineLines(quote, '5_axis_mill').some((l) => l.process === 'Reaming')).toBe(false);
    expect(ownMachineLines(quote, '3_axis_mill')).toEqual([]);
    expect(ownMachineLines(quote.slice(0, 2), '5_axis_mill')).toHaveLength(2);
  });
});

describe('where another machine\'s lines go in a route', () => {
  it('is after the last line the route\'s own machine runs, before the lines that follow the machining', () => {
    const route = [line('Band Saw', 'band_saw'), line('3 Axis Mill', '3_axis_mill'), line('Part Setup', '3_axis_mill', '3_axis_mill'), line('Deburring', 'manual_deburr'), line('Anodize', 'anodize')];
    expect(afterOwnMachine(route, '3_axis_mill')).toBe(3);
    // A machine that runs no line of the route: its work is put first.
    expect(afterOwnMachine(route, '2_axis_lathe')).toBe(0);
    expect(afterOwnMachine([], '3_axis_mill')).toBe(0);
  });
});
