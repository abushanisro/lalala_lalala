import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { ModelDrawingMismatch } from '@/components/features/workspace/ModelDrawingMismatch';
import {
  PartFileButton,
  partFileRefusal,
} from '@/components/features/workspace/PartFileUpload';
import {
  UploadModelPrompt,
  modelFileRefusal,
} from '@/components/features/workspace/UploadModelPrompt';

const html = () =>
  renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      createElement(UploadModelPrompt, { itemId: 'item' }),
    ),
  );

describe('the 3D view of a part that has only its drawing', () => {
  it('says the part has no 3D model and offers to upload its own, and builds none', () => {
    const markup = html();
    expect(markup).toContain('No 3D model');
    expect(markup).toContain('Upload 3D model');
    expect(markup).toContain('accept=".stp,.step,.stl,.obj,.iges,.igs"');
    expect(markup).not.toMatch(/Build 3D model|printed sizes/);
  });

  it('takes a CAD file of a kind and size a part may have, and says why another is refused', () => {
    expect(modelFileRefusal({ name: 'Housing.STEP', size: 5_000_000 })).toBeNull();
    expect(modelFileRefusal({ name: 'housing.stl', size: 1 })).toBeNull();
    expect(modelFileRefusal({ name: 'housing.pdf', size: 1 })).toBe(
      'Choose a STEP, STL, OBJ or IGES file.',
    );
    expect(modelFileRefusal({ name: 'housing', size: 1 })).toBe(
      'Choose a STEP, STL, OBJ or IGES file.',
    );
    expect(modelFileRefusal({ name: 'housing.step', size: 101 * 1024 * 1024 })).toBe(
      'The file is over 100 MB.',
    );
  });
});

describe("a part's model or drawing, replaced where it is looked at", () => {
  const withClient = (node: ReturnType<typeof createElement>) =>
    renderToStaticMarkup(
      createElement(QueryClientProvider, { client: new QueryClient() }, node),
    );

  it('offers to replace a file the part has, and to upload one it has not, each with the kinds of file it may be', () => {
    expect(
      withClient(
        createElement(PartFileButton, { itemId: 'item', kind: 'model', has: true }),
      ),
    ).toContain('Replace 3D model');
    const drawing = withClient(
      createElement(PartFileButton, { itemId: 'item', kind: 'drawing', has: false }),
    );
    expect(drawing).toContain('Upload drawing');
    expect(drawing).toContain('accept=".pdf,.png,.jpg,.jpeg"');
  });

  it('refuses a drawing that is not a drawing file', () => {
    expect(partFileRefusal('drawing', { name: 'part.PDF', size: 10 })).toBeNull();
    expect(partFileRefusal('drawing', { name: 'part.step', size: 10 })).toBe(
      'Choose a PDF, PNG or JPG file.',
    );
  });

  it('says over the viewer that the model does not match the drawing, with both sizes and the way to replace either file', () => {
    const geometry = {
      state: 'native' as const,
      says: '',
      modelAgainstDrawing: {
        agrees: false,
        drawingMm: [16, 80, 120],
        modelMm: [50, 200, 300],
        says: '',
      },
    };
    const markup = withClient(
      createElement(ModelDrawingMismatch, { itemId: 'item', geometry }),
    );
    expect(markup).toContain('role="alert"');
    expect(markup).toContain('The 3D model does not match the drawing');
    expect(markup).toContain('Model 50 × 200 × 300 mm · Drawing 16 × 80 × 120 mm');
    expect(markup).toContain('Replace 3D model');
    expect(markup).toContain('Replace drawing');
  });

  it('says nothing when they agree, or when there is nothing to compare', () => {
    const agreeing = {
      state: 'native' as const,
      says: '',
      modelAgainstDrawing: {
        agrees: true,
        drawingMm: [16, 80, 120],
        modelMm: [16, 80, 120],
        says: '',
      },
    };
    expect(
      withClient(
        createElement(ModelDrawingMismatch, { itemId: 'item', geometry: agreeing }),
      ),
    ).toBe('');
    expect(
      withClient(
        createElement(ModelDrawingMismatch, {
          itemId: 'item',
          geometry: { state: 'drawing_only', says: '', modelAgainstDrawing: null },
        }),
      ),
    ).toBe('');
    expect(
      withClient(
        createElement(ModelDrawingMismatch, { itemId: 'item', geometry: undefined }),
      ),
    ).toBe('');
  });
});
