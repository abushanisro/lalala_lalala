import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { loadYaml } from './load-yaml'

// The customer-premises override (docker-compose.onprem.yml, docs/runbooks/onprem-install.md): no tunnel, one hardened TLS proxy
// as the only container that publishes ports.
const read = (file: string) => fs.readFileSync(path.resolve(process.cwd(), file), 'utf8')

interface Service {
  image?: string
  profiles?: string[]
  ports?: string[]
  read_only?: boolean
  cap_drop?: string[]
  security_opt?: string[]
  networks?: string[] | Record<string, { aliases?: string[] } | null>
  environment?: Record<string, string>
  secrets?: string[]
  volumes?: string[]
}
interface Compose {
  services: Record<string, Service>
  networks?: Record<string, { internal?: boolean } | null>
  secrets?: Record<string, { file?: string }>
}
const overlay = loadYaml(read('docker-compose.onprem.yml')) as Compose
const onprem = overlay.services
const prod = (loadYaml(read('docker-compose.prod.yml')) as Compose).services
const data = (loadYaml(read('docker-compose.data.yml')) as Compose).services
/** The networks a service names, whichever of the two forms it is written in. */
const networksOf = (service: Service | undefined): string[] => {
  const n = service?.networks
  return Array.isArray(n) ? n : Object.keys(n ?? {})
}

describe('docker-compose.onprem.yml', () => {
  it('turns the Cloudflare tunnel off', () => {
    expect(onprem.cloudflared?.profiles).toEqual(['tunnel'])
  })

  it('has one hardened proxy as the only published ports, none on the app services', () => {
    const proxy = onprem.proxy!
    expect(proxy.ports).toEqual(['80:80', '443:443'])
    expect(proxy.read_only).toBe(true)
    expect(proxy.cap_drop).toEqual(['ALL'])
    expect(proxy.security_opt).toContain('no-new-privileges:true')
    expect(networksOf(proxy).sort()).toEqual(['edge', 'files'])
    expect(proxy.image).toMatch(/@sha256:[0-9a-f]{64}$/)
    for (const [name, service] of Object.entries(prod)) expect(service.ports, name).toBeUndefined()
  })

  it('proxies only the frontend and the file store, and overwrites the client address header', () => {
    const caddyfile = read('infra/onprem/Caddyfile')
    expect(caddyfile).toContain('reverse_proxy frontend:3000')
    expect(caddyfile).toContain('header_up CF-Connecting-IP {remote_host}')
    expect([...caddyfile.matchAll(/reverse_proxy (\S+)/g)].map((m) => m[1]).sort()).toEqual(['frontend:3000', 'storage:8333'])
    expect(caddyfile).not.toMatch(/backend:4000|cad-engine|postgres/)
  })
})

// Stored files (models, drawings) are fetched by signed URL: by browsers, and by the backend and the frontend themselves. On a
// customer's server the file store has no public address of its own, so the proxy serves it under a second host name and all three
// use that one name. Proven with the pinned store and proxy and the backend's own S3 client before this was written.
describe('the file store on a customer server', () => {
  it('is reached through the proxy on a private network of its own, and still publishes nothing', () => {
    expect(networksOf(onprem.storage)).toEqual(['files'])
    expect(networksOf(data.storage)).toEqual(['db'])
    expect(overlay.networks?.files).toEqual({ internal: true })
    expect(onprem.storage?.ports).toBeUndefined()
    expect(data.storage?.ports).toBeUndefined()
  })

  it('has a host name the backend and the frontend resolve to the proxy', () => {
    const edge = (onprem.proxy?.networks as Record<string, { aliases?: string[] }>).edge
    expect(edge?.aliases).toEqual(['${FILES_ADDRESS}'])
    expect(onprem.proxy?.environment?.FILES_ADDRESS).toContain('${FILES_ADDRESS:?')
    // both are on the proxy's network in the base file
    expect(networksOf(prod.backend)).toContain('edge')
    expect(networksOf(prod.frontend)).toContain('edge')
  })

  it('the backend is told to address the bucket as a path: without it the client looks for a host named after the bucket', () => {
    expect(prod.backend?.environment?.S3_FORCE_PATH_STYLE).toBe('${S3_FORCE_PATH_STYLE:-}')
    const template = read('env/onprem.env.example')
    expect(template).toMatch(/^S3_FORCE_PATH_STYLE=true$/m)
    expect(template).toMatch(/^S3_ENDPOINT=https:\/\//m)
    const value = (name: string): string => new RegExp(`^${name}=(.*)$`, 'm').exec(template)?.[1] ?? ''
    expect(value('FILES_ADDRESS')).not.toBe('')
    expect(value('S3_ENDPOINT')).toBe(`https://${value('FILES_ADDRESS')}`)
    expect(value('TRUSTED_STORAGE_HOSTS')).toBe(value('FILES_ADDRESS'))
  })

  it('the backend and the frontend trust the authority of the certificate, handed to them as a secret and not as a host mount', () => {
    for (const name of ['backend', 'frontend']) {
      expect(onprem[name]?.environment?.NODE_EXTRA_CA_CERTS, name).toBe('/run/secrets/tls_ca')
      expect(onprem[name]?.secrets, name).toEqual(['tls_ca'])
      expect(onprem[name]?.volumes, name).toBeUndefined()
    }
    expect(overlay.secrets?.tls_ca?.file).toMatch(/\/ca\.pem$/)
  })

  it('the proxy answers for the file store with one cross-origin header of its own: only the app may read files from a page', () => {
    const caddyfile = read('infra/onprem/Caddyfile')
    expect(caddyfile).toContain('https://{$FILES_ADDRESS} {')
    expect(caddyfile).toContain('header Access-Control-Allow-Origin https://{$SITE_ADDRESS}')
    // the store's own header is dropped: two values and the browser refuses the response
    expect(caddyfile).toContain('header_down -Access-Control-Allow-Origin')
    expect(caddyfile).not.toMatch(/Access-Control-Allow-Origin \*/)
  })
})

// A customer's server serves one organization (SINGLE_ORGANIZATION_ID: nobody creates another, only its members sign in) and its AI
// spend has a monthly limit. Neither may be forgotten, so the stack refuses to start without them. The organization and its people are
// made by infra/onprem/people.sh (proven on a real Postgres by infra/onprem/people.test.sh, run in CI).
describe('one organization and a capped AI spend on a customer server', () => {
  const required = (name: string) => new RegExp(`^\\$\\{${name}:\\?[^}]+\\}$`)
  const template = read('env/onprem.env.example')
  const value = (name: string): string | undefined => new RegExp(`^${name}=(.*)$`, 'm').exec(template)?.[1]

  it('the stack does not start without the organization it serves, nor without an AI budget', () => {
    expect(onprem.backend?.environment?.SINGLE_ORGANIZATION_ID).toMatch(required('SINGLE_ORGANIZATION_ID'))
    expect(onprem.backend?.environment?.AI_MONTHLY_BUDGET_USD).toMatch(required('AI_MONTHLY_BUDGET_USD'))
  })

  it('the hosted stack requires neither: it serves many organizations', () => {
    expect(prod.backend?.environment?.SINGLE_ORGANIZATION_ID).toBeUndefined()
    expect(prod.backend?.environment?.AI_MONTHLY_BUDGET_USD).toBe('${AI_MONTHLY_BUDGET_USD:-}')
  })

  it('the template leaves the organization to be filled in and starts with a budget above zero', () => {
    expect(value('SINGLE_ORGANIZATION_ID')).toBe('')
    expect(Number(value('AI_MONTHLY_BUDGET_USD'))).toBeGreaterThan(0)
  })

  it('the people script is there, is run by CI against a real database, and the runbook uses it', () => {
    expect(fs.statSync(path.resolve(process.cwd(), 'infra/onprem/people.sh')).mode & 0o111).not.toBe(0)
    expect(read('.github/workflows/ci.yml')).toContain('bash infra/onprem/people.test.sh')
    const runbook = read('docs/runbooks/onprem-install.md')
    expect(runbook).toContain('infra/onprem/people.sh create-organization')
    expect(runbook).toContain('infra/onprem/people.sh add')
    // the app cannot create the organization on such a server, so the runbook must not send anyone there to do it
    expect(runbook).not.toMatch(/create their organization/)
  })

  // PROCESS_GROUPS scopes the Master Data pages in the browser bundle AND decides which parts the backend costs at all. One value
  // has to reach both, or the pages would show two families while the API still priced any part as any process.
  it('hands the process groups it costs to the backend as well as to the browser bundle', () => {
    expect(prod.backend?.environment?.PROCESS_GROUPS).toBe('${PROCESS_GROUPS:-}')
    expect(read('docker-compose.prod.yml')).toContain('NEXT_PUBLIC_PROCESS_GROUPS: ${PROCESS_GROUPS:-}')
    // The template limits nothing: every process is shown and costed on a customer's server. A limit is one value in the env file.
    expect(value('PROCESS_GROUPS')).toBe('')
  })

  it('the people script needs no env file and no secret: it finds the database container by its compose labels', () => {
    const script = read('infra/onprem/people.sh')
    expect(script).toContain('label=com.docker.compose.service=postgres')
    expect(script).not.toMatch(/--env-file|PASSWORD|SECRET/)
  })
})

// A customer's starting database is made by infra/onprem/customer-database.sh (reference data plus ONE organization's own rows) and
// loaded on their server by infra/onprem/load-database.sh. What it does to rows is proven on real Postgres containers by
// infra/onprem/customer-database.test.sh, run in CI; here: the list that decides what each table keeps, and that the scripts can
// only ever remove rows from a database they made themselves.
describe("a customer's starting database", () => {
  const rows = read('infra/onprem/customer-database-tables.tsv')
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.startsWith('#'))
    .map((line) => line.split('\t'))
  const classOf = new Map(rows.map(([name, kind]) => [name, kind]))
  const tool = read('infra/onprem/customer-database.sh')
  const loader = read('infra/onprem/load-database.sh')

  it('every line of the list is one table and one of the four classes, and no table is listed twice', () => {
    expect(rows.length).toBeGreaterThan(200)
    for (const row of rows) {
      expect(row).toHaveLength(2)
      expect(row[0]).toMatch(/^[a-z][a-z0-9_]*$/)
      expect(['reference', 'tenant', 'empty', 'special']).toContain(row[1])
    }
    expect(classOf.size).toBe(rows.length)
  })

  // The manifest also names a few tables that no longer exist; those have no line, and a table the database does have but the list
  // lacks stops the tool itself.
  it('every table of the reference data manifest that is listed is kept whole', () => {
    const manifest = JSON.parse(read('backend/migrations/REFERENCE_DATA.json')) as { reference: string[]; shared: Record<string, string> }
    const names = [...manifest.reference, ...Object.keys(manifest.shared)].map((name) => name.replace(/^public\./, ''))
    expect(names.filter((name) => classOf.has(name)).length).toBeGreaterThan(50)
    expect(names.filter((name) => classOf.has(name) && classOf.get(name) !== 'reference')).toEqual([])
  })

  it('the tables that hold an organization and its work are the organization\'s own, never carried whole', () => {
    for (const name of ['workspaces', 'projects', 'boms', 'bom_items', 'process_cost_records', 'raw_material_cost_records', 'cad_uploads']) {
      expect(classOf.get(name), name).toBe('tenant')
    }
    for (const name of ['organizations', 'organization_members', 'authorized_users', 'user_profiles', 'platform_admins', 'schema_migrations']) {
      expect(classOf.get(name), name).toBe('special')
    }
  })

  it('what records people and what they did is not carried', () => {
    for (const name of ['audit_events', 'user_session_activity', 'ai_usage_calls', 'intake_chats', 'vendors', 'vendor_contacts']) {
      expect(classOf.get(name), name).toBe('empty')
    }
  })

  it('rows are removed only inside a container the run itself creates, with no published port', () => {
    // the one place the removing SQL is run: docker exec into the run's own container
    expect(tool).toContain('name="customer-database-$$"')
    expect(tool).toMatch(/cat "\$here\/keep-one-organization\.sql"\n\} \| docker exec -i "\$name" psql/)
    expect(tool.match(/keep-one-organization\.sql/g)).toHaveLength(1)
    expect(tool).not.toMatch(/-p \d|--publish/)
    // the source connection is used by the two read-only steps alone: the baseline of it, and its record of applied migrations
    expect(tool.match(/\$source_url/g)).toHaveLength(2)
    expect(tool).toContain('bash "$scripts/baseline-dump.sh" "$source_url"')
    expect(tool).toMatch(/SRC="\$source_url"[^\n]*\\\\copy \(select name, checksum, applied_at from public\.schema_migrations/)
  })

  it('the tool writes the result only after the three checks, and keeps the removal report out of the folder that is shipped', () => {
    const checks = tool.indexOf('check "rows with no parent in all: 0"')
    expect(tool.indexOf('check "organizations: 1"')).toBeGreaterThan(-1)
    expect(tool.indexOf('check "rows stamped with another organization: 0"')).toBeGreaterThan(-1)
    expect(checks).toBeGreaterThan(-1)
    expect(tool.indexOf('baseline-dump.sh" "$inside" "$out"')).toBeGreaterThan(checks)
    expect(tool).toContain('cp "$work/report.txt" "$out.report.txt"')
    expect(tool).not.toMatch(/report\.txt" "\$out\//)
  })

  it('the loader never empties a database, verifies the files first, and reads the env file as text', () => {
    expect(loader).not.toMatch(/\b(drop|truncate|delete)\b/i)
    expect(loader.indexOf('shasum -a 256 -c SHA256SUMS')).toBeGreaterThan(-1)
    expect(loader.indexOf('shasum -a 256 -c SHA256SUMS')).toBeLessThan(loader.indexOf('baseline-load.sh'))
    expect(loader).not.toMatch(/(^|\s)(source|\.)\s+"?\$env_file/m)
    expect(loader).toContain('label=com.docker.compose.service=postgres')
  })

  // The files of the organization (models, drawings, previews) are not in a database. The tool lists the ones the kept rows name
  // (organization-files.sql, read from the reduced copy), and backend/src/cli/organization-files.ts carries them (file-pack.ts,
  // proven by its own tests in the backend).
  it('the list of files is read from the reduced copy, is covered by the checksums, and stops on an undeclared column', () => {
    expect(tool).toMatch(/docker exec -i "\$name" psql [^\n]*< "\$here\/organization-files\.sql" > "\$out\/files\.txt"/)
    expect(tool).toContain('shasum -a 256 schema_migrations.csv files.txt >> SHA256SUMS')
    const files = read('infra/onprem/organization-files.sql')
    expect(files).toContain("raise exception 'columns that may name a file and are not declared")
    for (const column of ["('bom_items', 'file_3d_path', 'bom-files'", "('cad_uploads', 'storage_path', 'bom-files', 'source_deleted_at')", "('model_previews', 'mesh_path', 'bom-files'"]) {
      expect(files).toContain(column)
    }
  })

  it('the command that carries the files prints counts and reasons, never a key, and is in the image and the runbook', () => {
    const cli = read('backend/src/cli/organization-files.ts')
    // a key carries ids and file names: the only things printed are numbers and the reasons of failures
    expect(cli).not.toMatch(/\.key\b/)
    expect(cli).not.toMatch(/console\./)
    expect(read('backend/package.json')).toContain('"organization-files": "ts-node --transpile-only -r tsconfig-paths/register src/cli/organization-files.ts"')
    const runbook = read('docs/runbooks/onprem-install.md')
    expect(runbook).toContain('npm run organization-files -- export <folder> --apply')
    expect(runbook).toContain('-v <folder>:/pack:ro backend node dist/cli/organization-files.js import /pack --apply')
  })

  // The runbook builds env/onprem.env from the two templates. A setting the stack refuses to start without, and that neither
  // template names, is one the installer only meets as an error on the customer's server (POSTGRES_PASSWORD was one).
  it('the two env templates together name every setting the stack requires, and the loader finds the two it reads', () => {
    const names = (file: string, pattern: RegExp) => new Set([...read(file).matchAll(pattern)].map((match) => match[1]))
    const requiredBy = (file: string) => names(file, /\$\{([A-Z0-9_]+):\?/g)
    const offered = new Set([...names('env/prd.env.example', /^#?\s*([A-Z0-9_]+)=/gm), ...names('env/onprem.env.example', /^#?\s*([A-Z0-9_]+)=/gm)])
    const required = [...requiredBy('docker-compose.prod.yml'), ...requiredBy('docker-compose.data.yml'), ...requiredBy('docker-compose.onprem.yml')]
    expect(required.length).toBeGreaterThan(20)
    expect(required.filter((name) => !offered.has(name))).toEqual([])
    const template = read('env/onprem.env.example')
    expect(template).toMatch(/^POSTGRES_PASSWORD=REPLACE_ME$/m)
    expect(template).toMatch(/^POSTGREST_DB_URI=postgres:\/\/authenticator:REPLACE_ME@postgres:5432\/postgres$/m)
    expect(loader).toContain('setting POSTGRES_PASSWORD')
    expect(loader).toContain('setting POSTGREST_DB_URI')
  })

  it('the scripts are executable, are run by CI on real databases, and the runbook uses them', () => {
    for (const script of ['customer-database.sh', 'load-database.sh', 'customer-database.test.sh']) {
      expect(fs.statSync(path.resolve(process.cwd(), 'infra/onprem', script)).mode & 0o111, script).not.toBe(0)
    }
    expect(read('.github/workflows/ci.yml')).toContain('bash infra/onprem/customer-database.test.sh')
    const runbook = read('docs/runbooks/onprem-install.md')
    expect(runbook).toContain('infra/onprem/customer-database.sh <source-connection-url> <organization-id> <folder>')
    expect(runbook).toContain('infra/onprem/load-database.sh <folder>')
  })
})
