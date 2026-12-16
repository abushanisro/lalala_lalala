import { describe, expect, it } from 'vitest'

import { drawingHasUnreadSheets, drawingSheetsText, type DrawingDocument, type DrawingPageClass } from '@/lib/api/drawing-models'

const page = (n: number, kind: DrawingPageClass, pxPerMm: number | null = null) => ({
  page: n, class: kind, readable: kind === 'vector' || kind === 'mixed', pxPerMm: kind === 'bitmap' ? pxPerMm ?? 11.8 : null, sheet: null,
})
const doc = (...kinds: DrawingPageClass[]): DrawingDocument => ({ pageCount: kinds.length, read: 1, pages: kinds.map((kind, i) => page(i + 1, kind)) })

describe("what the page says of a drawing's sheets", () => {
  it('says nothing for one sheet of CAD lines, with or without pictures beside them, or with no record', () => {
    expect(drawingSheetsText(doc('vector'))).toBeNull()
    expect(drawingSheetsText(doc('mixed'))).toBeNull()
    expect(drawingSheetsText(null)).toBeNull()
    expect(drawingSheetsText(undefined)).toBeNull()
    expect(drawingHasUnreadSheets(doc('vector'))).toBe(false)
    expect(drawingHasUnreadSheets(null)).toBe(false)
  })

  it('says what one sheet is when it cannot be read', () => {
    expect(drawingSheetsText(doc('bitmap'))).toBe('The sheet is a picture (about 12 pixels per mm of paper).')
    expect(drawingSheetsText(doc('outlined'))).toBe('The sheet has lines but no text.')
    expect(drawingSheetsText(doc('text_only'))).toBe('The sheet is text only.')
    expect(drawingSheetsText(doc('blank'))).toBe('The sheet is blank.')
  })

  it('says that every sheet of a set is a picture, with the pixels per millimetre of the coarsest and the finest', () => {
    const set = doc('bitmap', 'bitmap', 'bitmap', 'bitmap', 'bitmap', 'bitmap', 'bitmap', 'bitmap', 'bitmap', 'bitmap')
    set.pages = set.pages.map(p => (p.page === 1 ? { ...p, pxPerMm: 7.089 } : p))
    expect(drawingSheetsText(set)).toBe('All 10 sheets are pictures (about 7 to 12 pixels per mm of paper).')
    expect(drawingHasUnreadSheets(set)).toBe(true)
  })

  it('lists a mixed set sheet by sheet and says the model is built from one sheet only', () => {
    expect(drawingSheetsText(doc('vector', 'bitmap', 'vector', 'text_only')))
      .toBe('4 sheets: sheets 1 and 3 have drawn lines; sheet 2 is a picture (about 12 pixels per mm of paper); sheet 4 is text only. The model is built from sheet 1 only: the other sheets are not checked against it.')
    expect(drawingSheetsText(doc('vector', 'vector', 'vector', 'vector')))
      .toBe('All 4 sheets have drawn lines. The model is built from sheet 1 only: the other sheets are not checked against it.')
    expect(drawingSheetsText(doc('vector', 'vector', 'vector', 'bitmap', 'vector')))
      .toBe('5 sheets: sheets 1 to 3 and 5 have drawn lines; sheet 4 is a picture (about 12 pixels per mm of paper). The model is built from sheet 1 only: the other sheets are not checked against it.')
  })

  it('does not hold a blank second sheet against the model', () => {
    expect(drawingSheetsText(doc('vector', 'blank'))).toBe('2 sheets: sheet 1 has drawn lines; sheet 2 is blank.')
    expect(drawingHasUnreadSheets(doc('vector', 'blank'))).toBe(false)
    expect(drawingHasUnreadSheets(doc('vector', 'text_only'))).toBe(true)
  })

  it('does not speak of a model when the sheet it would be built from cannot be read', () => {
    expect(drawingSheetsText(doc('bitmap', 'vector'))).toBe('2 sheets: sheet 2 has drawn lines; sheet 1 is a picture (about 12 pixels per mm of paper).')
  })

  it('says how many sheets of a very long file were not looked at', () => {
    const long: DrawingDocument = { ...doc('vector', 'vector'), pageCount: 300 }
    expect(drawingSheetsText(long)).toBe('300 sheets: sheets 1 and 2 have drawn lines; 298 more were not looked at. The model is built from sheet 1 only: the other sheets are not checked against it.')
    expect(drawingHasUnreadSheets(long)).toBe(true)
  })
})
