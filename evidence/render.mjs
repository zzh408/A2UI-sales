// Raster copy of the local SVG. No online requests.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {channel} from '../tests/browser.mjs';
// Repeated GPU antialiasing can vary by one channel level at subpixel edges.
// This is only the report exporter. The measured UI uses normal browser settings.
const browser=await chromium.launch({channel,args:['--disable-gpu','--num-raster-threads=1','--disable-skia-runtime-opts']});
try{
 const p=await browser.newPage({viewport:{width:1180,height:742},deviceScaleFactor:1.5});
 await p.goto(new URL('./results/compare.svg',import.meta.url).href);
 const info=await p.evaluate(async()=>{
   await document.fonts.ready;
   const labels=Array.from(document.querySelectorAll('text'),t=>t.getBoundingClientRect());
   let collisions=0;
   for(let i=0;i<labels.length;i++)for(const b of labels.slice(i+1)){
     const a=labels[i];if(Math.min(a.right,b.right)-Math.max(a.left,b.left)>1&&Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>2)collisions++;
   }
   return {count:document.querySelectorAll('[data-ms]').length,collisions,
     outside:labels.filter(b=>b.left<0||b.right>innerWidth+0.1||b.top<0||b.bottom>innerHeight+0.1).length};
 });
 assert.deepEqual(info,{count:48,collisions:0,outside:0});
 const path=fileURLToPath(new URL('./results/compare.png',import.meta.url));
 const shot=await p.screenshot(process.argv.includes('--write')?{path}:{});
 const disk=readFileSync(path);
 assert.equal(disk.readUInt32BE(16),1770);assert.equal(disk.readUInt32BE(20),1113);
 if(process.argv.includes('--pixels'))assert.ok(shot.equals(disk),'PNG differs from the original Edge rendering');
 console.log('Verified 48 points, label bounds, PNG sizes');
}finally{await browser.close()}
