import React, {useState} from 'react';
import {Catalog, MessageProcessor} from '@a2ui/web_core/v1_0';
import {basicCatalog} from '@a2ui/web_core/catalogs/basic/v1';
import {createComponentImplementation} from '@a2ui/react';
import definition from './catalog.json';
import {surfaceId} from './sales.mjs';

export const money = fen => (fen/100).toLocaleString('zh-CN',{minimumFractionDigits:2, maximumFractionDigits:2});
const short = date=>date.slice(5).replace('-', '/');
export const interval = points=>short(points[0].date)+' – '+short(points.at(-1).date)+' · '+points.length+' 天';

function Plot({points}) {
  const [cursor, setCursor] = useState(null);
  const count = points.length;
  const maxFen = Math.max(...points.map(p=>p.fen));
  const top = Math.max(400000, Math.ceil(maxFen/400000)*400000);
  const left = 43, right = 349, bottom = 139;
  const x = i => left+(right-left)*i/(count-1);
  const y = fen=>bottom-116*fen/top;
  const line = points.map((p,i)=>x(i)+','+y(p.fen)).join(' ');
  const ticks = count===7 ? [0,1,2,3,4,5,6] : [0,5,11,17,23,count-1];
  const focus = cursor ?? points.findIndex(p=>p.fen===maxFen);
  const active = points[focus], activeX = x(focus), activeY = y(active.fen);
  const label = (cursor===null?'峰值':short(active.date))+'  ¥'+money(active.fen);
  const move = e=>{
    const box=e.currentTarget.getBoundingClientRect();
    const px=(e.clientX-box.left)*366/box.width;
    setCursor(Math.max(0,Math.min(count-1,Math.round((px-left)/(right-left)*(count-1)))));
  };
  return <svg className="plot" role="img" tabIndex="0" aria-label={'每日销售额，单位元。左右键逐日查看。'+label}
      viewBox="0 0 366 163" preserveAspectRatio="none"
      onPointerMove={move} onPointerDown={move} onPointerLeave={()=>setCursor(null)} onBlur={()=>setCursor(null)}
      onKeyDown={e=>{
        if(e.key==='ArrowRight'||e.key==='ArrowLeft'){
          e.preventDefault();
          setCursor(Math.min(count-1,Math.max(0,focus+(e.key==='ArrowRight'?1:-1))));
        } else if(e.key==='Escape') setCursor(null);
      }}>
    <defs><linearGradient id="fill" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stopColor="#3474fc" stopOpacity=".24"/>
      <stop offset="100%" stopColor="#3474fc" stopOpacity=".012"/>
    </linearGradient></defs>
    {[4,3,2,1,0].map(k=><g key={k}>
      <text x={left-8} y={y(top*k/4)+3.5} textAnchor="end">{(top*k/400).toLocaleString('en-US')}</text>
      <line x1={left} x2={right} y1={y(top*k/4)} y2={y(top*k/4)} stroke="#e0e7f1" strokeDasharray={k?'3 3':''}/>
    </g>)}
    {ticks.map(i=><text key={i} x={x(i)} y="158" textAnchor="middle">{short(points[i].date)}</text>)}
    <polygon points={left+','+bottom+' '+line+' '+right+','+bottom} fill="url(#fill)"/>
    <polyline points={line} fill="none" stroke="#2463ed" strokeWidth="2.45" strokeLinecap="round" strokeLinejoin="round"/>
    {points.map((p,i)=><circle key={p.date} data-date={p.date} data-fen={p.fen} cx={x(i)} cy={y(p.fen)}
      r={count===7?3.6:1.55} fill={count===7?'white':'#2463ed'} stroke="#2463ed" strokeWidth={count===7?2:0}/>)}
    <line x1={activeX} y1={activeY} x2={activeX} y2={bottom} stroke="#6598ff" strokeDasharray="3 3"/>
    <circle cx={activeX} cy={activeY} r="7" fill="#3474fc" opacity=".17"/>
    <circle cx={activeX} cy={activeY} r="4" stroke="white" strokeWidth="1.8" fill="#235be2"/>
    <g transform={'translate('+Math.max(42,Math.min(248,activeX-58))+','+Math.max(0,activeY-27)+')'}>
      <rect width="116" height="20" rx="6" fill="#eaf2ff"/>
      <text x="58" y="14" textAnchor="middle" className="label">{label}</text>
    </g>
  </svg>;
}

// All props, including the Action callback, are resolved by the official A2UI binder.
function SalesLineChart({props:{points,range,totalFen,revision,action}}) {
  if (!Array.isArray(points) || !points.length || typeof action !== 'function') return null;
  const week=range==='last7';
  return <section className="sales" data-revision={revision}>
    <div className="figHeader">
      <div><div className="caption">销售总额（元）</div>
        <strong className="total">{money(totalFen)}</strong></div>
      <button className="week" type="button" aria-pressed={week} title={week?'再次点击恢复整月':'查看数据月最后 7 天'} onClick={()=>action()}>
        <svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
          {week?<path d="m3 10 5 5L17 5"/>:<><rect x="2" y="4" width="16" height="14" rx="3"/><path d="M6 2v4m8-4v4M2 9h16"/></>}
        </svg>近 7 天
      </button>
    </div>
    <div className="sub"><span className="interval">{interval(points)}</span><span>日均 <b>¥{money(Math.round(totalFen/points.length))}</b></span></div>
    <Plot points={points} key={revision}/>
  </section>;
}

export function createRenderer(onToggle, onError){
  const schema = Catalog.fromJson(definition);
  const catalog = schema.withEntries([
    basicCatalog.components.get('Column'),
    createComponentImplementation(schema.components.get('SalesLineChart'), SalesLineChart)
  ], []);
  return new MessageProcessor([catalog],action=>{
    if(action.surfaceId===surfaceId && action.name==='toggle_week') onToggle();
  },{errorHandler:onError});
}

// Require the expected revision (also for a second identical query), painted SVG
// geometry, dates, amounts and a usable action. Never finish on intermediate DOM.
export function ready(expected,preview){
  if(!preview && document.querySelector('.local')){
    for(const selector of ['.mic','.entry input','.entry button']){
      const el=document.querySelector(selector);
      const empty=selector==='.entry button' && !document.querySelector('.entry input').value.trim();
      if (!el || !el.checkVisibility() || (el.disabled && !empty) || !el.getBoundingClientRect().width) return false;
    }
  }
  const root=document.querySelector('.sales');
  const plot=root?.querySelector('.plot'), button=root?.querySelector('.week');
  const path=plot?.querySelector('polyline'), dots=plot?.querySelectorAll('[data-date]');
  if (!path || !button || Number(root.dataset.revision)!==expected.revision ||
      button.disabled || (!preview && button.closest('[inert]')) || !button.checkVisibility() ||
      !plot.checkVisibility() || document.visibilityState!=='visible' || plot.getBoundingClientRect().height<80 ||
      !button.getBoundingClientRect().width || path.getTotalLength()<=0 ||
      button.getAttribute('aria-pressed')!==String(expected.range==='last7') ||
      root.querySelector('.interval')?.textContent!==interval(expected.points) ||
      root.querySelector('.total')?.textContent!==money(expected.totalFen) ||
      path.points.length!==expected.points.length || dots.length!==expected.points.length) return false;
  return expected.points.every((p,i)=>dots[i].dataset.date===p.date && +dots[i].dataset.fen===p.fen &&
    Math.abs(path.points[i].x-dots[i].cx.baseVal.value)<0.01 && Math.abs(path.points[i].y-dots[i].cy.baseVal.value)<0.01);
}

export async function visibleFrame(expected,preview=false) {
  const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
  for(let i=0;i<180;i++){
    await frame();
    if (!ready(expected,preview)) continue;
    await frame();
    if (ready(expected,preview)) return;
  }
  throw Error('图表或控件校验未通过，未计时');
}
