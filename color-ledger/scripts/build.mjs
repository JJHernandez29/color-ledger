import { readFile,writeFile,mkdir,readdir } from 'node:fs/promises';
import { resolve,dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const types={html:'text/html; charset=utf-8',js:'text/javascript; charset=utf-8',css:'text/css; charset=utf-8',svg:'image/svg+xml',webmanifest:'application/manifest+json',png:'image/png'};
const assets={};
for(const name of await readdir(resolve(root,'web'))){
  const ext=name.split('.').at(-1),bytes=await readFile(resolve(root,'web',name));
  assets['/'+name]={type:types[ext]||'application/octet-stream',body:ext==='png'?bytes.toString('base64'):bytes.toString('utf8'),encoding:ext==='png'?'base64':'utf8'};
}
assets['/offline.html']=assets['/index.html'];
const source=await readFile(resolve(root,'worker/server.js'),'utf8');
await mkdir(resolve(root,'dist/server'),{recursive:true});await mkdir(resolve(root,'dist/.openai'),{recursive:true});
await writeFile(resolve(root,'dist/server/index.js'),source.replace('const ASSET_BUNDLE = {};','const ASSET_BUNDLE = '+JSON.stringify(assets)+';'));
const manifest = await readFile(resolve(root, '.openai/hosting.json')).catch(error => {
  if (error.code !== 'ENOENT') throw error;
  return readFile(resolve(root, 'hosting.example.json'));
});
await writeFile(resolve(root, 'dist/.openai/hosting.json'), manifest);
console.log(`Built Worker with ${Object.keys(assets).length} embedded assets.`);
