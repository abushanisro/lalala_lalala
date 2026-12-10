import sys
import time, urllib.request, urllib.error, statistics
eps=['/api/v1/machine-rates/picker','/api/v1/bom-items','/api/v1/raw-materials/stock-prices','/api/v1/calculators','/api/v1/projects','/api/v1/machine-rates']
for e in eps:
    ts=[];n=0;bad=0
    for i in range(15):
        t=time.time()
        try: r=urllib.request.urlopen((sys.argv[1] if len(sys.argv)>1 else 'http://localhost:4000')+e,timeout=60); b=r.read(); n=len(b)
        except urllib.error.HTTPError as x: bad+=1; continue
        ts.append((time.time()-t)*1000)
    ts.sort(); print(f"{e:40s} size={n/1024:8.0f}KB ok={len(ts)} p50={statistics.median(ts):6.0f}ms p95={ts[max(0,int(len(ts)*0.95)-1)]:6.0f}ms max={ts[-1]:6.0f}ms non2xx={bad}")
