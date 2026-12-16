import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { OPTIONAL_MODULES } from '@/lib/features/modules'

// One setting (DISABLED_MODULES) names the modules for the browser bundle and for the backend, and each side refuses a name it does not
// know. The two lists are separate files (the frontend image has no backend folder), so this holds them equal: a module added to one
// side only would stop the other from starting, or leave it on there.
const read = (file: string): string => fs.readFileSync(path.resolve(process.cwd(), file), 'utf8')

function backendModules(): string[] {
  const source = read('backend/src/common/modules/optional-module.ts')
  const list = /export const OPTIONAL_MODULES = \[([\s\S]*?)\] as const/.exec(source)?.[1]
  if (list == null) throw new Error('backend/src/common/modules/optional-module.ts no longer declares OPTIONAL_MODULES as a literal list')
  return [...list.matchAll(/'([^']+)'/g)].map((m) => m[1] ?? '')
}

describe('optional modules, frontend and backend', () => {
  it('name the same modules in the same order', () => {
    expect(backendModules()).toEqual([...OPTIONAL_MODULES])
  })
})
