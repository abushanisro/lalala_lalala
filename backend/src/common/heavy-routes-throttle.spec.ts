import 'reflect-metadata';

import { BomItemPullDirectionController } from '../modules/bom-items/bom-item-pull-direction.controller';
import { BOMItemsController } from '../modules/bom-items/bom-items.controller';
import { PDFProcessingController } from '../modules/quality-control/controllers/pdf-processing.controller';

const limitOf = (proto: object, method: string): number | undefined =>
  Reflect.getMetadata('THROTTLER:LIMITdefault', (proto as Record<string, object>)[method]);

describe('routes that start heavy work are throttled', () => {
  it.each([
    [BOMItemsController.prototype, 'measureForAutoFill'],
    [BOMItemsController.prototype, 'processStepFile'],
    [BomItemPullDirectionController.prototype, 'set'],
    [BomItemPullDirectionController.prototype, 'clear'],
    [PDFProcessingController.prototype, 'extractDimensionsFromPDF'],
    [PDFProcessingController.prototype, 'validatePDF'],
  ])('%p %s', (proto, method) => {
    expect(limitOf(proto, method)).toBeLessThanOrEqual(20);
  });
});
