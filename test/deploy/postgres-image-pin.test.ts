import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

// One Postgres image for everything that talks to a database: the data tier (docker-compose.data.yml) and every script that dumps,
// loads or tests with a Postgres of its own. They once differed (the compose file was bumped to 17.12, the scripts stayed on 17.11),
// and the difference was not harmless: a 17.11 pg_dump copies the internal column options of a 17.12 server into its dump, and no
// 17.11 server loads that dump. A backup taken that way only failed when someone tried to restore it.
const read = (file: string) => fs.readFileSync(path.resolve(process.cwd(), file), 'utf8')
const PIN = /postgres:[0-9][0-9a-z.-]*@sha256:[0-9a-f]{64}/g

/** Every .sh and .yml of the folders that hold scripts, workflows and compose files. */
function scripts(entry: string): string[] {
  const full = path.resolve(process.cwd(), entry)
  if (!fs.existsSync(full)) return []
  if (fs.statSync(full).isFile()) return /\.(sh|ya?ml)$/.test(entry) ? [entry] : []
  return fs
    .readdirSync(full, { withFileTypes: true })
    .filter((child) => !(child.isDirectory() && ['node_modules', 'dist', '.next', 'target'].includes(child.name)))
    .flatMap((child) => scripts(path.join(entry, child.name)))
}

describe('the Postgres image', () => {
  const dataTier = /^ {2}postgres:\n(?:.*\n)*? {4}image: (\S+)/m.exec(read('docker-compose.data.yml'))?.[1]
  const rootCompose = fs.readdirSync(process.cwd()).filter((name) => /^docker-compose.*\.ya?ml$/.test(name))
  const pinned = [...rootCompose, ...scripts('backend/scripts'), ...scripts('backend/test'), ...scripts('infra'), ...scripts('scripts'), ...scripts('.github/workflows')]
    .flatMap((file) => (read(file).match(PIN) ?? []).map((image) => ({ file, image })))

  it('the data tier pins its Postgres by digest', () => {
    expect(dataTier).toMatch(/^postgres:17-alpine@sha256:[0-9a-f]{64}$/)
  })

  const tag = (image: string) => image.slice(0, image.indexOf('@'))
  const sameMajor = pinned.filter(({ image }) => tag(image) === tag(dataTier ?? ''))

  it('is the same image wherever it is pinned: a script never dumps or loads with another version than the server runs', () => {
    expect(sameMajor.length).toBeGreaterThan(10)
    expect(sameMajor.filter(({ image }) => image !== dataTier)).toEqual([])
  })

  // The one other Postgres is the next major, for the upgrade rehearsal (backend/test/pg-major-upgrade, infra/oracle/pg-major-upgrade.sh).
  it('any other pinned Postgres is the upgrade target: a newer major, the same image in every place', () => {
    const others = pinned.filter(({ image }) => tag(image) !== tag(dataTier ?? ''))
    const major = (image: string) => Number(/^postgres:(\d+)/.exec(image)?.[1])
    expect(others.filter(({ image }) => !(major(image) > major(dataTier ?? '')))).toEqual([])
    expect(new Set(others.map(({ image }) => image)).size).toBeLessThanOrEqual(1)
  })

  it('the scripts a restore depends on are among them', () => {
    const files = new Set(sameMajor.map(({ file }) => file))
    for (const file of ['backend/scripts/baseline-dump.sh', 'backend/scripts/baseline-load.sh', 'backend/scripts/restore-check.sh', 'infra/onprem/customer-database.sh', '.github/workflows/ops.yml']) {
      expect(files.has(file), file).toBe(true)
    }
  })
})
