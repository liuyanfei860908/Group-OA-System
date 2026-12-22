import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { readFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import express from 'express';
import pg from 'pg';
import { mountTenderSources, tenderSourceLocation } from '../src/tender-sources.js';

test('招标文件、页码、章节与补遗的行位置',()=>{
  const source='【招标文件第1版｜正本.pdf】\n【第1页】\n【章节｜第一章 报价】\n第一章 报价\n服务条款\n【第2页】\n合同内容\n【补遗第2版｜补遗.docx】\n修订内容';
  assert.deepEqual(tenderSourceLocation(source,7),{source:'招标文件第1版｜正本.pdf',page:'2',chapter:'第一章 报价'});
  assert.deepEqual(tenderSourceLocation(source,9),{source:'补遗第2版｜补遗.docx',page:'',chapter:''});
});

function proofPdf() {
  const lines=['Section 1 Tender','Section 2 Delivery'];
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>'];
  for (const [i,line] of lines.entries()) {
    const content='BT /F1 28 Tf 20 140 Td ('+line+') Tj ET\n';
    objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 480 200] /Resources << /Font << /F1 7 0 R >> >> /Contents '+(4+2*i)+' 0 R >>',
      '<< /Length '+content.length+' >>\nstream\n'+content+'endstream');
  }
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  let pdf='%PDF-1.4\n';
  const offsets=['0000000000 65535 f '];
  for(const [i,obj] of objects.entries()) {
    offsets.push(String(pdf.length).padStart(10,'0')+' 00000 n ');
    pdf+=(i+1)+' 0 obj\n'+obj+'\nendobj\n';
  }
  return Buffer.from(pdf+'xref\n0 '+(objects.length+1)+'\n'+offsets.join('\n')+'\ntrailer\n<< /Size '+(objects.length+1)+' /Root 1 0 R >>\nstartxref\n'+pdf.length+'\n%%EOF\n');
}

test('保存招标原件与补遗、OCR 校对、版本冲突和手工摘录', {skip:!process.env.TENDER_SOURCES_TEST_DATABASE_URL}, async t=>{
  const schema='source_test_'+process.pid+'_'+Date.now();
  const owner=new pg.Pool({connectionString:process.env.TENDER_SOURCES_TEST_DATABASE_URL});
  await owner.query('CREATE SCHEMA '+schema);
  const pool=new pg.Pool({connectionString:process.env.TENDER_SOURCES_TEST_DATABASE_URL,options:'-c search_path='+schema+',public'});
  t.after(async()=>{await pool.end();await owner.query('DROP SCHEMA '+schema+' CASCADE');await owner.end();});
  for (const sql of ['schema-platform','schema-tenders','schema-tender-projects','schema-tender-workspace']) {
    await pool.query(await readFile(new URL('../src/'+sql+'.sql',import.meta.url),'utf8'));
  }
  const {rows:[user]}=await pool.query("INSERT INTO users(username,name,password_hash) VALUES('test','测试','not-used') RETURNING id");
  const {rows:[draft]}=await pool.query(`INSERT INTO tender_drafts(owner_id,title,content,analysis,requirements)
    VALUES($1,'标书','当前正文','{"items":[]}','上一版要求') RETURNING id`,[user.id]);
  const app=express();
  app.use(express.json());
  app.use((req,_res,next)=>{req.user=user;next();});
  mountTenderSources(app,{pool,audit:async()=>{},ownedDraft:async(req,db=pool,lock=false)=>{
    const {rows:[row]}=await db.query('SELECT id,revision,requirements FROM tender_drafts WHERE id=$1'+(lock ? ' FOR UPDATE' : ''),[req.params.draftId]);
    if (!row) throw Object.assign(Error('missing'),{status:404});
    return {...row,lotId:req.headers['x-unbound'] ? null : 1};
  },async transaction(pool,fn){
    const db=await pool.connect();
    try {await db.query('BEGIN');const result=await fn(db);await db.query('COMMIT');return result;}
    catch(error){await db.query('ROLLBACK');throw error;}finally{db.release();}
  }});
  app.use((error,_req,res,_next)=>res.status(error.status || 500).json({error:error.message}));
  const server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const endpoint='http://127.0.0.1:'+server.address().port+'/api/tenders/drafts/'+draft.id+'/sources';
  const pdf=proofPdf();
  async function request({bytes=pdf,name='正本.pdf',path='',fields={},headers={},expected=200}={}) {
    const data=new FormData();
    for (const [key,value] of Object.entries(fields)) data.set(key,value);
    data.set('file',new Blob([bytes]),name);
    const response=await fetch(endpoint+path,{method:'POST',body:data,headers});
    const result=await response.json();
    assert.equal(response.status,expected,JSON.stringify(result));
    return result;
  }
  await request({headers:{'x-unbound':'1'},expected:409});
  const parsed=await request({path:'/preview'});
  assert.match(parsed.text,/【第1页】[\s\S]+Section 1 Tender[\s\S]+【第2页】[\s\S]+Section 2 Delivery/);
  assert.equal(parsed.notices.length,0);
  const first=await request({fields:{requirements:'保留未保存的编辑',extracted:parsed.text,revision:1},expected:201});
  assert.match(first.requirements,/^保留未保存的编辑\n\n【招标文件第1版｜正本.pdf】/);
  assert.deepEqual((await pool.query('SELECT content,revision,analysis FROM tender_drafts WHERE id=$1',[draft.id])).rows[0],{content:'当前正文',revision:2,analysis:null});
  assert.deepEqual(Buffer.from(await (await fetch(endpoint+'/'+first.id)).arrayBuffer()),pdf);
  assert.equal((await request({fields:{revision:2,extracted:'新摘录'}})).duplicate,true);
  const supplement=Buffer.concat([pdf,Buffer.from('补遗')]);
  await request({bytes:supplement,name:'补遗.pdf',fields:{revision:1,requirements:'旧页面',extracted:'确认文本'},expected:409});
  await request({bytes:supplement,fields:{revision:2,requirements:'a'.repeat(800000),extracted:'摘录'},expected:422});
  const second=await request({bytes:supplement,name:'补遗.pdf',fields:{revision:2,kind:'addendum',extracted:'【第2页】\n人工摘录'},expected:201});
  assert.equal(second.revision,3);
  assert.match(second.requirements,/【补遗第2版｜补遗.pdf】\n【第2页】\n人工摘录$/);
  const list=(await (await fetch(endpoint)).json()).items;
  assert.equal(list.length,2);assert.equal(list[1].label,'【补遗第2版｜补遗.pdf】');
  const raw=await (await fetch(endpoint+'/'+second.id+'/text')).json();assert.match(raw.text,/人工摘录/);
  async function remove(id,revision,expected,headers={}) {
    const response=await fetch(endpoint+'/'+id,{method:'DELETE',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify({revision})});
    const result=await response.json();
    assert.equal(response.status,expected,JSON.stringify(result));
    return result;
  }
  await remove(first.id,2,409);
  await remove(first.id,3,409,{'x-unbound':'1'});
  await remove(second.id+1,3,404);
  await pool.query("UPDATE tender_drafts SET analysis='{}' WHERE id=$1",[draft.id]);
  const deleted=await remove(first.id,3,200);
  assert.equal(deleted.requirements,'保留未保存的编辑\n\n'+raw.text);
  assert.equal(deleted.excerptRemoved,true);
  assert.equal(deleted.revision,4);
  assert.equal((await fetch(endpoint+'/'+first.id)).status,404);
  assert.equal((await pool.query('SELECT analysis FROM tender_drafts WHERE id=$1',[draft.id])).rows[0].analysis,null);
  const again=await request({fields:{revision:4,extracted:'第二份原件',kind:'original'},expected:201});
  assert.match(again.requirements,/招标文件第3版/);
  assert.equal((await remove(again.id,5,200)).requirements,deleted.requirements);
  await pool.query("UPDATE tender_drafts SET requirements='修改后的摘录' WHERE id=$1",[draft.id]);
  const last=await remove(second.id,6,200);
  assert.equal(last.excerptRemoved,false);
  assert.equal(last.requirements,'修改后的摘录');
  assert.deepEqual((await (await fetch(endpoint)).json()).items,[]);
  const long=await request({bytes:Buffer.concat([pdf,Buffer.from('long')]),fields:{revision:7,requirements:'a'.repeat(60000),extracted:'长文本'},expected:201});
  assert.ok(long.requirements.length>60000);
  const scratch=await mkdtemp(join(tmpdir(),'test-tender-scan-'));
  t.after(()=>rm(scratch,{recursive:true,force:true}));
  await writeFile(join(scratch,'sample.txt'),'第一章 投标要求\n设备交付期限为三十天。');
  await promisify(execFile)('soffice',['-env:UserInstallation=file://'+scratch+'/profile','--headless','--convert-to','doc:MS Word 97','--outdir',scratch,join(scratch,'sample.txt')]);
  const word=await readFile(join(scratch,'sample.doc'));
  for (const bytes of [word,Buffer.concat([word,Buffer.alloc(305,1)])]) {
    const preview=await request({path:'/preview',bytes,name:'测试.doc'});
    assert.match(preview.text,/设备交付期限为三十天/);
    assert.match(preview.text,/【章节｜第一章 投标要求】/);
  }
  await writeFile(join(scratch,'text.pdf'),pdf);
  await promisify(execFile)('pdftoppm',['-f','1','-l','1','-scale-to','1400','-png','-singlefile',join(scratch,'text.pdf'),join(scratch,'scan')]);
  const scan=await request({path:'/preview',bytes:await readFile(join(scratch,'scan.png')),name:'扫描.png'});
  assert.match(scan.text,/Tender/i);assert.match(scan.notices.join(' '),/OCR/);
  const invalid=await request({bytes:Buffer.from('%PDF-broken'),path:'/preview'});
  assert.ok(invalid.notices.length);assert.equal(invalid.text,'');
});
