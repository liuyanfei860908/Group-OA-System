import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import express from 'express';
import pg from 'pg';
import { audit, permit, transaction } from '../src/platform.js';
import { mountTenderFinalize } from '../src/tender-finalize.js';
import { assertApprovedLot, mountTenderProjects } from '../src/tender-projects.js';

const connectionString = process.env.MOUMOU_TEST_TENDER_DB;
test('投标立项整批审批、标段变更与制作权限', { skip: !connectionString }, async t => {
  const schema = 'tender_test_' + randomUUID().replaceAll('-', '');
  const admin = new pg.Pool({connectionString});
  await admin.query('CREATE SCHEMA ' + schema);
  const pool = new pg.Pool({connectionString,options:'-c search_path='+schema});
  t.after(async () => { await pool.end(); await admin.query('DROP SCHEMA '+schema+' CASCADE'); await admin.end(); });
  for (const file of ['schema-platform.sql','schema-tenders.sql','schema-tender-projects.sql','schema-tender-finalize.sql']) {
    await pool.query(await readFile(new URL('../src/'+file,import.meta.url),'utf8'));
  }
  await pool.query("INSERT INTO branches(code,name) VALUES ('A','甲单位'),('B','乙单位')");
  await pool.query(`INSERT INTO users(username,name,branch_id,password_hash)
    VALUES ('owner','甲负责人',1,''),('maker','甲制作员',1,''),('reviewer','甲审批员',1,''),('other','乙审批员',2,''),('reviewer2','集团审批员',NULL,''),('maker2','甲制作员二',1,'')`);
  await pool.query("INSERT INTO user_roles(user_id,role) VALUES (1,'tender_project'),(2,'tender_maker'),(6,'tender_maker')");
  const users = [
    null, {id:1,branchId:1,name:'甲负责人',permissions:['tender.project','tender.review']},
    {id:2,branchId:1,name:'甲制作员',permissions:['tender.write','tender.review']},
    {id:3,branchId:1,name:'甲审批员',permissions:['tender.review']},
    {id:4,branchId:2,name:'乙审批员',permissions:['tender.review']},
    {id:5,branchId:null,name:'集团审批员',permissions:['tender.review']},
    {id:6,branchId:1,name:'甲制作员二',permissions:['tender.write']},
  ];
  const app=express();
  app.use(express.json());
  app.use((req,_res,next)=>{ req.user=users[Number(req.get('x-test-user'))]; next(); });
  mountTenderProjects(app,{pool,transaction,audit,permit,text:(value,label,max,optional)=>{
    const trimmed=String(value ?? '').trim();
    if (!optional && !trimmed) throw Object.assign(new Error(label),{status:400});
    assert.ok(trimmed.length<=max);
    return trimmed;
  }});
  mountTenderFinalize(app,{pool,transaction,audit,assertApprovedLot});
  app.use((err,_req,res,_next)=>res.status(err.status || 500).json({error:err.message}));
  const server=await new Promise(resolve => { const s=app.listen(0,'127.0.0.1',()=>resolve(s)); });
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  async function call(user,path,data,status=200,method=data?'POST':'GET') {
    const multipart=data instanceof FormData;
    const res=await fetch('http://127.0.0.1:'+server.address().port+'/api/tenders'+path,{
      method,headers:{'x-test-user':String(user),...(multipart?{}:{'content-type':'application/json'})},...(data?{body:multipart?data:JSON.stringify(data)}:{}) });
    const json=await res.json();
    assert.equal(res.status,status,path+' '+JSON.stringify(json));
    return json;
  }
  const p=await call(1,'/projects',{name:'项目',status:'planned',branchId:1,responsibleId:1,openingDate:'2030-04-05'},201);
  const staff=await call(1,'/projects/staff');
  assert.deepEqual(staff.items.map(person=>[person.id,person.canLead,person.canMake]).sort((a,b)=>a[0]-b[0]),
    [[1,true,false],[2,false,true],[6,false,true]]);
  await pool.query("UPDATE users SET name='制作员改名',organization_branch_id=2 WHERE id=2");
  const renamed=(await call(1,'/projects/staff')).items.find(person=>person.id===2);
  assert.deepEqual([renamed.name,renamed.organizationName,renamed.branchId],['制作员改名','乙单位',1]);
  await call(1,'/projects',{name:'岗位校验',status:'planned',branchId:1,responsibleId:2},400);
  await call(1,'/projects',{name:'岗位校验',status:'planned',branchId:1,responsibleId:1,defaultMakerId:1},400);
  const path='/projects/'+p.id;
  await call(3,path,undefined,403);
  const spec={name:'一标',makerId:2,deadlineAt:'2030-04-05T10:00+08:00',openingAt:'2030-04-05T10:30+08:00',
    bondRequired:true,bondAmount:'250.01',bondMethod:'转账',bondTerms:'汇款附言填包号'};
  await call(2,path+'/lots',spec,403);
  await call(1,'/lots/options',undefined,403);
  const first=await call(1,path+'/lots',spec,201);
  const second=await call(1,path+'/lots',{...spec,name:'二标'},201);
  const evidence = new FormData();
  evidence.set('kind','bond');
  evidence.set('file',new Blob(['%PDF-1.4 验收凭证'],{type:'application/pdf'}),'凭证.pdf');
  evidence.set('revision',String(first.revision));
  const file=await call(1,'/lots/'+first.id+'/files',evidence,201);
  async function download(user,expected) {
    const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/tenders/lots/'+first.id+'/files/'+file.id,{headers:{'x-test-user':String(user)}});
    assert.equal(response.status,expected,await response.clone().text());
    if (expected===200) assert.equal(await response.text(),'%PDF-1.4 验收凭证');
  }
  await download(1,200);
  await download(2,404);
  const project=()=>call(1,path);
  const submit=async (status=201,additional={})=>call(1,path+'/submit',{revision:(await project()).revision,...additional},status);
  await submit(409);
  await pool.query("INSERT INTO user_roles(user_id,role) VALUES (4,'tender_review')");
  await submit(409);
  await pool.query("INSERT INTO user_roles(user_id,role) VALUES (5,'tender_review')");
  await submit(400,{lotIds:[first.id]});
  const batch=await submit();
  assert.equal((await project()).reviewStatus,'submitted');
  assert.deepEqual((await project()).pendingReview,{id:batch.id,revision:batch.revision,isDeletion:false});
  await call(1,path,{name:'项目',status:'opened',responsibleId:1,revision:(await project()).revision},409,'PUT');
  await call(1,path,{revision:(await project()).revision},409,'DELETE');
  assert.equal((await call(4,'/reviews')).items.length,0);
  assert.equal((await call(1,'/reviews')).items.length,0);
  assert.equal((await call(2,'/lots/options')).items.length,0);
  const decision=(user,b,action,status=200,reason='')=>call(user,'/reviews/'+b.id+'/'+action,{revision:b.revision,reason},status);
  assert.equal((await call(5,'/reviews')).items.length,1);
  await download(5,200);
  await pool.query("INSERT INTO user_roles(user_id,role) VALUES (2,'tender_review'),(3,'tender_review')");
  assert.equal((await call(2,'/reviews/'+batch.id)).lots.length,2);
  assert.equal((await call(3,'/reviews/'+batch.id)).lots.length,2);
  await download(3,200);
  await download(4,404);
  await decision(4,batch,'approve',403);
  await decision(1,batch,'approve',403);
  await decision(3,batch,'return',400);
  await decision(1,batch,'withdraw');
  assert.equal((await project()).reviewStatus,'withdrawn');
  assert.equal((await project()).requiresDeletionReview,false);
  await decision(3,batch,'approve',409);
  const returned=await submit();
  await decision(2,returned,'return',200,'请复核');
  assert.equal((await project()).lots[0].reviewNote,'请复核');
  const again=await submit();
  const race=await Promise.all([3,5].map(async user=>{
    const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/tenders/reviews/'+again.id+'/approve',{
      method:'POST',headers:{'x-test-user':String(user),'content-type':'application/json'},body:JSON.stringify({revision:again.revision}) });
    return response.status;
  }));
  assert.deepEqual(race.sort(),[200,409]);
  assert.deepEqual((await call(2,'/lots/options')).items.map(l=>l.id).sort(),[first.id,second.id]);
  await download(2,200);
  await assert.rejects(assertApprovedLot(pool,users[1],first.id));
  assert.equal((await assertApprovedLot(pool,users[2],first.id)).branchId,1);
  const approved=(await project()).lots[0];
  const updated=await call(1,'/lots/'+first.id+'/outcome',{revision:approved.revision,bondStatus:'paid',bondEvidence:'凭证1',receipt:'回执A',result:'won'});
  await call(1,'/lots/'+first.id,{...spec,name:'变更一标',revision:approved.revision},409,'PUT');
  await call(1,'/lots/'+first.id,{...spec,name:'变更一标',revision:updated.revision},200,'PUT');
  assert.deepEqual((await call(2,'/lots/options')).items.map(l=>l.id),[second.id]);
  const latest=await project();
  await call(1,path,{name:'更改项目名称',status:'opened',responsibleId:1,revision:latest.revision},200,'PUT');
  const final=await project();
  assert.ok(final.lots.every(l=>l.reviewStatus==='draft'));
  assert.equal(final.openingDate,'2030-04-05');
  assert.equal(final.status,'opened');
  const {rows:[{count}]}=await pool.query('SELECT count(*)::int FROM tender_lot_history WHERE lot_id=$1',[first.id]);
  assert.ok(count>=9);
  const { rows: [platform,computer,otherPlatform,contractor] }=await pool.query(`INSERT INTO data_dictionaries(category,code,label) VALUES
    ('tender_platforms','TP-A','交易平台甲'),('tender_computers','TC-A','电脑甲'),('tender_platforms','TP-B','交易平台乙'),
    ('contractors','ZB-A','招标公司') RETURNING id`);
  const defaults={name:'单包快捷立项',responsibleId:1,status:'planned',branchId:1,tenderNumber:'ZB-27',tendererId:contractor.id,
    defaultMakerId:2,platformId:platform.id,computerId:computer.id,deadlineAt:spec.deadlineAt,openingAt:spec.openingAt};
  assert.deepEqual((await call(1,'/projects/staff')).options.tenderer,[{id:contractor.id,label:'招标公司'}]);
  await call(1,'/projects',{...defaults,tendererId:platform.id},400);
  await call(1,'/projects',{...defaults,tendererId:undefined,tenderer:'未入总包字典'},400);
  const bondDeadlineAt='2030-04-04T15:00+08:00';
  const single=await call(1,'/projects',{...defaults,singleLot:{number:'01',bondDeadlineAt,bondRequired:true,bondAmount:'150',bondMethod:'保函'}},201);
  const pp='/projects/'+single.id;
  const fresh=()=>call(1,pp);
  const initial=await fresh();
  assert.equal(initial.tendererId,contractor.id);
  assert.equal(initial.revision,single.revision);
  assert.equal(initial.lots.length,1);
  const inherited=initial.lots[0];
  assert.deepEqual([inherited.name,inherited.number,inherited.makerId,inherited.makerOverrideId],['默认标包','01',2,null]);
  assert.equal(inherited.deadlineAt,new Date(spec.deadlineAt).toISOString());
  assert.equal(inherited.bondDeadlineAt,new Date(bondDeadlineAt).toISOString());
  await call(1,pp+'/lots',{name:'日期冲突',openingAt:'2030-04-05T09:59+08:00'},400);
  const override=await call(1,pp+'/lots',{name:'指定标包',number:'02',makerId:6,platformId:otherPlatform.id,deadlineAt:'2030-04-05T10:15+08:00'},201);
  const approval=await call(1,pp+'/submit',{revision:(await fresh()).revision},201);
  await decision(5,approval,'approve');
  const originalLot=await assertApprovedLot(pool,users[2],inherited.id);
  assert.deepEqual([originalLot.tenderNumber,originalLot.tenderer,originalLot.platformId,originalLot.computerId,originalLot.makerId],['ZB-27','招标公司',platform.id,computer.id,2]);
  assert.equal((await assertApprovedLot(pool,users[6],override.id)).platformId,otherPlatform.id);
  await call(1,pp,{...defaults,deadlineAt:'2030-04-05T10:01+08:00',revision:(await fresh()).revision},200,'PUT');
  const revised=await fresh();
  assert.deepEqual(revised.lots.map(l=>l.reviewStatus),['draft','approved']);
  assert.equal(revised.lots[0].deadlineAt,new Date('2030-04-05T10:01+08:00').toISOString());
  assert.equal(revised.lots[1].deadlineAt,new Date('2030-04-05T10:15+08:00').toISOString());
  await call(1,pp,{...defaults,openingAt:'2030-04-05T10:10+08:00',revision:revised.revision},400,'PUT');
  assert.equal((await fresh()).revision,revised.revision);

  const {rows:[draft]}=await pool.query("INSERT INTO tender_drafts(owner_id,project_id,title,content) VALUES (2,$1,'正式标书','正文') RETURNING id",[single.id]);
  await pool.query(`INSERT INTO tender_archives(draft_id,project_id,revision,title,document,pdf_document,snapshot)
    VALUES ($1,$2,1,'正式标书',$3,$4,$5)`,[draft.id,single.id,Buffer.from('word'),Buffer.from('pdf'),{lot:originalLot,ownerId:2}]);
  const archives=await call(1,'/archives?projectId='+single.id);
  assert.deepEqual(archives.items.map(a=>a.title),['正式标书']);
  assert.equal(archives.items[0].hasPdf,true);
  const archivePath='/archives/'+archives.items[0].id;
  await call(6,archivePath,undefined,404);
  await call(1,archivePath);
  const exported=await fetch('http://127.0.0.1:'+server.address().port+'/api/tenders'+archivePath+'/export?format=pdf',{headers:{'x-test-user':'1'}});
  assert.equal(exported.status,200);
  assert.equal(await exported.text(),'pdf');

  await pool.query('UPDATE data_dictionaries SET active=false WHERE id=$1',[contractor.id]);
  assert.deepEqual((await call(1,'/projects/staff')).options.tenderer,[]);
  await call(1,'/projects',defaults,400);
  await pool.query('DELETE FROM data_dictionaries WHERE id=$1',[contractor.id]);
  const historical=await fresh();
  assert.deepEqual([historical.tendererId,historical.tenderer],[null,'招标公司']);
  await call(1,pp,{...defaults,tendererId:'legacy',revision:historical.revision,deadlineAt:'2030-04-05T10:01+08:00'},200,'PUT');

  const simple=await call(1,'/projects',{name:'撤回后可删除',branchId:1,responsibleId:1,status:'planned',
    defaultMakerId:2,deadlineAt:spec.deadlineAt,openingAt:spec.openingAt,singleLot:{name:'标包'}},201);
  const simplePath='/projects/'+simple.id;
  const simpleReview=await call(1,simplePath+'/submit',{revision:simple.revision},201);
  await decision(1,simpleReview,'withdraw');
  const editable=await call(1,simplePath);
  const edited=await call(1,simplePath,{name:'撤回后修正',responsibleId:1,status:'planned',revision:editable.revision},200,'PUT');
  await call(1,simplePath,{revision:edited.revision},200,'DELETE');
  await call(1,simplePath,undefined,404);
  assert.ok(!(await call(1,'/projects/options')).items.some(item=>item.id===simple.id));
  assert.equal((await pool.query('SELECT status FROM tender_project_submissions WHERE id=$1',[simpleReview.id])).rows[0].status,'withdrawn');

  assert.equal((await fresh()).requiresDeletionReview,true);
  await call(1,pp,{revision:(await fresh()).revision},409,'DELETE');
  const deletion=()=>fresh().then(item=>call(1,pp+'/deletion-requests',{revision:item.revision,reason:'项目取消'},201));
  const rejected=await deletion();
  assert.equal((await fresh()).reviewStatus,'deletion_pending');
  const queue=(await call(5,'/reviews')).items.find(item=>item.id===rejected.id);
  assert.equal(queue.isDeletion,true);
  assert.equal(queue.requestReason,'项目取消');
  await decision(1,rejected,'approve',403);
  await decision(4,rejected,'approve',403);
  await decision(5,rejected,'return',200,'请保留');
  assert.equal((await fresh()).reviewStatus,'deletion_returned');
  assert.deepEqual((await fresh()).lots.map(lot=>lot.reviewStatus),['draft','approved']);
  const cancelled=await deletion();
  await decision(1,cancelled,'withdraw');
  assert.equal((await fresh()).pendingReview,null);
  const accepted=await deletion();
  await decision(5,accepted,'approve');
  await call(1,pp,undefined,404);
  assert.ok(!(await call(1,'/projects')).items.some(item=>item.id===single.id));
  assert.ok(!(await call(6,'/lots/options')).items.some(lot=>lot.id===override.id));
  const preserved=await fetch('http://127.0.0.1:'+server.address().port+'/api/tenders'+archivePath+'/export?format=pdf',{headers:{'x-test-user':'1'}});
  assert.equal(await preserved.text(),'pdf');

});
