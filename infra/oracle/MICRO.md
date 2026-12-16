# Running production on two small Always Free servers

Two `VM.Standard.E2.1.Micro` servers (1 GB RAM, 1/8 core with bursts, 50 GB disk each; free forever, two per tenancy). Used while the 4-core ARM server
(`vm.sh`) has no capacity; when it appears, move there (same compose files, same scripts).

| Server | Runs | Memory ceilings |
|---|---|---|
| app (micro-1) | Postgres, PostgREST, backend, frontend, cloudflared | 300 + 96 + 420 + 200 + 64 MB, plus 4 GB swap |
| engines (micro-2) | CAD engine (it reads board files too), one loopback forwarder | 900 + 16 MB |

The engines stay on the private `internal` network (no route out, none in). A forwarder container on `internal` + `edge` publishes the engine on the
engine server's **loopback only**; an SSH tunnel from the app server (a key that may forward exactly that loopback port, nothing else) carries it. No
new port is open on either server or in the cloud firewall (SSH only). Oracle's Ubuntu image rejects every host-bound connection but SSH; the one
rule `micro-deploy.sh` adds lets only Docker's private networks (172.16.0.0/12) reach the tunnel port.

## Build, ship, start (nothing public changes)
```
DOCKER_DEFAULT_PLATFORM=linux/amd64 docker compose -p emithran-amd64 -f docker-compose.prod.yml -f docker-compose.data.yml --env-file <env> build backend frontend cad-engine
export APP_HOST=<ip> ENGINE_HOST=<ip> ENGINE_PRIVATE_IP=<10.x>
infra/oracle/micro-deploy.sh engines      # engine server
infra/oracle/micro-deploy.sh app          # app server: Postgres, tunnel to the engines, images
infra/oracle/micro-db.sh                  # rehearsal copy of the database + row-count proof; starts PostgREST
ssh ubuntu@$APP_HOST 'cd /opt/emithran && docker compose -p emithran-prd -f docker-compose.prod.yml -f docker-compose.data.yml -f docker-compose.micro-app.yml --env-file env/prd.env up -d --no-build backend frontend'
infra/oracle/micro-deploy.sh status
```
Check: `GET /api/health/ready` inside the backend container answers 200 with database and cadEngine "up".

## Releases
`infra/oracle/micro-release.sh <git-ref>` (settings in `~/.emithran/micro.env`; `DRY_RUN=1` prints the plan after read-only checks). It builds the amd64
images from `git archive <ref>`, ships only what changed, keeps what runs now as `good-<old sha>`, runs the release's migrations through an encrypted SSH
forward, updates the engines then the web tier (each waits for its health checks), and checks the public site. Any failure after the images were shipped
puts the last good images back by itself. Postgres and the tunnel connector are never restarted by a release.

## Moving hosts
Production moved from the developer Mac to these servers on 2026-11-11. For a later move (to the ARM server), keep the order that move used: stop the
old tunnel connector FIRST, then the old backend and frontend, copy the database one last time (`RESET=1 micro-db.sh`, proven table by table), then
start the new backend, frontend and connector, and check the public URL. The tunnel connector (`cloudflared`, same token on both hosts) decides which
copy of the data the public sees; two at once would split traffic between an old and a new copy.

## Rollback (seconds)
The old host's containers are stopped, never removed. On the app server `docker stop emithran-prd-cloudflared-1`, then on the old host `docker start`
its postgres, backend, frontend and cloudflared. Anything written on the new server after the cutover is not on the old host: copy it back first if
the window was long.
