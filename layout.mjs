// Server and development tools share one path for the offline build and local settings.
import {existsSync} from 'node:fs';
const packed=existsSync(new URL('./portable-layout',import.meta.url));
export const demoFile=name=>new URL((packed?'../':'./')+name,import.meta.url);
export const configFile=()=>{
  const local=demoFile('.env');
  // Only start.cmd in the original workstation checkout explicitly requests this.
  if(process.argv.includes('--workspace-config') && !existsSync(local) &&
      existsSync(demoFile('../tools/package-demo.py')) && existsSync(demoFile('../src/sales-template.json')))
    return demoFile('../.env');
  return local;
};
export const port=8771;
