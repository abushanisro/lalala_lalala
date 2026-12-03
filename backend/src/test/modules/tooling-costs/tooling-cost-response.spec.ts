import { ToolingCostResponseDto } from '../../../modules/tooling-costs/dto/tooling-cost.dto';
import { ROUTE_TOOLING_NOTE_PREFIX, isRouteToolingNote } from '../../../modules/tooling-costs/route-tooling-note';

// A tool an applied route's engine wrote carries the engine's own marker in its notes. The record says so plainly, so a page shows
// the tool as the engine's and never shows the marker as a reason a person typed.
describe('a tooling record written by an applied route', () => {
  const row = (notes: string | null, over: object = {}) => ToolingCostResponseDto.fromDatabase({ id: 'r1', tooling_type: 'fixture', description: 'Vise soft jaws (setup 1)', unit_cost: '26', notes, ...over });

  it('is told apart by its notes, and only by them', () => {
    expect(row(`${ROUTE_TOOLING_NOTE_PREFIX}machining-soft-jaws-setup-1`).fromAppliedRoute).toBe(true);
    for (const notes of ['Supplier quote Q-1042', '', null, 'see auto_fill_from_scenario:mold']) expect(row(notes).fromAppliedRoute).toBe(false);
    expect(isRouteToolingNote(undefined)).toBe(false);
  });

  it('carries its process and its catalog row, and is not a custom item when it has a row', () => {
    const record = row(`${ROUTE_TOOLING_NOTE_PREFIX}machining-soft-jaws-setup-1`, { manufacturing_process: 'machining', catalog_source: '2026-03:tblWorkholdingItemPrices:8', is_custom: false });
    expect(record).toMatchObject({ fromAppliedRoute: true, manufacturingProcess: 'machining', catalogSource: '2026-03:tblWorkholdingItemPrices:8', isCustom: false });
  });
});
