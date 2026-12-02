import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { loadYaml } from './load-yaml'

// The customer-premises override (docker-compose.onprem.yml, docs/runbooks/onprem-install.md): no tunnel, one hardened TLS proxy
// as the only container that publishes ports.
const read = (file: string) => fs.readFileSync(path.resolve(process.cwd(), file), 'utf8')

interface Service {
  profiles?: string[]
  ports?: string[]
  read_only?: boolean
  cap_drop?: string[]
  security_opt?: string[]
  networks?: string[]
}
const onprem = (loadYaml(read('docker-compose.onprem.yml')) as { services: Record<string, Service> }).services
const prod = (loadYaml(read('docker-compose.prod.yml')) as { services: Record<string, Service> }).services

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
    expect(proxy.networks).toEqual(['edge'])
    for (const [name, service] of Object.entries(prod)) expect(service.ports, name).toBeUndefined()
  })

  it('proxies only the frontend and overwrites the client address header', () => {
    const caddyfile = read('infra/onprem/Caddyfile')
    expect(caddyfile).toContain('reverse_proxy frontend:3000')
    expect(caddyfile).toContain('header_up CF-Connecting-IP {remote_host}')
    expect(caddyfile).not.toMatch(/backend:4000|cad-engine/)
  })
})
