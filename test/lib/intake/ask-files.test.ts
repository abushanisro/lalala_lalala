import { describe, expect, it } from 'vitest'

import { askCannotRead } from '@/lib/intake/plan'

describe('askCannotRead', () => {
  it('lets Ask take drawings and pictures', () => {
    expect(askCannotRead([])).toBeNull()
    expect(askCannotRead(['part.pdf', 'photo.PNG'])).toBeNull()
  })

  it('refuses a zip or a STEP file by name, and says where it belongs', () => {
    expect(askCannotRead(['parts.zip'])).toMatch(/not parts\.zip.*Build or Plan/)
    expect(askCannotRead(['a.step', 'b.stp'])).toMatch(/2 files \(a\.step, b\.stp\)/)
  })

  it('names only what it cannot read when a drawing comes with a zip', () => {
    expect(askCannotRead(['drawing.pdf', 'parts.zip'])).toMatch(/not parts\.zip/)
  })
})
