"""Verify the recorded browser sessions offline. No secrets or provider calls required."""
from pathlib import Path
import csv, io, json, math, statistics, sys
from collections import Counter
from datetime import date, timedelta, datetime, timezone
ROOT=Path(__file__).resolve().parents[1]
P=ROOT/'evidence'/'results'
write=sys.argv[1:]==['--write']
assert write or not sys.argv[1:]
assert __debug__, 'Run without -O'
def check(path,data):
    if write:path.write_bytes(data)
    assert path.read_bytes()==data, path
def load(name,n):
    lines=[json.loads(line) for line in (P/(name+'.jsonl')).read_text(encoding='utf-8').splitlines()]
    assert len(lines)==2*n,(name,len(lines))
    for start,end in zip(lines[::2],lines[1::2]):
        assert start['event']=='start' and end['event']!='start' and all(end[k]==v for k,v in start.items() if k!='event')
    assert len({v['at'] for v in lines})==n
    return lines[1::2]
def local(row):
    return datetime.fromisoformat(row['at']).astimezone(timezone(timedelta(hours=8))).strftime('%Y-%m-%d %H:%M:%S')
def summary(rs):
    good=[r for r in rs if r['event']=='verified']
    n=len(good)
    times=sorted(r['total'] for r in good)
    def median(key):
        vals=[r[key] for r in good if r.get(key)!=None]
        return round(statistics.median(vals),2) if vals else None
    return dict(n=len(rs),correct=n,within=sum(r['within2s'] for r in rs),
        med={k:median(k) for k in ('total','asr','model','render','clickReady','wait','offset')},
        max=max(times,default=None),min=min(times,default=None),
        p95=times[math.ceil(n*0.95)-1] if n else None,mean=round(statistics.mean(times),2) if n else None,
        hedged=sum(bool(r.get('network',{}).get('hedged')) for r in rs),
        backupWins=sum(any(w['lane']=='backup' and w.get('selected') for w in r.get('network',{}).get('attempts',[])) for r in rs),
        slowOrFailed=[dict(trial=r['trial'],range=r['range'],ms=r.get('total'),event=r['event']) for r in rs if not r['within2s']])
def table(rs,arms,routes):
    groups={}
    for arm in arms:
        for route in routes:
            subset=[r for r in rs if r['arm']==arm and r['route']==route]
            groups[arm+'-'+route]={**summary(subset),'split':{k:summary([r for r in subset if r['range']==k]) for k in ['month','last7']}}
    return groups
def matched(rs,arms,routes):
    results={}
    if len(arms)==2:
        for route in routes:
            def index(arm):return {(r['trial'],r['range']):r['total'] for r in rs if r['arm']==arm and r['route']==route and r['event']=='verified'}
            a,b=map(index,arms)
            delta=[b[k]-a[k] for k in a.keys()&b.keys()]
            results[route]=dict(second=arms[1],bothCorrect=len(delta),faster=sum(d<0 for d in delta),medianDeltaMs=round(statistics.median(delta),2) if delta else None)
    return results
def verify_call(r,simulated):
    w=r['network']['attempts']
    voice=r['route']=='voice'
    assert len([x for x in w if x['stage']=='asr'])==int(voice)
    assert len([x for x in w if x['stage']=='model']) in (1,2)
    assert r['network']['hedged']==(len(w)==2+int(voice))
    assert sum(bool(x.get('injected')) for x in w)==int(simulated)
    if voice:assert w[0]['stage']=='asr'
    if len(w)==int(voice)+2:assert w[-1]['lane']=='backup'
    if r['event']=='verified':
        assert sum(bool(x.get('selected')) for x in w)==1+int(voice)
        for x in w:
            if x.get('selected'):
                assert x['http']==200 and x['bytes']>0 and x['endMs']>=x['bodyMs']>=x['headersMs']>=0
                assert x['connection'] in ['prepared','reused','cold'] and not x.get('injected')
        if simulated:assert w[-1]['selected'] and w[int(voice)]['error']=='cancelled'
        assert abs(r['network']['elapsedMs']-r['model']-(r['asr'] or 0))<50
totals=Counter()
with (ROOT/'data'/'sales.csv').open(encoding='utf-8-sig',newline='') as f:
    raw=list(csv.DictReader(f))
    assert len(raw)==120
    for row in raw:totals[row['date']]+=int(row['sales_fen'])
assert sorted(totals)==[(date(2026,6,1)+timedelta(days=i)).isoformat() for i in range(30)]
assert sum(totals.values())==30674904 and sum(totals[d] for d in sorted(totals)[-7:])==8404725
cases=[('compare01',4,'AR'),('compare02',6,'AR'),('early01',4,'RE'),('rescue01',1,'R'),('rescue02',1,'E'),
       ('final01',2,'R'),('final02',1,'E')]
results={}
normal=[]
sheet=io.StringIO(newline='')
out=csv.writer(sheet)
out.writerow(['批次','类型','北京时间_开始','轮','版本','输入','范围','状态','点数','2秒内正确','总计_ms','ASR_ms','分类含等待_ms','A2UI_ms','补发','采用连接','采用请求_发出_ms','采用请求_响应头_ms','采用请求_正文_ms','合成尾音距点击估计_ms'])
for name,n,arms in cases:
    routes=['voice'] if 'E' in arms else ['text','voice']
    induced=name.startswith('rescue')
    rows=load(name,2*n*len(arms)*len(routes))
    if name in ['compare02','early01','final01']:
        normal.extend(r for r in rows if r['arm']=='R')
    schedule=[]
    for i in range(1,n+1):
        for route in routes[::1 if i%2 else -1]:
            for ix in ([0,1] if i%2 else [1,0]):
                for arm in arms[::1 if (i+ix+int(route=='voice'))%2 else -1]:
                    schedule.append((i,arm,route,['month','last7'][ix]))
    assert schedule==[(r['trial'],r['arm'],r['route'],r['range']) for r in rows]
    rev={a:1 for a in arms}
    for r in rows:
        a=r['arm'];voice=r['route']=='voice'
        assert r['mode']==('stall-primary' if induced else 'live') and r['event'] in ['verified','failed','quality-failed']
        assert r['prev']==rev[a]
        if r['event']!='failed':rev[a]+=1
        if a!='A':verify_call(r,induced)
        if r['event']=='verified':
            assert r['status']==200 and r['rangeOK'] and r['clean'] and r['rev']==rev[a]
            assert r['points']==(7 if r['range']=='last7' else 30)
            assert r['total']+.35>=r['render']+r['model']+(r['asr'] or 0) and r['render']>0
            assert (r['asr'] is not None)==voice and (not voice or r['transcriptOK'] and r['offset']>0)
            assert r['within2s']==(r['total']<=2000)
        else:
            assert not r['within2s']
            if r['event']=='failed':assert r['retained']
        network=r.get('network',{})
        used=next((x for x in network.get('attempts',[]) if x['stage']=='model' and x.get('selected')),{})
        out.writerow([name,'本机注入主请求卡顿' if induced else '最终回归' if name.startswith('final') else '真实对照',local(r),r['trial'],a,r['route'],r['range'],r['event'],r.get('points'),int(r['within2s']),
              r.get('total'),r.get('asr'),r.get('model'),r.get('render'),network.get('hedged'),used.get('lane'),used.get('sentMs'),used.get('headersMs'),used.get('bodyMs'),r.get('offset')])
    results[name]=dict(mode=rows[0]['mode'],count=len(rows),start=local(rows[0]),lastStart=local(rows[-1]),groups=table(rows,arms,routes),paired=matched(rows,arms,routes))
    print(name,[(key,r['within'],r['n'],r['med']['total'],r['max'],r['hedged'],r['backupWins']) for key,r in results[name]['groups'].items()])
results['defaultAcrossRuns']=table(normal,'R',['text','voice'])
assert len(normal)==40
for route in ['text','voice']:
    vals=[r['total']+(r['offset'] or 0) for r in normal if r['route']==route and r['event']=='verified']
    if route=='voice':
        results['defaultAcrossRuns']['R-voice'].update(estimatedFromLastAudioWithin=sum(x<=2000 for x in vals),
            estimatedFromLastAudioMax=round(max(vals),2))
quality=load('quality01',12)
wanted=dict(zip(['original','implicit','week','days','to-month','to-week','conflict','other-days','other-month','topic','instruction','metric'],
                ['month','month','last7','last7','month','last7']+['reject']*6))
for r in quality:
    assert r['mode']=='live' and r['event']=='checked' and r['expected']==wanted.pop(r['test'])
    winner=[x for x in r['network']['attempts'] if x.get('selected')]
    assert len(winner)==1 and winner[0]['http']==200 and winner[0]['stage']=='model' and winner[0]['bodyMs']>0
    assert r['ok'] and r['actual']==r['expected'] and r['status']==(422 if r['expected']=='reject' else 200)
assert not wanted
results['quality01']=dict(correct=sum(r['ok'] for r in quality),count=len(quality),refused=sum(r['actual']=='reject' for r in quality),
                          extra=sum(r['network']['hedged'] for r in quality))
for batch in ['fused01','localcombo01']:
    rows=load(batch,4)
    for i,r in enumerate(rows):
        assert (r['scenario'],r['range'])==(['ordinary','correction'][i//2],['month','last7'][i%2])
        assert r['micDenied'] and not (r['blocked'] or r['overflow'] or r['preAudio'] or r['skipped'] or r['before'])
        assert r['mode']==('live' if batch=='fused01' else 'mock')
        assert r['event']=='verified' and r['links']==1 and r['polls']==0 and r['updates']==1 and r['init']==1 and r['unlocked']
        assert r['points']==[30,7][i%2] and r['tools'][-1]==['month','week'][i%2] and r['within2s']==(r['total']<=2000)
        if batch=='fused01':
            assert r['deflate'] and 2950<=r['lead']<=3400 and r['bytes']>0
            if i>=2:assert len(set(r['tools']))==2
    if batch=='fused01':results[batch]=summary(rows)
assert all(r['event']=='verified' and r['mode']=='mock' for r in load('dry02',8))
assert all(r['event']=='verified' and r['mode']=='mock' for r in load('dry03',8))
mini=ROOT/'evidence/minicpm'
minirows=list(map(json.loads,(mini/'trial01.jsonl').read_text(encoding='utf-8').splitlines()))
ministats=json.loads((mini/'summary.json').read_text(encoding='utf8'))['all']
assert len(minirows)==108
for start,end in zip(minirows[::2],minirows[1::2]):
    assert start['event']=='start' and end['at']==start['at'] and end['mode']=='live'
    assert end['micDenied'] and end['preAudio']==0 and end['deflate'] and not end['skipped']
    assert end['within2s']==(end['event']=='verified' and end['total']<=2000)
    if end['event']=='verified':
        assert end['updates']==1 and end['unlocked'] and end['points']==(7 if end['range']=='last7' else 30)
    if end['arm']=='combo':assert end['links']==1 and end['polls']==0
for arm in ['A','warm','combo']:
    group=[r for r in minirows[1::2] if r['arm']==arm]
    assert len(group)==18 and sum(r['scenario']=='correction' for r in group)==6
    good=[r for r in group if r['event']=='verified']
    assert len(good)==ministats[arm]['correct']
    assert sum(r['within2s'] for r in group)==ministats[arm]['within']
    assert round(statistics.median(r['total'] for r in good),2)==ministats[arm]['median']['total']
    assert round(statistics.median(r['clickReady'] for r in good),2)==ministats[arm]['median']['clickReady']
replay=json.loads((ROOT/'checks/results.json').read_text(encoding='utf8'))
for kind in ['offline','localhost']:
    assert [(r['width'],r['height']) for r in replay[kind]]==[(400,540),(480,640)]
    times=[i for r in replay[kind] for i in r['times']]
    assert len(times)==6 and min(times)>0
    results[kind+'Replay']=dict(n=6,median=round(statistics.median(times),2),max=max(times))
faults=json.loads((ROOT/'checks/fault-browser.json').read_text(encoding='utf8'))
assert [(r['stage'],r['status'],r['count'],r['rev']) for r in faults]==[
    ('stall',504,2,1),('recover',200,2,2),('wrong',422,1,2),('quota',502,1,2),('next',200,1,3)]
assert 4950<=faults[0]['ms']<6200
assert [(r['width'],r['height']) for r in faults]==[(400,540)]*2+[(480,640)]*2+[(400,540)]
check(P/'trials.csv',sheet.getvalue().encode('utf-8-sig'))
check(P/'summary.json',(json.dumps(results,ensure_ascii=False,indent=2,allow_nan=False)+'\n').encode('utf-8'))
print('Checked source cents, all requested ranges, 106 normal DeepSeek samples, 6 isolated fault drills, 12 semantic checks, 4 live MiniCPM, plus mock controls.')
