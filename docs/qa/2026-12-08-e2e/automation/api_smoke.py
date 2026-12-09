import json, time, urllib.request, urllib.error, sys
BASE=sys.argv[2] if len(sys.argv)>2 else 'http://localhost:4000'
if not BASE.startswith(('http://localhost','http://127.0.0.1')): sys.exit('local only')
d=json.load(open(sys.argv[3] if len(sys.argv)>3 else 'openapi/openapi.json'))
gets=[p for p,v in d['paths'].items() if 'get' in v and '{' not in p]
res=[]
for p in gets:
    t=time.time()
    try:
        r=urllib.request.urlopen(BASE+p, timeout=60); code=r.status; body=r.read()
    except urllib.error.HTTPError as e: code=e.code; body=e.read()
    except Exception as e: code='ERR:'+type(e).__name__; body=b''
    ms=int((time.time()-t)*1000)
    res.append((p,code,ms,len(body),body[:160].decode('utf8','replace')))
json.dump(res,open(sys.argv[1],'w'),indent=1)
for p,c,ms,n,b in res:
    flag='' if c==200 else '  <<'
    print(f'{c}\t{ms}ms\t{n}B\t{p}{flag}' + ('  '+b.replace("\n"," ") if c!=200 else ''))
