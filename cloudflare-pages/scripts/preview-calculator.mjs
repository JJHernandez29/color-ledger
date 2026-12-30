// Generate a self-contained calculator preview with sample products.
import { build } from 'esbuild';
import { readFile,writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
const web=new URL('../../color-ledger/web/',import.meta.url);
const read=file=>readFile(new URL(file,web),'utf8');
const icon='data:image/svg+xml;base64,'+Buffer.from(await read('icon.svg')).toString('base64');
const style=(await read('style.css')).replace("'/icon.svg'","'"+icon+"'");
const source=(await read('app.js'))
  .replace(/import \{ readState, writeState, writeDraft, writeSync \} from '.\/db.js';/,
    "const readState=async()=>{const sample=fresh();sample.sync.enabled=false;sample.draft.rows=sample.products.map(p=>({id:uid(),product:p.id,amount:'1.5',unit:'oz'}));sample.draft.charge='50';return sample;}; const writeState=async()=>{}, writeDraft=async()=>{}, writeSync=async()=>{};")
  .replace(/function status\(\) \{[\s\S]*?\n\}/,'function status() {}')
  .replace(/function shelfPanel\(\)\{[\s\S]*?\n\}/,'function shelfPanel(){return "";}')
  .replace(/function settings\(\) \{[\s\S]*?\n\}/,
    'function settings(){return "<h1>Preview</h1><p>This copy runs locally. Reloading restores the example and clears any edits.</p>"}')
  .replace(/async function setupOffline\(\)\{[\s\S]*?\n\}/,'')
  .replace('render();setupOffline();scheduleSync();','render();')
  .split('sharedShelf=new SharedShelf(')[0];
if(!source.trim().endsWith('render();') || source.includes("from './db.js'") ||
   source.includes('navigator.serviceWorker.register') || !source.includes('sample.sync.enabled=false')) {
  throw new Error('Unable to isolate the calculator demo. Check the app and storage imports.');
}
const {outputFiles:[bundle]}=await build({stdin:{contents:source,resolveDir:fileURLToPath(web)},bundle:true,format:'esm',minify:true,write:false,target:'es2022'});
const html=(await read('index.html'))
  .replace(/<link rel="manifest"[\s\S]*?<\/script>/,()=>'<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'; img-src data:; connect-src \'none\'; base-uri \'none\'"><style>'+style+'</style>')
  .replace('Color Ledger · Salon calculator','Color Ledger · Local preview')
  .replace('Setting up offline…','Preview only')
  .replace('</main>','</main><p class="small" style="text-align:center;margin:-88px auto 90px">Sample data · Changes reset when you reload.</p>')
  .replace('</body>',()=>'<script type="module">'+bundle.text.replaceAll('</script','<\\/script')+'</script></body>');
await writeFile(new URL('../calculator-preview.html',import.meta.url),html);
console.log('Built isolated sample calculator preview.');
