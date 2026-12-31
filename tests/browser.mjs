import {chromium} from 'playwright';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {readFileSync,existsSync,writeFileSync,mkdirSync} from 'node:fs';
import {demoFile} from '../layout.mjs';

export const channel=process.env.BROWSER_CHANNEL || (existsSync('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')?'msedge':'chrome');
const rows=readFileSync('data/sales.csv','utf8').trim().split(/\r?\n/).slice(1);
const amounts={};
for (const row of rows){
  const [date,,value]=row.split(',');
  amounts[date]=(amounts[date]??0)+Number(value);
}
export const expected=Object.entries(amounts).sort().map(([date,fen])=>({date,fen}));
const fixtures=[[400,540],[480,640]];

export async function verifyPlot(p,week){
  const points=week?expected.slice(-7):expected;
  await p.waitForFunction(n=>document.querySelectorAll('circle[data-date]').length===n,points.length);
  const geometry=await p.locator('.plot').evaluate(svg=>{
    const line=svg.querySelector('polyline');
    return [...svg.querySelectorAll('circle[data-date]')].map((dot,i)=>({
      date:dot.dataset.date,fen:+dot.dataset.fen,x:line.points[i].x,y:line.points[i].y
    }));
  });
  assert.equal(geometry.length,points.length);
  for (const [i,{date,fen,x,y}] of geometry.entries()){
    assert.deepEqual({date,fen},points[i]);
    assert.ok(Math.abs(x-(43+306*i/(points.length-1)))<0.001);
    assert.ok(Math.abs(y-(139-116*fen/1600000))<0.001);
  }
  assert.equal(await p.locator('.interval').innerText(),week?'06/24 – 06/30 · 7 天':'06/01 – 06/30 · 30 天');
  assert.equal(await p.locator('.total').innerText(),week?'84,047.25':'306,749.04');
  assert.equal(await p.locator('.week').getAttribute('aria-pressed'),String(week));
  assert.equal(await p.locator('a2ui-basic-column a2ui-react-saleslinechart').count(),1);
}

async function visible(p,local){
  const errors=await p.evaluate(local=>{
    const win=document.querySelector('main');
    const bounds=win.getBoundingClientRect();
    const issues=[];
    if(win.scrollWidth>win.clientWidth||win.scrollHeight>win.clientHeight)
      issues.push('overflow '+[win.scrollWidth,win.scrollHeight,win.clientWidth,win.clientHeight]);
    const all=['.week','.sizes','.plot','.total','.interval','.timing','summary',...(local?['.entry','.voiceRow']:[])];
    for(const sel of all){
      const box=document.querySelector(sel).getBoundingClientRect();
      if(!box.width || box.left<bounds.left || box.right>bounds.right+0.5 || box.top<bounds.top || box.bottom>bounds.bottom+0.5) issues.push(sel);
    }
    return issues;
  },local);
  assert.deepEqual(errors,[]);
}

async function recording(p,requests){
  await p.getByRole('button',{name:'提交'}).click();
  await p.getByText('模型未配置，未实测 · 保留原图').waitFor();
  await p.getByRole('button',{name:'开始录音'}).click();
  await p.getByRole('button',{name:'说完了'}).waitFor();
  assert.ok(await p.locator('.week').evaluate(el=>!!el.closest('[inert]')));
  await p.waitForTimeout(760);
  await p.getByRole('button',{name:'说完了'}).click();
  await p.getByText(/已录音，仅本机试听/).waitFor();
  assert.ok(await p.locator('.week').evaluate(el=>!el.closest('[inert]')));
  await visible(p,true);
  await p.getByRole('button',{name:'试听'}).click();
  await p.waitForFunction(()=>document.querySelector('audio')?.currentTime>0.12);
  assert.ok(requests.every(url=>['/','/api/init'].includes(new URL(url).pathname)));
}

async function run(){
  mkdirSync('output/playwright',{recursive:true});
  mkdirSync('checks',{recursive:true});
  const browser=await chromium.launch({channel,args:['--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream']});
  const local=process.argv.includes('--offline')?null:await (await import('../server.mjs')).listen({},0);
  const results={browser:channel+' '+browser.version(),units:'ms',offline:[],localhost:[]};
  try{
    for(const [target,url] of [['offline',demoFile('Sales-A2UI.html').href],...(local?[['localhost',local.url]]:[])]){
      const hosted=target==='localhost';
      for(const [width,height] of fixtures){
        const p=await browser.newPage({viewport:{width,height}});
        const problems=[],requests=[];
        p.on('pageerror',e=>problems.push(e.message));
        p.on('request',r=>{if(r.url().startsWith('http')) requests.push(r.url())});
        p.setDefaultTimeout(6500);
        const times=[];
        for(let n=0;n<3;n++){
          await p.goto(url);
          await p.waitForFunction(()=>document.querySelector('[data-time="replay"]')?.innerText.endsWith(' ms'));
          times.push(parseFloat(await p.locator('[data-time="replay"]').innerText()));
          await verifyPlot(p,false);
        }
        results[target].push({width,height,times});
        const file='output/playwright/'+target+'-'+width;
        await p.screenshot({path:file+'.png'});
        await visible(p,hosted);
        assert.ok((await p.locator('body').innerText()).includes('A2UI 消息回放，未调用模型'));
        const original=await p.locator('a2ui-basic-column').elementHandle();
        await p.getByRole('button',{name:'近 7 天'}).click();
        await verifyPlot(p,true);
        await visible(p,hosted);
        await p.screenshot({path:file+'-week.png'});
        await p.setViewportSize({width:800,height:760});
        for(const [w,h] of fixtures){
          await p.getByRole('button',{name:w+'×'+h}).click();
          const box=await p.locator('main').boundingBox();
          assert.deepEqual([box.width,box.height],[w,h]);
          await verifyPlot(p,true);
          await visible(p,hosted);
        }
        assert.ok(await original.evaluate(el=>el===document.querySelector('a2ui-basic-column')));
        await p.locator('summary').click();
        const batches=await p.locator('pre').evaluateAll(els=>els.map(el=>JSON.parse(el.textContent)));
        assert.deepEqual(batches.map(b=>b.length),[1,3]);
        const recent=batches[0][0].updateDataModel;
        assert.equal(recent.surfaceId,batches[1][0].createSurface.surfaceId);
        assert.deepEqual(recent.value.points,expected.slice(-7));
        assert.deepEqual(batches[1][2].updateDataModel.value.points,expected);
        await p.locator('summary').click();
        await p.locator('.week').click();
        await verifyPlot(p,false);
        assert.equal(parseFloat(await p.locator('[data-time=replay]').innerText()),times[2]);
        if(hosted) await recording(p,requests);
        else assert.deepEqual(requests,[]);
        assert.deepEqual(problems,[]);
        for(const k of ['text','voice']) assert.equal(await p.locator('[data-time='+k+']').innerText(),'未实测');
        console.log(target,width,times,'source, geometry, controls, resize and wire OK');
        await p.close();
      }
    }
    if (process.argv.includes('--record')) writeFileSync('checks/results.json',JSON.stringify(results,null,2)+'\n');
    if(process.argv.includes('--snapshot')){
      mkdirSync('checks/current',{recursive:true});
      writeFileSync('checks/current/replay.json',JSON.stringify(results,null,2)+'\n');
    }
    return results;
  } finally { await browser.close();local?.server.close() }
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) console.log(await run());
