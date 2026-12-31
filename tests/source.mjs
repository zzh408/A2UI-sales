import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {aggregate, series, initialMessages, updateMessages} from '../src/sales.mjs';

const csv=readFileSync('data/sales.csv','utf8');
const rows=csv.trim().split(/\r?\n/).slice(1);
const source=Array.from({length:30},(_,i)=>{
  const date='2026-06-'+String(i+1).padStart(2,'0');
  const block=rows.filter(row=>row.startsWith(date+','));
  assert.equal(block.length,4);
  return {date,fen:Number(block.reduce((sum,row)=>sum+BigInt(row.split(',')[2]),0n))};
});
test('120 records, 30 dates, all cents match independent sums',()=>{
  assert.equal(rows.length,120);
  const days=aggregate(csv);
  assert.deepEqual(days,source);
  const first=initialMessages(days);
  assert.deepEqual(first.map(m=>m.version),['1.0','1.0','1.0']);
  assert.deepEqual(first[1].updateComponents.components[1].points,{'@path':'/points'});
  assert.equal(first[2].updateDataModel.value.totalFen,30674904);
  assert.deepEqual(first[2].updateDataModel.value.points,source);
  const [msg]=updateMessages(days,'last7',2);
  assert.deepEqual(msg.updateDataModel.value,{points:source.slice(23),range:'last7',revision:2,totalFen:8404725});
  assert.equal(msg.updateDataModel.surfaceId,first[0].createSurface.surfaceId);
  assert.deepEqual(Object.keys(msg),['version','updateDataModel']);
});
test('reject omissions, duplicates, mixed dates, non-integers and invalid ranges',()=>{
  for(const bad of [rows.slice(1),rows.concat(rows[0]),rows.map(r=>r.replace('06-01','05-31')),rows.map(r=>r+'.3')]){
    assert.throws(()=>aggregate(['date,shift,sales_fen',...bad].join('\n')));
  }
  assert.throws(()=>series(source,'other',1));
});
