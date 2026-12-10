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

  it('a customer server sends no drawing or picture to the AI service, and does not search the web, unless its env file says so', () => {
    expect(onprem.backend?.environment?.AI_SEND_FILES).toBe('${AI_SEND_FILES:-false}')
    expect(onprem.backend?.environment?.INTAKE_WEB_RESEARCH).toBe('${INTAKE_WEB_RESEARCH:-off}')
    expect(value('AI_SEND_FILES')).toBe('false')
    expect(value('INTAKE_WEB_RESEARCH')).toBe('off')
  })

  it('the hosted stack hands both settings to the backend with today\'s behaviour as the default', () => {
    expect(prod.backend?.environment?.AI_SEND_FILES).toBe('${AI_SEND_FILES:-true}')
    expect(prod.backend?.environment?.INTAKE_WEB_RESEARCH).toBe('${INTAKE_WEB_RESEARCH:-on}')
  })

  it('the runbook says what leaves the server in each setting', () => {
    const runbook = read('docs/runbooks/onprem-install.md')
    expect(runbook).toContain('## What leaves the server')
    for (const setting of ['AI_SEND_FILES', 'INTAKE_WEB_RESEARCH', 'AI_DISABLED']) expect(runbook).toContain(setting)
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
    // Named is not enough: the runbook says "fill every REPLACE_ME", so a required setting left as a blank line is one the
    // installer is never told to fill (DB_JWT_SECRET was). Only the organization's id is blank on purpose: people.sh prints it.
    const merged = new Map<string, string>()
    for (const file of ['env/prd.env.example', 'env/onprem.env.example']) {
      for (const [, name, value] of read(file).matchAll(/^([A-Z0-9_]+)=(.*)$/gm)) merged.set(name ?? '', value ?? '')
    }
    expect(required.filter((name) => (merged.get(name) ?? '') === '')).toEqual(['SINGLE_ORGANIZATION_ID'])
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

// A customer's server backs itself up every night (infra/onprem/backup.sh, by a systemd timer) and the backup is proven to restore
// (infra/onprem/restore-drill.sh). Both are run on real databases by infra/onprem/backup.test.sh in CI; the file store's side is
// backend/src/common/storage/file-store-mirror.ts with its own tests. Here: the rules a change to the scripts must not break.
describe("the backup of a customer's server", () => {
  const backup = read('infra/onprem/backup.sh')
  const drill = read('infra/onprem/restore-drill.sh')
  const timer = read('infra/onprem/install-backup-timer.sh')
  const code = (script: string) => script.split('\n').filter((line) => !line.trimStart().startsWith('#')).join('\n')

  it('nothing reaches the backup disk unencrypted: every archive is written by the one function that encrypts', () => {
    expect(backup).toContain('age -r "$recipient" > "$partial"')
    // the only redirections into the backup folder are that one and nothing else; an archive gets its name by a rename
    const writes = code(backup).match(/>\s*"\$backup_dir[^"]*"/g) ?? []
    expect(writes).toEqual([])
    expect(backup).toContain('mv "$partial" "$backup_dir/$name"')
    expect(backup.match(/\| encrypt_to "/g)).toHaveLength(2)
    expect(backup).toMatch(/grep -Eq '\^age1\[0-9a-z\]\{20,\}\$' \|\| \{ echo "BACKUP_AGE_RECIPIENT/)
  })

  it('it reads the env file as text, never makes the backup folder, and leaves no unencrypted database copy behind', () => {
    expect(code(backup)).not.toMatch(/(^|\s)(source|\.)\s+"?\$?\{?env_file|set -a/m)
    expect(code(backup)).not.toMatch(/mkdir[^\n]*\$backup_dir/)
    expect(backup).toContain('rm -rf "$work/db"   # the unencrypted copy does not stay')
    expect(backup).toContain('chmod 700 "$work"')
  })

  it('the database is dumped with the Postgres version the server runs, and loaded with it', () => {
    expect(backup).toContain(`POSTGRES_IMAGE="$(docker inspect "$pg" --format '{{.Config.Image}}')"; export POSTGRES_IMAGE`)
    expect(backup.indexOf('export POSTGRES_IMAGE')).toBeLessThan(backup.indexOf('baseline-dump.sh "postgres://'))
    expect(read('infra/onprem/load-database.sh')).toContain(`POSTGRES_IMAGE="\${POSTGRES_IMAGE:-$(docker inspect "$pg" --format '{{.Config.Image}}')}"; export POSTGRES_IMAGE`)
    expect(drill).toContain(`IMAGE="$(docker inspect "$running" --format '{{.Config.Image}}')"`)
    expect(drill).toContain('export POSTGRES_IMAGE="$IMAGE"')
  })

  it('old archives go but the newest of each kind stays, and the heartbeat is the last thing a complete run does', () => {
    expect(backup).toContain('! -name "$newest" -mtime +"$keep_days" -print -delete')
    const heartbeat = backup.indexOf('curl -fsS -m 15 "$heartbeat"')
    expect(heartbeat).toBeGreaterThan(backup.indexOf('-print -delete'))
    expect(heartbeat).toBeGreaterThan(backup.lastIndexOf('encrypt_to "'))
    expect(backup.indexOf('echo "backup ok:')).toBeGreaterThan(heartbeat)
  })

  it('the files are mirrored in the backend\'s own container, as the user who runs the backup, and never printed by key', () => {
    expect(backup).toMatch(/run --rm --no-deps -T --user "\$\(id -u\):\$\(id -g\)" -v "\$work\/files-mirror":\/mirror backend node dist\/cli\/file-store-backup\.js mirror \/mirror/)
    const cli = read('backend/src/cli/file-store-backup.ts')
    expect(cli).not.toMatch(/\.key\b/)
    expect(cli).not.toMatch(/console\./)
  })

  it('the drill never touches the server: it loads into a container of its own, with no published port, and removes what it decrypted', () => {
    expect(drill).toContain('name="restore-drill-$$"')
    expect(drill).toContain('PG_CONTAINER="$name" PG_HOST="$name" DOCKER_NETWORK="$name" ENV_FILE="$work/drill.env" bash infra/onprem/load-database.sh')
    expect(code(drill)).not.toMatch(/docker compose|-p \d|--publish/)
    // every psql of the drill is in its own container
    expect((code(drill).match(/docker exec[^\n]*/g) ?? []).every((line) => line.includes('"$name"'))).toBe(true)
    expect(drill).toMatch(/trap '[^']*rm -rf "\$work"' EXIT/)
  })

  it('the timer runs the backup as the user who installed it and makes up a night the server was off', () => {
    expect(timer).toContain('User=$(id -un)')
    expect(timer).toContain('ExecStart=/bin/bash $app/infra/onprem/backup.sh')
    expect(timer).toContain('Persistent=true')
  })

  it('the scripts are executable, CI runs them on a real database, and the template, the ignore file and the runbook know them', () => {
    for (const script of ['backup.sh', 'restore-drill.sh', 'install-backup-timer.sh', 'backup.test.sh']) {
      expect(fs.statSync(path.resolve(process.cwd(), 'infra/onprem', script)).mode & 0o111, script).not.toBe(0)
    }
    expect(read('.github/workflows/ci.yml')).toContain('bash infra/onprem/backup.test.sh')
    const template = read('env/onprem.env.example')
    expect(template).toMatch(/^BACKUP_DIR=\S+$/m)
    expect(template).toMatch(/^BACKUP_KEEP_DAYS=\d+$/m)
    expect(read('env/prd.env.example')).toMatch(/^BACKUP_AGE_RECIPIENT=REPLACE_ME$/m)
    expect(read('.gitignore')).toMatch(/^\/backup-work\/$/m)
    const runbook = read('docs/runbooks/onprem-install.md')
    for (const text of ['infra/onprem/install-backup-timer.sh', 'infra/onprem/restore-drill.sh <key file>', 'infra/onprem/load-database.sh restore/db', 'backend node dist/cli/file-store-backup.js restore /restore --apply']) {
      expect(runbook, text).toContain(text)
    }
  })
})

// A customer's server cannot be seen from outside their network, so it reports outward itself (infra/onprem/health-signal.sh, every
// five minutes). What it finds and sends is proven by infra/onprem/health-signal.test.sh in CI, with a stand-in app behind the real
// proxy configuration; here: the rules a change to the script must not break.
describe("the health signal of a customer's server", () => {
  const signal = read('infra/onprem/health-signal.sh')
  const timer = read('infra/onprem/install-health-timer.sh')
  const code = signal.split('\n').filter((line) => !line.trimStart().startsWith('#')).join('\n')

  it('checks the five things that fail quietly', () => {
    expect(signal).toContain('checks="${HEALTH_CHECKS:-app site certificate disk backup}"')
    for (const check of ['app)', 'site)', 'certificate)', 'disk)', 'backup)']) expect(code, check).toContain(`    ${check}`)
  })

  it('the site is asked as a workstation asks it: over HTTPS, with the certificate verified against their authority', () => {
    expect(code).toContain('--cacert "$cert_dir/ca.pem" --resolve "$site:$site_port:127.0.0.1" "https://$site:$site_port/api/health/ready"')
    expect(code).not.toMatch(/curl[^\n]*(\s-k\s|--insecure)/)
  })

  it('all well is one plain call; a failure is reported to <address>/fail and ends the run with an error', () => {
    expect(code).toContain('curl -fsS -m 15 -o /dev/null "$url"')
    expect(code).toContain('curl -fsS -m 15 -o /dev/null --data-binary @- "$url/fail"')
    expect(code.indexOf('if [ -z "$failed" ]; then')).toBeLessThan(code.indexOf('"$url/fail"'))
    expect(code.trimEnd().endsWith('exit 1')).toBe(true)
  })

  it('reads the env file as text, and what it reports names no host and no setting value', () => {
    expect(code).not.toMatch(/(^|\s)(source|\.)\s+"?\$?\{?env_file|set -a/m)
    // every reported line is built by bad(): none of them puts the site, the address or a folder of the env file into its text
    const reported = [...code.matchAll(/bad "([^"]*)"/g)].map((match) => match[1] ?? '')
    expect(reported.length).toBeGreaterThan(10)
    expect(reported.filter((text) => /\$\{?(site|url|cert_dir|backup_dir|env_file)\b/.test(text))).toEqual([])
  })

  it('the timer runs it every five minutes as the user who installed it, and refuses to be set up with nowhere to report to', () => {
    expect(timer).toContain('OnCalendar=*:0/5')
    expect(timer).toContain('User=$(id -un)')
    expect(timer).toContain("grep -Eq '^HEALTH_HEARTBEAT_URL=https://.+'")
  })

  it('the scripts are executable, CI runs the test, and the template and the runbook know them', () => {
    for (const script of ['health-signal.sh', 'install-health-timer.sh', 'health-signal.test.sh']) {
      expect(fs.statSync(path.resolve(process.cwd(), 'infra/onprem', script)).mode & 0o111, script).not.toBe(0)
    }
    expect(read('.github/workflows/ci.yml')).toContain('bash infra/onprem/health-signal.test.sh')
    expect(read('env/onprem.env.example')).toMatch(/^HEALTH_HEARTBEAT_URL=$/m)
    const runbook = read('docs/runbooks/onprem-install.md')
    expect(runbook).toContain('infra/onprem/install-health-timer.sh')
    expect(runbook).toContain('## Health signal')
  })
})

// A customer's server is installed and updated by infra/onprem/release.sh, on the server itself, and every compose command goes
// through infra/onprem/compose.sh. The script was rehearsed for real (a first installation, an update, and a release that fails
// and is rolled back); here: the order and the rules a change to it must not break.
describe("a release on a customer's server", () => {
  const release = read('infra/onprem/release.sh')
  const compose = read('infra/onprem/compose.sh')
  const at = (text: string) => {
    const index = release.indexOf(text)
    expect(index, text).toBeGreaterThan(-1)
    return index
  }

  it('one compose command: the project, the three files, the env file, and the server\'s own override last', () => {
    expect(compose).toContain('files=(-f docker-compose.prod.yml -f docker-compose.data.yml)')
    expect(compose).toContain('files+=(-f docker-compose.onprem.yml)')
    expect(compose).toContain('[ ! -f env/onprem.compose.yml ] || files+=(-f env/onprem.compose.yml)')
    expect(compose).toContain('exec docker compose -p "${COMPOSE_PROJECT:-emithran-onprem}" "${files[@]}" --env-file "$env_file" "$@"')
    // no script spells the compose files out again
    for (const script of ['release.sh', 'backup.sh', 'health-signal.sh', 'restore-drill.sh']) {
      expect(read(`infra/onprem/${script}`), script).not.toMatch(/docker compose -p/)
    }
    expect(read('.gitignore')).toMatch(/^\/env\/onprem\.compose\.yml$/m)
    expect(read('.gitignore')).toMatch(/^\/\.release-sha$/m)
  })

  it('the whole script is read before any of it runs: it replaces its own file when it checks the release out', () => {
    expect(release).toMatch(/^main\(\) \{$/m)
    expect(release.trimEnd().endsWith('main "$@"; exit $?')).toBe(true)
  })

  it('checks first and changes nothing until they pass; a dry run stops there', () => {
    const firstChange = at('docker tag "$project-$s:latest" "$project-$s:good-$oldshort"')
    for (const check of [
      'is not a release tag',
      'git status --porcelain --untracked-files=no',
      'only $free GB free on this disk',
      'the database is empty: load it first',
      'SINGLE_ORGANIZATION_ID is not set',
      'no backup is set up',
      'is not healthy: fix that first',
      'if [ "$dry" = 1 ]; then',
    ]) {
      expect(at(check), check).toBeLessThan(firstChange)
    }
    expect(at('git checkout --quiet --detach "$sha"')).toBeGreaterThan(firstChange)
  })

  it('builds beside the running release, then backs up, then migrates, and only then replaces anything', () => {
    const build = at('compose build "${built[@]}"')
    const backup = at('BACKUP_PARTS=database bash infra/onprem/backup.sh')
    const migrate = at('scripts/migrate.ts --env prd --env-file /release/migrate.env --confirm')
    const start = at('compose up -d --no-build --wait --wait-timeout 300 > "$work/up.log"')
    expect(build).toBeLessThan(backup)
    expect(backup).toBeLessThan(migrate)
    expect(migrate).toBeLessThan(start)
    // a failure before the start puts the files and image names back and leaves the old release running
    expect(release.match(/\{ (?:tail -30 "\$work\/build\.log" >&2; )?put_back; echo "[^"]*(nothing was replaced)/g)).toHaveLength(3)
  })

  it('migrations run in a container, from a read-only copy of the release: nothing is installed on the server or written to its disk', () => {
    expect(release).toContain('git archive "$sha" backend | tar -x -C "$work/export"')
    expect(release).toContain('--user "$(id -u):$(id -g)"')
    expect(release).toContain('-v "$work/export/backend":/release/backend:ro -v "$work/migrate.env":/release/migrate.env:ro')
    expect(release).toContain("cp -R /release/backend /tmp/backend && cd /tmp/backend && npm ci")
  })

  it('a release is carried out by its own copy of the script, not by the one of the release before it', () => {
    const own = at('RELEASE_OWN_SCRIPT_OF="$sha" RELEASE_OWN_SCRIPT_FILE="$own" exec bash "$own" "$@"')
    expect(at('git show "$sha:infra/onprem/release.sh" > "$own"')).toBeLessThan(own)
    // before anything else is decided or changed
    expect(own).toBeLessThan(at('git status --porcelain --untracked-files=no'))
    expect(release).toContain('cd "${RELEASE_APP_DIR:-$(dirname "$0")/../..}"')
  })

  it('a release that does not come up healthy is rolled back by itself, and only a healthy one is recorded', () => {
    const rollback = at('rollback() {')
    expect(at('compose up -d --no-build --wait --wait-timeout 300 > "$work/up.log" 2>&1 || { tail -15 "$work/up.log" >&2; rollback; }')).toBeGreaterThan(rollback)
    expect(at('[ -n "$ok" ] || { sed \'s/^/   /\' "$work/health.log" >&2; rollback; }')).toBeGreaterThan(rollback)
    expect(at('printf \'%s\\n\' "$sha" > .release-sha')).toBeGreaterThan(at('[ -n "$ok" ] ||'))
    expect(release).toContain('HEALTH_SILENT=1 HEALTH_CHECKS="app site" bash infra/onprem/health-signal.sh')
    // a first installation has no bucket in its file store, and readiness says "not ready" without one: made before the checks
    const bucket = at('backend node dist/cli/file-store-backup.js bucket')
    expect(bucket).toBeGreaterThan(at('compose up -d --no-build --wait --wait-timeout 300 > "$work/up.log"'))
    expect(bucket).toBeLessThan(at('for i in $(seq 1 24); do if healthy'))
  })

  it('the scripts are executable and the runbook installs and updates with them', () => {
    for (const script of ['release.sh', 'compose.sh']) {
      expect(fs.statSync(path.resolve(process.cwd(), 'infra/onprem', script)).mode & 0o111, script).not.toBe(0)
    }
    const runbook = read('docs/runbooks/onprem-install.md')
    expect(runbook).toContain('infra/onprem/compose.sh --data-tier up -d postgres storage')
    expect(runbook).toContain('infra/onprem/release.sh <tag>')
    expect(runbook).toContain('## Releases')
    expect(runbook).not.toContain('docker compose -p')
  })
})

