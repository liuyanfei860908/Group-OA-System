import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import pg from 'pg';
import { routes } from '../src/agent-permissions.js';
import { availableTools, resolveOperation } from '../src/agent-core.js';
import { agentScope } from '../src/agent-access.js';
import { initializeDatabase, bootstrapAdmin } from '../src/platform.js';
import { createApp } from '../src/server.js';

test('智能体按请求方法和完整路径授权，默认拒绝', () => {
  assert.equal(agentScope('GET','/ledger/projects/1'),'read');
  assert.equal(agentScope('POST','/ledger/contracts/1/submit'),'ledgerWrite');
  assert.equal(agentScope('POST','/workflows/applications/leave'),'workflowApply');
  for (const path of ['/admin/users','/me','/workflows/requests/1/decision','/ledger/payments/1/review',
    '/ledger/projects/1/delete-preview','/ledger/projects/..','/workflows/applications/leave%2Fdecision','/chat/group'])
    for (const method of ['GET','POST','PUT','DELETE']) assert.equal(agentScope(method,path),null);
});

test('逐项授权仅开放对应模块操作，路由和确认要求与 OA 一致', () => {
  for (const route of routes) {
    const token={grants:new Set([route.key])};
    const write=route.method!=='GET';
    const name='oa_'+route.module+(write?'_write':'_read');
    const tools=availableTools(token).filter(tool=>!['oa_whoami','oa_uuid'].includes(tool.name));
    assert.deepEqual(tools.map(tool=>tool.name),[name],route.key);
    assert.deepEqual(tools[0].inputSchema.properties.action.enum,[route.action]);
    const input={action:route.action};
    const path=route.path.replace(/:(\w+)/g,(_,field)=>input[field]=field==='key'?'abc':1);
    if (route.upload) input.file={name:'test.txt',base64:'YWJj'};
    if (write) {
      assert.throws(()=>resolveOperation(name,input,token),error=>error.status===400);
      input.confirm=true;
    }
    if (route.action==='import' && ['contracts','changes','invoices','payments'].includes(route.module)) {
      assert.throws(()=>resolveOperation(name,input,token),error=>error.status===403);
      token.grants.add(route.module+'.submit');
    }
    const actual=resolveOperation(name,input,token);
    assert.equal(actual.path,'/'+path);
    assert.equal(actual.method,route.method);
    assert.throws(()=>resolveOperation(name,input,{grants:new Set()}),error=>error.status===403);
  }
});

test('智能体 CLI 端到端（仅限独立空库）', {skip:process.env.PGDATABASE !== 'oa_agent_test'}, async t => {
  const pool = new pg.Pool();
  t.after(() => pool.end());
  const one = async (sql,params) => (await pool.query(sql,params)).rows[0];
  assert.equal((await one("SELECT to_regclass('public.users') AS existing")).existing,null);
  await initializeDatabase(pool);
  const password = 'A1!a'+randomUUID();
  await bootstrapAdmin(pool,{username:'admin',password});
  const dir = await mkdtemp(join(tmpdir(),'oa-agent-'));
  const app = createApp({pool,attachmentDir:dir});
  for (const route of routes) {
    const path='/api/'+route.path.replace(/:\w+/g,'1');
    assert.ok(app.router.stack.some(layer=>layer.route?.methods[route.method.toLowerCase()] && layer.match(path)),route.key+' '+path);
  }
  const server = app.listen(0,'127.0.0.1');
  await new Promise(resolve => server.once('listening',resolve));
  t.after(async () => {
    app.emit('shutdown');
    server.close();
    server.closeAllConnections();
    await rm(dir,{recursive:true,force:true});
  });
  const url = 'http://127.0.0.1:'+server.address().port;
  const path = '/admin/agent-tokens';
  async function http(headers,route,status=200,method='GET',data) {
    const res = await fetch(url+'/api'+route,{method,headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(data)});
    const result = await res.json();
    assert.equal(res.status,status,method+' '+route+' '+(result.error ?? ''));
    return {result,cookie:res.headers.get('set-cookie')?.split(';')[0]};
  }
  const admin = await http({},'/login',200,'POST',{username:'admin',password});
  const browser = {Cookie:admin.cookie};
  await http(browser,path,403);
  const downloads=['oa-connector-macos.zip','oa-connector-windows.zip','oa.mjs'];
  for (const file of [...downloads,'oa-connector-macos.json','oa-connector-macos.pkg']) {
    assert.equal((await fetch(url+'/help/'+file)).status,401);
    assert.equal((await fetch(url+'/help/'+file,{headers:browser})).status,403);
  }
  const replacement = 'A1!b'+randomUUID();
  await http(browser,'/password',200,'POST',{currentPassword:password,newPassword:replacement});
  const mac=await fetch(url+'/help/oa-connector-macos.json',{headers:browser});
  assert.equal(mac.status,200);
  assert.match(mac.headers.get('cache-control'),/no-store/);
  const {sha256,version}=await mac.json();
  const installer=await fetch(url+'/help/oa-connector-macos.pkg',{headers:browser});
  assert.equal(installer.status,version?200:404);
  for (const file of downloads) {
    const response=await fetch(url+'/help/'+file,{headers:browser});
    assert.equal(response.status,200);
    assert.match(response.headers.get('cache-control'),/no-store/);
    if (file.endsWith('.zip')) {
      assert.match(response.headers.get('content-type'),/application\/zip/);
      assert.ok(response.headers.get('content-disposition').includes(file));
      assert.equal(Buffer.from(await response.arrayBuffer()).subarray(0,2).toString(),'PK');
    } else {
      const script=await response.text();
      assert.match(script,/Moumou OA managed connector/);
      assert.equal(createHash('sha256').update(script).digest('hex'),sha256);
    }
  }
  const branch = async code => (await http(browser,'/admin/branches',201,'POST',{name:code,code,active:true})).result.id;
  const east = await branch('East'), west = await branch('West');
  const maker = await one(`INSERT INTO users(username,name,branch_id,password_hash,must_change_password,workflow_access)
    SELECT 'maker','经办人',$1,password_hash,false,'{"apply":["travel"],"approve":[]}' FROM users WHERE username='admin' RETURNING id`,[east]);
  await pool.query("INSERT INTO user_roles(user_id,role) VALUES ($1,'project')",[maker.id]);
  const user = await http({},'/login',200,'POST',{username:'maker',password:replacement});
  await http({Cookie:user.cookie},path,403);
  await http({Cookie:user.cookie},path,403,'POST',{});
  const issue = async (options={},status=201) => (await http(browser,path,status,'POST',
    {label:'项目助手',userId:maker.id,days:7,...options})).result;
  const auth = item => ({Authorization:'Bearer '+item.token});
  await issue({days:91},400);
  await issue({ledgerWrite:'false'},400);
  await issue({},400);
  await issue({scopes:[]},400);
  await issue({scopes:['overview.options','overview.options']},400);
  await issue({scopes:['overview.options'],ledgerWrite:true},400);
  for (const scope of ['unknown','accounts.users','approve:travel','apply:not-a-flow','contracts.review','projects.delete'])
    await issue({scopes:[scope]},403);
  const choices = (await http(browser,path+'/permissions/'+maker.id)).result.items;
  assert.ok(choices.find(i=>i.key==='apply:travel')?.enabled);
  assert.equal(choices.find(i=>i.key==='accounts.users').enabled,false);
  assert.equal(choices.length,new Set(choices.map(i=>i.key)).size);
  await http({Cookie:user.cookie},path+'/permissions/'+maker.id,403);
  // Reproduce records created before migration without keeping an implicit legacy issuance API.
  const old = async (userId,write=false) => {
    const item=await issue({userId,scopes:['overview.options']});
    await pool.query('UPDATE agent_tokens SET scopes=NULL,ledger_write=$1,workflow_apply=$1 WHERE id=$2',[write,item.id]);
    return item;
  };
  const read = await old(maker.id);
  const writer = await old(maker.id,true);
  const privileged = await old(admin.result.id,true);
  const agent = auth(writer);
  const cmd = async (...args) => {
    const {stdout} = await promisify(execFile)(process.execPath,['src/help/oa.mjs',...args],{
      env:{OA_URL:url, OA_TOKEN:writer.token},maxBuffer:4000000
    });
    return JSON.parse(stdout);
  };
  const me = await cmd('whoami');
  assert.equal(me.id,maker.id);
  const rpc = async (headers,method,params={},status=200) => (await http(headers,'/mcp',status,'POST',
    {jsonrpc:'2.0',id:7,method,params})).result;
  await rpc({},'tools/list',{},401);
  await rpc(browser,'tools/list',{},401);
  await rpc({...agent,Origin:'https://other.invalid'},'tools/list',{},403);
  await http(agent,'/mcp',405);
  const init = {protocolVersion:'2025-11-25',clientInfo:{name:'oa-test',version:'1'},capabilities:{}};
  assert.equal((await rpc(agent,'initialize',init)).result.protocolVersion,init.protocolVersion);
  const modern = '2026-07-28';
  const meta = {'io.modelcontextprotocol/protocolVersion':modern,'io.modelcontextprotocol/clientCapabilities':{}};
  const discover = {...agent,'MCP-Protocol-Version':modern,'Mcp-Method':'server/discover'};
  assert.ok((await rpc(discover,'server/discover',{_meta:meta})).result.supportedVersions.includes(modern));
  assert.equal((await rpc(discover,'tools/list',{_meta:meta},400)).error.code,-32020);
  const names = (await rpc(agent,'tools/list')).result.tools.map(tool=>tool.name);
  assert.ok(names.includes('oa_create') && names.includes('oa_apply'));
  assert.ok((await rpc(auth(read),'tools/list')).result.tools.every(tool=>tool.annotations.readOnlyHint));
  const invoke = (headers,name,args) => rpc(headers,'tools/call',{name,arguments:args});
  assert.equal((await invoke(auth(read),'oa_create',{kind:'projects',data:{},confirm:true})).result.isError,true);
  assert.equal((await invoke(agent,'oa_create',{kind:'projects',data:{}})).error.code,-32602);
  assert.equal((await invoke(agent,'oa_get',{kind:'../admin/users',id:1})).error.code,-32602);
  assert.equal((await invoke(agent,'oa_upload',{file:'/etc/passwd',confirm:true})).error.code,-32602);
  for (const name of ['oa_delete','oa_review','oa_approve','oa_admin'])
    assert.equal((await invoke(auth(privileged),name,{confirm:true})).error.code,-32602);
  const input = [
    {id:1,method:'initialize',params:init},
    {method:'notifications/initialized'},
    {id:2,method:'tools/list'},
    {id:3,method:'tools/call',params:{name:'oa_whoami',arguments:{}}}
  ].map(msg=>JSON.stringify({jsonrpc:'2.0',...msg})).join('\n');
  const output = await new Promise((resolve,reject)=>{
    const child=execFile(process.execPath,['src/help/oa.mjs','mcp'],{env:{OA_URL:url,OA_TOKEN:writer.token},timeout:15000},
      (error,stdout)=>error ? reject(error) : resolve(stdout));
    child.stdin.end(input+'\n');
  });
  assert.ok(!output.includes(writer.token));
  const messages=output.trim().split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(messages.map(row=>row.id),[1,2,3]);
  assert.deepEqual(messages[1].result.tools.map(tool=>tool.name),names);
  assert.equal(messages[2].result.structuredContent.id,me.id);

  assert.deepEqual(me.branchIds,[east]);
  await http(browser,'/me');
  await http({...browser,...agent},'/admin/users',401);
  await http(auth(read),'/ledger/projects',403,'POST',{});
  await http(auth(read),'/workflows/applications/travel',403,'POST',{});
  for (const [method,route] of [['GET',path],['POST',path],['GET','/me'],['POST','/password'],['POST','/login/qr/approve'],
    ['DELETE','/ledger/projects/1'],['POST','/ledger/contracts/1/review'],['POST','/workflows/requests/1/decision']])
    await http(auth(privileged),route,403,method);
  const data = {branchId:east,name:'CLI项目',sector:'示例板块三',customer:'验收客户',manager:'经办人',startDate:'2026-01-01',status:'completed'};
  await assert.rejects(cmd('create','projects','--data',JSON.stringify(data)),/--confirm/);
  const project = await cmd('create','projects','--data',JSON.stringify(data),'--confirm');
  const other = (await http(browser,'/ledger/projects',201,'POST',{...data,branchId:west})).result;
  await http(agent,'/ledger/projects/'+other.id,404);
  await http(agent,'/ledger/projects',403,'POST',{...data,branchId:west});
  assert.deepEqual((await cmd('list','projects','--query','{"q":"CLI"}')).items.map(x=>x.id),[project.id]);
  assert.equal((await cmd('get','projects',String(project.id))).name,data.name);
  const file = join(dir,'test.xml');
  await writeFile(file,'<contract/>');
  const contract = await cmd('create','contracts','--file',file,'--data',JSON.stringify({projectId:project.id,
    number:'C01',name:'总包合同',type:'upstream',partyA:'客户',partyB:'分公司',amount:'1000.00',signedDate:'2026-01-02',status:'draft'}),'--confirm');
  assert.equal(contract.status,'draft');
  await cmd('submit','contracts',String(contract.id),'--confirm');
  assert.equal((await cmd('get','contracts',String(contract.id))).status,'submitted');
  for (const action of ['inbox','reviews','notifications','dashboard','workflows','options']) await cmd(action);
  await pool.query(`UPDATE users SET workflow_access='{"approve":["travel"],"apply":[]}' WHERE username='admin'`);
  await pool.query(`UPDATE workflow_templates SET enabled=true,published=true,nodes=$1 WHERE kind='travel'`,
    [JSON.stringify([{id:'start',kind:'start',next:'check'},{id:'check',kind:'approval',mode:'any',name:'审批',reviewers:[admin.result.id],next:'end'},
      {id:'end',kind:'end',outcome:'approved'}])]);
  assert.equal((await cmd('form','travel')).canApply,true);
  assert.equal((await cmd('upload','--file',file,'--confirm')).filename,'test.xml');
  const key = (await invoke(agent,'oa_uuid',{})).result.structuredContent;
  const request = JSON.stringify({...key,title:'出差申请',description:'项目验收',
    formData:{destination:'北京',startDate:'2026-01-01',endDate:'2026-01-02',amount:100}});
  const apply = () => cmd('apply','travel','--data',request,'--confirm');
  const submission = await apply();
  assert.equal((await apply()).id,submission.id);
  assert.equal((await cmd('request',String(submission.id))).status,'pending');
  const limited = await issue({scopes:['projects.read','invoices.read','contracts.create','apply:travel']});
  const limitedAuth=auth(limited);
  const tools=(await rpc(limitedAuth,'tools/list')).result.tools;
  assert.deepEqual(tools.find(t=>t.name==='oa_list').inputSchema.properties.kind.enum,['projects','invoices']);
  assert.deepEqual(tools.find(t=>t.name==='oa_apply').inputSchema.properties.key.enum,['travel']);
  assert.ok(!tools.some(t=>t.name==='oa_options'));
  const call=async (headers,name,args={}) => (await invoke(headers,name,args)).result;
  const denied=async (...args)=>assert.equal((await call(...args))?._meta?.['net.moumou/status'],403);
  await denied(limitedAuth,'oa_list',{kind:'contracts'});
  await denied(limitedAuth,'oa_options');
  await denied(limitedAuth,'oa_apply',{key:'leave',data:{},confirm:true});
  await denied(limitedAuth,'oa_create',{kind:'contracts',data:{status:'submitted'},confirm:true});
  await denied(limitedAuth,'oa_system_read',{action:'settings'});
  await http(limitedAuth,'/options',403);
  await http(limitedAuth,'/ledger/projects',403);
  assert.equal((await call(limitedAuth,'oa_get',{kind:'projects',id:other.id}))._meta['net.moumou/status'],404);
  assert.equal((await call(limitedAuth,'oa_get',{kind:'projects',id:project.id})).structuredContent.name,data.name);
  const scoped = async scopes=>auth(await issue({userId:admin.result.id,scopes}));
  const adminAuth=await scoped(['contracts.review','projects.impact','projects.delete','accounts.users','workflow.request','approve:travel']);
  assert.equal((await call(adminAuth,'oa_accounts_read',{action:'users'})).isError,false);
  await denied(adminAuth,'oa_accounts_read',{action:'branches'});
  await denied(adminAuth,'oa_accounts_write',{action:'delete',id:maker.id,confirm:true});
  await denied(adminAuth,'oa_workflow_write',{action:'withdraw',id:submission.id,confirm:true});
  await http(adminAuth,path,403,'POST',{});
  const assets = await scoped(['projects.export','overview.attachment','contracts.attachments']);
  const attachments=(await call(assets,'oa_contracts_read',{action:'attachments',id:contract.id})).structuredContent;
  const download=(await call(assets,'oa_overview_read',{action:'attachment',id:attachments.items[0].id})).structuredContent;
  assert.equal(Buffer.from(download.base64,'base64').toString(),'<contract/>');
  const sheet=(await call(assets,'oa_projects_read',{action:'export'})).structuredContent;
  assert.equal(Buffer.from(sheet.base64,'base64').subarray(0,2).toString(),'PK');
  const reviewArgs={action:'review',id:contract.id,data:{decision:'approve'}};
  assert.equal((await invoke(adminAuth,'oa_contracts_write',reviewArgs)).error.code,-32602);
  assert.equal((await call(adminAuth,'oa_contracts_write',{...reviewArgs,confirm:true})).structuredContent.status,'approved');
  const detail=(await call(adminAuth,'oa_request',{id:submission.id})).structuredContent;
  const decision={action:'decision',id:submission.id,data:{decision:'approve',lockVersion:detail.lockVersion,nodeId:'check'},confirm:true};
  const another = (await one("SELECT kind FROM workflow_templates WHERE kind<>'travel' LIMIT 1")).kind;
  await pool.query("UPDATE users SET workflow_access=$1 WHERE username='admin'",[JSON.stringify({apply:[],approve:['travel',another]})]);
  const wrong=await scoped(['approve:'+another]);
  assert.equal((await call(wrong,'oa_workflow_write',decision)).isError,true);
  assert.equal((await call(adminAuth,'oa_workflow_write',decision)).structuredContent.status,'approved');
  const impact=(await call(adminAuth,'oa_projects_read',{action:'impact',id:other.id})).structuredContent;
  assert.ok(impact.token);
  assert.equal((await call(adminAuth,'oa_projects_write',{action:'delete',id:other.id,data:{token:impact.token},confirm:true})).isError,false);
  await http(browser,'/ledger/projects/'+other.id,404);
  const list = (await http(browser,path)).result.items;
  assert.ok(list.find(row=>row.id===writer.id).lastUsedAt);
  assert.ok(!JSON.stringify(list).includes(writer.token));
  const audit = (await pool.query('SELECT action,details FROM audit_events')).rows;
  assert.ok(audit.some(row=>row.action==='create' && row.details.agentTokenId===writer.id));
  assert.ok(audit.some(row=>row.action==='workflow.submit' && row.details.agentTokenId===writer.id));
  assert.ok(audit.some(row=>row.action==='agent.denied' && row.details.tool==='oa_create'));
  assert.ok(!JSON.stringify(audit).includes(writer.token));
  await pool.query('DELETE FROM user_roles WHERE user_id=$1',[maker.id]);
  await http(agent,'/ledger/projects',403);
  await denied(limitedAuth,'oa_list',{kind:'projects'});
  await pool.query("UPDATE users SET workflow_access='{}' WHERE username='admin'");
  await denied(adminAuth,'oa_workflow_write',decision);
  const record = path+'/'+writer.id+'/record';
  await http(browser,record,409,'DELETE');
  await http(agent,'/agent/me');
  await http(browser,path+'/'+writer.id,200,'DELETE');
  await http({Cookie:user.cookie},record,403,'DELETE');
  await http(auth(privileged),record,403,'DELETE');
  await http(browser,record,200,'DELETE');
  await http(browser,record,404,'DELETE');
  const after = (await http(browser,path)).result.items;
  assert.ok(!after.some(item=>item.id===writer.id));
  assert.ok(after.some(item=>item.id===read.id));
  const actions = (await pool.query("SELECT action FROM audit_events WHERE entity='agent_tokens' AND entity_id=$1",[String(writer.id)])).rows;
  for (const action of ['agent.issue','agent.access','agent.revoke','agent.delete']) assert.ok(actions.some(row=>row.action===action));
  await http(agent,'/agent/me',401);
  await rpc(agent,'tools/list',{},401);
  await pool.query("UPDATE agent_tokens SET expires_at=now() WHERE id=$1",[read.id]);
  await http(auth(read),'/agent/me',401);
  await http(browser,path+'/'+read.id+'/record',409,'DELETE');
  await http(browser,path+'/'+read.id,200,'DELETE');
  await http(browser,path+'/'+read.id+'/record',200,'DELETE');
  const inactive = await issue({scopes:['overview.options']});
  await pool.query('UPDATE users SET active=false WHERE id=$1',[maker.id]);
  await pool.query('UPDATE users SET active=true WHERE id=$1',[maker.id]);
  await http(auth(inactive),'/agent/me',401);
  await pool.query("UPDATE users SET password_hash='changed' WHERE username='admin'");
  await http(auth(privileged),'/agent/me',401);
});

