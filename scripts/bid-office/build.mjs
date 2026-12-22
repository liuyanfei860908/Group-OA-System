import {build} from 'esbuild';
import {readFileSync,readdirSync,writeFileSync} from 'node:fs';
const outdir='../../public/bid-office';
const {metafile}=await build({entryPoints:['editor.jsx'],outdir,bundle:true,minify:true,
  format:'esm',metafile:true,define:{'process.env.NODE_ENV':'"production"'}});
const modules=new Set(Object.keys(metafile.inputs).map(s=>s.match(/^node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0]).filter(Boolean));
const notices=[];
for(const dir of modules){
  const files=readdirSync(dir);
  const names=files.filter(f=>/^(license|licence|notice|third_party_notices)(\.|$)/i.test(f));
  if(files.includes('licenses'))names.push(...readdirSync(dir+'/licenses').map(f=>'licenses/'+f));
  const pkg=JSON.parse(readFileSync(dir+'/package.json'));
  notices.push(pkg.name+' '+pkg.version+' '+pkg.license,...names.map(f=>readFileSync(dir+'/'+f,'utf8')));
}
writeFileSync(outdir+'/licenses.txt',notices.join('\n\n'));
