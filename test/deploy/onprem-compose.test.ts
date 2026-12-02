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
