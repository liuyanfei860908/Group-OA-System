import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { connectorPackage, macConnector } from '../src/connector-package.js';

const source=await readFile(new URL('../src/help/oa.mjs',import.meta.url),'utf8');
test('Mac 正式包缺失、损坏或脚本版本不匹配时只提供当前脚本摘要',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'oa-mac-release-'));
  t.after(()=>rm(dir,{force:true,recursive:true}));
  const read=()=>macConnector(pathToFileURL(dir+'/'));
  const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
  const fallback={sha256:hash(source)};
  assert.deepEqual(await read(),fallback);
  const file=join(dir,'oa-connector-macos.pkg');
  const sample=Buffer.from('xar!test-fixture');
  const info={source:hash(source),sha256:hash(sample),version:'2.1.0'};
  await writeFile(file,sample);
  assert.deepEqual(await read(),fallback);
  await writeFile(file+'.json',JSON.stringify({...info,source:hash('old')}));
  assert.deepEqual(await read(),fallback);
  await writeFile(file+'.json',JSON.stringify(info));
  assert.deepEqual(await read(),{...fallback,version:info.version,data:sample});
  await writeFile(file,'corrupt');
  assert.deepEqual(await read(),fallback);
});

const dummy='oa_'+'z'.repeat(43);
for (const platform of ['macos','windows']) {
  const mac=platform==='macos';
  test(platform+' 安装包仅含脚本和说明，启动器带版本检查和卸载确认',async ()=>{
    const zip=await JSZip.loadAsync(await connectorPackage(platform),{checkCRC32:true});
    const root='Moumou-OA-'+platform+'/';
    assert.equal(Object.keys(zip.files).length,5);
    assert.equal(await zip.file(root+'oa.mjs').async('string'),source);
    assert.match(await zip.file(root+'使用说明.txt').async('string'),/WorkBuddy/);
    for(const action of ['安装','管理','卸载']) {
      const file=zip.file(root+action+(mac?'.command':'.cmd'));
      const code=await file.async('string');
      assert.match(code,/22\.12/);
      assert.match(code,action==='卸载'?/uninstall --confirm/:action==='安装'?/ install /:/ manage /);
      if (mac) {
        assert.equal(file.unixPermissions & 0o777,0o755);
        if (process.platform!=='win32') assert.equal(spawnSync('sh',['-n'],{input:code}).status,0);
      } else assert.ok(code.includes('\r\n') && !code.replaceAll('\r\n','').includes('\n'));
    }
  });

  test(platform+' 本机注册隔离密钥，保留其他服务，拒绝覆盖及未确认卸载',async t=>{
    const dir=await mkdtemp(join(tmpdir(),'oa-connector-'));
    t.after(()=>rm(dir,{force:true,recursive:true}));
    const file=join(dir,'oa.mjs'), config=join(dir,'.workbuddy','mcp.json');
    const hook=join(dir,'mock.mjs');
    await mkdir(join(dir,'.workbuddy'));
    // Exercise both platform branches without ever accessing real credentials or a real profile.
    await writeFile(file,source.replace("process.platform==='darwin'",String(mac))
      .replace("process.platform==='win32'",String(!mac)).replaceAll('homedir()',JSON.stringify(dir))
      .replaceAll('net.moumou.oa.mcp','oa-test'));
    await writeFile(hook,`
      import cp from 'node:child_process';
      import { syncBuiltinESMExports } from 'node:module';
      import assert from 'node:assert/strict';
      const token='oa_'+'z'.repeat(43);
      cp.spawnSync=(exe,args,opts)=>{
        const script=exe.includes('osascript')?args.at(-2):Buffer.from(args.at(-1),'base64').toString('utf16le');
        assert.ok(script.includes('oa-test') && !script.includes(token) && !opts.env.OA_TOKEN && !opts.env.OA_URL);
        const read=args.at(-1)==='read'||script.includes("::Run('read')");
        return {status:0,stdout:read?(process.env.EMPTY?'absent':token):'ok'};
      };
      syncBuiltinESMExports();
      
globalThis.fetch=async (url,opts)=>{
  assert.equal(url.href,'https://oa.example.com/api/mcp');
  assert.equal(opts.redirect,'error');
  const {id,method,params}=JSON.parse(opts.body);
  if (opts.headers.Authorization!=='Bearer oa_'+'z'.repeat(43)) return new Response('{}',{status:401});
  if(method==='notifications/initialized') return new Response(null,{status:202});
  if(method==='tools/call') assert.equal(params.name,'oa_whoami');
  const result=method==='initialize'?{capabilities:{tools:{}}}:method==='tools/list'?{tools:[{name:'oa_whoami'}]}:
    {structuredContent:{tokenId:9999,username:'test',id:9999,expiresAt:'2099-01-01T00:00:00Z'},isError:false};
  return Response.json({jsonrpc:'2.0',id,result});
};
    `);
    function run(args,status=0,vars={},input='') {
      const result=spawnSync(process.execPath,['--import',hook,file,...args],{input,encoding:'utf8',timeout:12000,
        env:{HOME:dir,LOCALAPPDATA:dir,SystemRoot:dir,OA_URL:'https://invalid.example',OA_TOKEN:'oa_'+'x'.repeat(43),...vars}});
      assert.equal(result.status,status,result.stderr);
      assert.ok(!(result.stdout+result.stderr).includes(dummy));
      return JSON.parse(status?result.stderr:result.stdout);
    }
    const installed=run(['install']).path;
    assert.ok(installed.startsWith(dir));
    if(!mac) assert.match(await readFile(join(dir,'MoumouOA','oa.cmd'),'utf8'),/oa.mjs/);
    const original={version:1,mcpServers:{other:{type:'stdio',command:'other'}}};
    await writeFile(config,JSON.stringify(original));
    run(['register'],1,{EMPTY:'1'});
    assert.equal(await readFile(config,'utf8'),JSON.stringify(original));
    run(['register']);
    const raw=await readFile(config,'utf8');
    assert.ok(!raw.includes(dummy) && !/OA_TOKEN|Authorization|Bearer/.test(raw));
    const item=JSON.parse(raw).mcpServers['moumou-oa'];
    assert.deepEqual(item,run(['config']));
    assert.deepEqual(item.args,[installed,'mcp','--vault']);
    assert.equal(run(['check']).tokenId,9999);
    const input=JSON.stringify({jsonrpc:'2.0',method:'tools/list',id:1})+'\n';
    assert.equal(run(item.args.slice(1),0,{},input).result.tools[0].name,'oa_whoami');
    assert.ok(run(item.args.slice(1),0,{EMPTY:'1'},input).error);
    run(['uninstall'],1);
    assert.equal(await readFile(config,'utf8'),raw);
    run(['unregister']);
    assert.deepEqual(JSON.parse(await readFile(config,'utf8')),original);
    for (const data of ['invalid','{"mcpServers":{"moumou-oa":{"command":"other"}}}']) {
      await writeFile(config,data);
      run(['register'],1);
      assert.equal(await readFile(config,'utf8'),data);
    }
    const folder=join(dir,'Applications','Moumou OA');
    if(mac){
      await mkdir(folder,{recursive:true});
      await writeFile(join(folder,'oa.mjs'),source);
      await writeFile(join(folder,'管理.command'),'#!/bin/sh\n# Moumou OA managed connector v2\n');
      await writeFile(join(folder,'keep.txt'),'keep');
    }
    run(['uninstall','--confirm']);
    if(mac){
      await assert.rejects(stat(join(folder,'oa.mjs')),{code:'ENOENT'});
      await assert.rejects(stat(join(folder,'管理.command')),{code:'ENOENT'});
      assert.equal(await readFile(join(folder,'keep.txt'),'utf8'),'keep');
    }
    assert.equal(JSON.parse(await readFile(config,'utf8')).mcpServers['moumou-oa'].command,'other');
    await assert.rejects(stat(installed),{code:'ENOENT'});
    await writeFile(installed,'other');
    run(['install'],1);
    assert.equal(await readFile(installed,'utf8'),'other');
  });
}
