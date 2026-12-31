// Private, local packaging check. Print only a count, never settings or matches.
import {readFileSync} from 'node:fs';
import {parseEnv} from 'node:util';
import {readSettings} from '../server.mjs';
const planned=JSON.parse(readFileSync(0,'utf8'));
const sample=parseEnv(readFileSync('.env.example','utf8'));
const cfg=readSettings();
const secrets=Object.entries(cfg).filter(([k,v])=>k.endsWith('_API_KEY')&&v.trim()).map(([,v])=>v.trim());
let ok=Object.entries(sample).every(([k,v])=>!k.endsWith('_API_KEY')||!v);
for(const name of planned){
 if(name.split('/').includes('.env')||name.includes('..'))throw Error('Invalid release path');
 const buf=readFileSync(name);
 if(secrets.some(k=>buf.includes(k)||buf.includes(Buffer.from(k,'utf16le'))))ok=false;
 if(!/\.(png|wav)$/.test(name)&&/^[ \t]*[A-Z_]*API_KEY[ \t]*=[ \t]*[^\s#]{10,}/m.test(buf.toString('utf8')))ok=false;
}
if(!ok)throw Error('Private material in release. Packaging blocked.');
console.log('No configured key found in '+planned.length+' release files.');
