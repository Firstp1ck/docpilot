import { build } from 'esbuild';
import { mkdir, copyFile } from 'node:fs/promises';
const out = new URL('./dist/', import.meta.url);
await mkdir(out,{recursive:true});
await build({entryPoints:[new URL('./src/probe.ts',import.meta.url).pathname],outfile:new URL('probe.js',out).pathname,bundle:true,platform:'browser',target:'chrome100'});
for(const name of ['index.html','config.json']) await copyFile(new URL(name,import.meta.url),new URL(name,out));
console.log('Built offline host qualification plugin');
