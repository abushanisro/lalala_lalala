import { PayloadTooLargeException } from '@nestjs/common';
import { PDFDocument } from 'pdf-lib';

import { MAX_PDF_PAGES, PDFProcessorService } from './pdf-processor.service';

describe('PDFProcessorService page limit', () => {
  it('refuses a PDF with more pages than allowed before reading any', async () => {
    const doc = await PDFDocument.create();
    for (let i = 0; i <= MAX_PDF_PAGES; i++) doc.addPage([10, 10]);
    const bytes = Buffer.from(await doc.save());
    await expect(new PDFProcessorService().processPDF(bytes)).rejects.toBeInstanceOf(PayloadTooLargeException);
  });
});
