"""Render only the six-round final A/R comparison. Data and SVG are offline."""
import json,sys,html
from pathlib import Path
from xml.etree import ElementTree as ET
D=Path(__file__).resolve().parent/'results'
raw=[r for r in map(json.loads,(D/'compare02.jsonl').read_text(encoding='utf-8').splitlines()) if r['event']!='start']
assert len(raw)==48 and all(r['event']=='verified' and r['mode']=='live' for r in raw)
values={(r['route'],r['arm'],r['range'],r['trial']):r['total'] for r in raw}
stats=json.loads((D/'summary.json').read_text(encoding='utf-8'))['compare02']['groups']
W=1180
out=['<svg xmlns="http://www.w3.org/2000/svg" width="1180" height="742" viewBox="0 0 1180 742" role="img" aria-labelledby="title desc">',
     '<title id="title">DeepSeek 同期原版与修复版延迟</title><desc id="desc">六轮交错实测，每版两句各六次。文字和录音各二十四次均在两秒内正确可用，逐次数据见同目录 CSV。</desc>',
     '<style>text{font-family:"Microsoft YaHei UI","Microsoft YaHei","Noto Sans CJK SC",sans-serif;font-variant-numeric:tabular-nums}</style>',
     '<rect width="1180" height="742" fill="#f7f9fc"/>']
append=out.append
ink='#142946';muted='#526680';teal='#02766b';gray='#7b8aa2';rust='#a73e22'
def label(x,y,s,size=15,color=ink,weight=400,align='start'):
    append(f'<text x="{x}" y="{y}" font-size="{size}" fill="{color}" font-weight="{weight}" text-anchor="{align}">{html.escape(str(s))}</text>')
def line(x1,y1,x2,y2,color,width=1,style=''):
    append(f'<line x1="{x1}" x2="{x2}" y1="{y1}" y2="{y2}" stroke="{color}" stroke-width="{width}" {style}/>')
def mark(a,x,y,num=None):
    attr=f'data-ms="{num}"' if num is not None else ''
    if a=='A':append(f'<circle cx="{x}" cy="{y}" r="5.4" stroke="{gray}" stroke-width="2.4" fill="white" {attr}/>')
    else:append(f'<path d="M{x} {y-6.8}l6.8 6.8 -6.8 6.8 -6.8 -6.8Z" fill="{teal}" stroke="white" stroke-width="1.1" {attr}/>')
label(38,38,'A2UI   /   超市销售走势      ·      DeepSeek 同期对照',16,teal,700)
label(38,85,'六轮测试中，原版和修复版都在 2 秒内正确出图',30,ink,700)
mark('A',877,39);label(893,45,'原版',16,muted)
mark('R',969,39);label(985,45,'修复版',16,teal,600)
line(1070,39,1094,39,rust,2,'stroke-dasharray="5 3"');label(1101,45,'目标',16,rust)
label(40,116,'每一行对应同轮同一句的两个结果。点越靠左越快，横轴单位为毫秒。',16,muted)
for col,(route,title,caption) in enumerate([('text','文字提交','从点击「提交」计时'),('voice','录音转写与日期判断','从点击「说完了」计时')]):
    x=34+col*567
    append(f'<rect x="{x}" y="143" width="545" height="502" rx="15" stroke="#dbe3ed" fill="white"/>')
    label(x+22,180,title,21,ink,700);label(x+521,179,caption,14,muted,400,'end')
    st=[stats[a+'-'+route] for a in 'AR']
    label(x+22,210,f"中位数    原版 {st[0]['med']['total']:.1f}  /  修复版 {st[1]['med']['total']:.1f} ms",15,muted,500)
    label(x+521,210,'各 12/12 达标',15,teal,600,'end')
    x0=x+115
    for j in range(12):
        if j//2%2==0:append(f'<rect x="{x+13}" y="{256+j*29}" width="516" height="29" fill="#f5f8fc"/>')
    for step in (0,500,1000,1500,2000):
        gx=x0+step*.196
        target=step==2000
        line(gx,252,gx,607,rust if target else '#dce4ef',1.5 if target else 1,'stroke-dasharray="5 4"' if target else '')
        label(gx,244,str(step),13,rust if target else muted,600 if target else 400,'middle')
    for j in range(12):
        i=j//2+1;key=['month','last7'][j%2];y=271+j*29
        label(x+24,y+5,f'{i}   '+('本月' if j%2==0 else '近 7 天'),14,muted)
        t=[values[(route,a,key,i)] for a in 'AR']
        xs=[round(x0+v*.196,3) for v in t]
        line(xs[0],y-3,xs[1],y+3,'#abbccc',1.8)
        mark('A',xs[0],y-3,t[0]);mark('R',xs[1],y+3,t[1])
    label(x+22,629,f"最慢一次    原版 {st[0]['max']:.1f}  /  修复版 {st[1]['max']:.1f} ms",15,ink,600)
label(38,682,'图表和控件可用才停止计时。语音由本机合成，实际调用 DeepSeek 转写及模型，未使用麦克风。',16,ink,500)
label(38,711,'2026-12-30  00:47–00:49  北京时间    ·    Windows / Edge    ·    仅含 compare02 的 48 次正常请求，不含故障演练。',14,muted)
append('</svg>')
svg='\n'.join(out)+'\n'
root=ET.fromstring(svg)
assert sorted(float(e.get('data-ms')) for e in root.iter() if e.get('data-ms'))==sorted(values.values())
if sys.argv[1:]==['--write']:(D/'compare.svg').write_bytes(svg.encode())
assert (D/'compare.svg').read_bytes()==svg.encode()
print('Verified 48 SVG measurements')
