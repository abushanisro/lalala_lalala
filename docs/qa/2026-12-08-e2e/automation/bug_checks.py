"""Regression checks for the bugs found in the 2026-12-03 end-to-end QA pass.

Each check states the CORRECT behaviour, so it FAILS while the bug is present and passes once it is fixed.
Runs against a LOCAL backend with the development auth bypass on (APP_ENV=local, ALLOW_DEV_AUTH_BYPASS=true).
It refuses any other base URL. The one write it makes (BUG-03) is deleted again at once.

    python3 -I docs/qa/2026-12-03-e2e/automation/bug_checks.py [--base http://localhost:4000]
"""
import json, sys, urllib.request, urllib.error

BASE = sys.argv[sys.argv.index('--base') + 1] if '--base' in sys.argv else 'http://localhost:4000'
if not BASE.startswith(('http://localhost', 'http://127.0.0.1')):
    sys.exit('Refusing: these checks run against a local backend only.')
API = BASE + '/api/v1'


def call(method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(API + path, data=data, method=method, headers={'content-type': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw)
        except Exception:
            return e.code, raw.decode('utf8', 'replace')


results = []


def check(bug_id, title, ok, evidence):
    results.append((bug_id, ok))
    print(f"{'PASS' if ok else 'FAIL'}  {bug_id}  {title}\n      {evidence}")


# BUG-01: GET /supplier-evaluation-groups embeds projects!inner(name) but no foreign key links the tables.
s, b = call('GET', '/supplier-evaluation-groups')
check('BUG-01', 'All supplier evaluation groups can be listed', s == 200, f'{s} {str(b)[:160]}')

# BUG-02: Project Reports pass the user id as the database access token.
s, projects = call('GET', '/projects')
items = projects.get('data', projects) if isinstance(projects, dict) else projects
items = items.get('projects', items.get('items', [])) if isinstance(items, dict) else items
pid = items[0]['id'] if items else None
if pid:
    for ep in ('balloon-diagrams', 'inspection-report', 'full-report'):
        s, b = call('GET', f'/project-reports/projects/{pid}/{ep}')
        check('BUG-02', f'Project report {ep} loads', s == 200, f'{s} {str(b)[:160]}')
else:
    check('BUG-02', 'Project reports load', False, 'no project visible to the bypass account; cannot check')

# BUG-03: a whitespace-only project name is accepted.
s, b = call('POST', '/projects', {'name': '   '})
created = (b.get('data', b) if isinstance(b, dict) else {}) or {}
if s in (200, 201) and created.get('id'):
    call('DELETE', f"/projects/{created['id']}")  # undo the write at once
check('BUG-03', 'A whitespace-only project name is refused', s == 400, f'{s} {str(b)[:160]}')

# BUG-06: internal database errors reach the client in the error detail.
leaks = []
for path in ('/quote-rates', '/supplier-evaluation-groups'):
    s, b = call('GET', path)
    text = json.dumps(b) if not isinstance(b, str) else b
    if s >= 500 and any(k in text for k in ('schema cache', 'does not exist', 'relationship between')):
        leaks.append(f'{path} -> {s}')
check('BUG-06', 'Server errors do not expose database internals', not leaks, ', '.join(leaks) or 'no leak seen')

# ENV-01: the database is at the release's migration level (factory_quote_rates is migration 1192).
s, b = call('GET', '/quote-rates?location=USA')
check('ENV-01', 'Quote rates are available (migrations 1186-1202 applied)', s == 200, f'{s} {str(b)[:160]}')

failed = [r for r in results if not r[1]]
print(f"\n{len(results) - len(failed)}/{len(results)} checks pass")
sys.exit(1 if failed else 0)
