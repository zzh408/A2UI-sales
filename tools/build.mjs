import {build} from 'esbuild';
import {readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {aggregate} from '../src/sales.mjs';

import {demoFile} from '../layout.mjs';
import {createRequire} from 'node:module';
import {dirname,join} from 'node:path';
const read = f=>readFileSync(f,'utf8');
// Keep the WebSocket transport entirely server-side, including its MIT notice.
const require=createRequire(import.meta.url);
await build({entryPoints:[require.resolve('ws')],platform:'node',bundle:true,minify:true,
  target:'node22',format:'cjs',outfile:'src/ws.cjs',
  define:{'process.env.WS_NO_BUFFER_UTIL':'"1"','process.env.WS_NO_UTF_8_VALIDATE':'"1"'},
  banner:{js:'/* ws '+require('ws/package.json').version+'\n'+read(join(dirname(require.resolve('ws/package.json')),'LICENSE'))+' */'}});
aggregate(read('data/sales.csv'));
const bundle = await build({
  entryPoints:['src/app.jsx'], bundle:true, minify:true, metafile:true, write:false,
  legalComments:'inline', charset:'utf8', target:'es2022', format:'iife',
  loader:{'.csv':'text'}, define:{'process.env.NODE_ENV':'"production"'}
});
const libraries = new Map();
for(const file of Object.keys(bundle.metafile.inputs)){
  const match=file.match(/^(.*?node_modules\/)((?:@[^/]+\/)?[^/]+)\//);
  if(match)libraries.set(match[2],match[1]+match[2]+'/');
}
if(!libraries.has('@a2ui/react'))throw Error('Renderer was not included');
const licenses = [...libraries.keys()].sort().map(name=>{
  const path = libraries.get(name);
  const pkg = JSON.parse(read(path+'package.json'));
  const notice = readdirSync(path).filter(f=>/^(licen[sc]e|notice)(\..*)?$/i.test(f));
  return [name+' '+pkg.version+' ('+pkg.license+')', ...notice.map(f=>read(path+f))].join('\n');
}).join('\n\n');
writeFileSync('THIRD-PARTY.txt',licenses+'\n');
const html = [
  '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width,initial-scale=1">',
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'; media-src blob:; connect-src \'self\'; img-src data:">',
  '<title>超市销售走势 · A2UI 修复测试版</title><link rel="icon" href="data:,">',
  '<style>',read('src/ui.css'),'</style></head><body><div id="app"></div>',
  '<script>',bundle.outputFiles[0].text.replace(/<\/script/gi,'<\\/script'),'</script>',
  '<script type="text/plain" id="licenses">',licenses.replace(/<\/script/gi,'<\\/script'),'</script></body></html>'
].join('\n');
writeFileSync(demoFile('Sales-A2UI.html'),html);
console.log('Sales-A2UI.html',Buffer.byteLength(html),'bytes');
