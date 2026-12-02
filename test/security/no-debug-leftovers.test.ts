import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

// What ships: the app and the API. Tests, scripts and build output are not scanned (a script prints to the terminal on purpose).
const ROOTS = ['app', 'components', 'lib', 'proxy.ts', 'backend/src']
const SKIPPED_FOLDERS = new Set(['node_modules', 'test', '__tests__', '__snapshots__', '.next', 'dist'])
const isShippedSource = (file: string): boolean => /\.tsx?$/.test(file) && !/\.(spec|test)\.tsx?$/.test(file) && !file.endsWith('.d.ts')

function shippedSource(entry: string): string[] {
  const stat = fs.statSync(entry)
  if (stat.isFile()) return isShippedSource(entry) ? [entry] : []
  return fs
    .readdirSync(entry, { withFileTypes: true })
    .filter((child) => !(child.isDirectory() && SKIPPED_FOLDERS.has(child.name)))
    .flatMap((child) => shippedSource(path.join(entry, child.name)))
}

const files = ROOTS.flatMap((root) => shippedSource(path.resolve(process.cwd(), root))).map((file) => ({
  name: path.relative(process.cwd(), file),
  lines: fs.readFileSync(file, 'utf8').split('\n'),
}))

/** Every line of shipped source that matches, as `file:line`. */
function linesMatching(pattern: RegExp): string[] {
  return files.flatMap(({ name, lines }) => lines.flatMap((line, index) => (pattern.test(line) ? [`${name}:${index + 1}`] : [])))
}

describe('shipped source carries no debugging leftovers', () => {
  it('scans the app and the API', () => {
    expect(files.length).toBeGreaterThan(1000)
    expect(files.some((f) => f.name.startsWith('backend/src/'))).toBe(true)
    expect(files.some((f) => f.name.startsWith('app/'))).toBe(true)
  })

  it('prints nothing with console.log or console.debug: the API has its logger, the app reports errors with console.error', () => {
    expect(linesMatching(/\bconsole\.(log|debug)\s*\(/)).toEqual([])
  })

  it('has no debugger statement', () => {
    expect(linesMatching(/^\s*debugger\s*;?\s*$/)).toEqual([])
  })
})

// A setting that skips a check is a second way in. The only one is the local development sign-in bypass, and both of its halves refuse
// a production build (backend/src/config/env.validation.ts, lib/auth/dev-bypass.ts). Anything new with such a name fails here, so it
// is decided in review, not found in production.
describe('no environment setting skips a check', () => {
  const REVIEWED = new Set(['ALLOW_DEV_AUTH_BYPASS', 'NEXT_PUBLIC_DEV_AUTH_BYPASS'])
  // The ways the code reads a setting: process.env.NAME, process.env['NAME'], env.NAME, and config.get('NAME') / getOrThrow('NAME').
  const SETTING_READ = /\benv(?:\.|\[['"])([A-Z][A-Z0-9_]*)|\.get(?:OrThrow)?(?:<[^>]*>)?\(\s*['"]([A-Z][A-Z0-9_]*)['"]/g
  const SKIPS_A_CHECK = /BYPASS|DISABLE_AUTH|SKIP_|INSECURE|UNSAFE|NO_AUTH/

  it('reads only the reviewed development bypass', () => {
    const found = new Map<string, string>()
    for (const { name, lines } of files) {
      lines.forEach((line, index) => {
        for (const read of line.matchAll(SETTING_READ)) {
          const setting = read[1] ?? read[2] ?? ''
          if (SKIPS_A_CHECK.test(setting) && !REVIEWED.has(setting) && !found.has(setting)) found.set(setting, `${name}:${index + 1}`)
        }
      })
    }
    expect([...found].map(([setting, where]) => `${setting} (${where})`)).toEqual([])
  })

  it('finds the settings the code does read, so an empty answer above means something', () => {
    const read = new Set(files.flatMap(({ lines }) => lines.flatMap((line) => [...line.matchAll(SETTING_READ)].map((m) => m[1] ?? m[2] ?? ''))))
    for (const known of ['ALLOW_DEV_AUTH_BYPASS', 'NEXT_PUBLIC_DEV_AUTH_BYPASS', 'DISABLED_MODULES', 'POSTGREST_URL']) expect(read).toContain(known)
  })

  it('no longer honours the two switches that were removed', () => {
    expect(linesMatching(/\b(DISABLE_AUTH|BYPASS_CAD_FORMAT_CHECK)\b/)).toEqual([])
  })
})
