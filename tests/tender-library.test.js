import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import pg from 'pg';
import { cleanTenderAnalysis } from '../src/tender-workflow.js';
import { mountTenderLibrary, assertLibrarySnapshotAccess } from '../src/tender-library.js';
import { assertApprovedLot } from '../src/tender-projects.js';
import { certificateCandidates, resolveCertificateFields } from '../src/company-certificate-reader.js';
import { mountTenderModels } from '../src/tender-models.js';
import { mountSettings } from '../src/settings.js';
import { transaction } from '../src/platform.js';

test('证书明确编号及有效期识别，冲突值留给人工确认',()=>{
  const parse=(...texts)=>resolveCertificateFields(texts.map(certificateCandidates));
  const certificate='证 书 编 号：C2024Q001-55\n有效期自 2024年6月1日至2027年5月31日';
  assert.deepEqual(parse(certificate),{fields:{identifier:'C2024Q001-55',validFrom:'2024-06-01',validTo:'2027-05-31'},uncertain:[]});
  assert.deepEqual(parse('统一社会信用代码 91110108710234567A\n营业期限：2001年8月9日至长期').fields,
    {identifier:'91110108710234567A',validFrom:'2001-08-09'});
  assert.deepEqual(parse('证书号: A12345\n有效期限 2024.02.29 - 2027.02.28','Certificate No.: B999').uncertain,['identifier']);
  assert.deepEqual(parse('成立日期：2020年1月1日\n有效期止：2026-02-30').fields,{});
  assert.deepEqual(parse('证书签发日期：2024年4月10日\n证书有效至\n２０２７年５月３１日').fields,{validTo:'2027-05-31'});
  assert.deepEqual(parse('生效日期 2024/6/1\n有效期截至：2027.5.31').fields,{validFrom:'2024-06-01',validTo:'2027-05-31'});
  assert.deepEqual(parse('VALID FROM: 2024-6-1\nExpiry date: 2027/5/31').fields,{validFrom:'2024-06-01',validTo:'2027-05-31'});
  assert.deepEqual(parse('经营期限：自2024年6月1日起长期有效'),{fields:{validFrom:'2024-06-01'},uncertain:[],longTerm:true});
  assert.deepEqual(parse('有效期限 无固定期限','有效期至 2027年5月31日'),{fields:{},uncertain:['validTo']});
  const mixed='统一社会信用代码：９１３５０１００ Ｍ０００１００Ｙ４３\n资质证书编号：D 2 1 1 0 0 1 – 55';
  const fieldsFor=(input,mode)=>resolveCertificateFields([certificateCandidates(input,mode)],mode).fields;
  assert.equal(fieldsFor(mixed,'credit').identifier,'91350100M000100Y43');
  assert.equal(fieldsFor(mixed,'number').identifier,'D211001-55');
  assert.equal(fieldsFor('建筑业企业资质证书\n编号：D211001-55','number').identifier,'D211001-55');
  assert.equal(fieldsFor('营业执照（副本）\n91350100M000100Y43','credit').identifier,'91350100M000100Y43');
  assert.equal(fieldsFor('营业执照\n91350100M000100Y44','credit').identifier,undefined);
  assert.equal(fieldsFor('统一社会信用代码：9135O100M000100Y43','credit').identifier,'91350100M000100Y43');

});

// Run against a disposable test database. Tables and fixtures live in an isolated schema.
test('投标资料的归属、发布、授权、引用及原件保留', { skip: !process.env.TENDER_LIBRARY_TEST_DATABASE_URL }, async t => {
  const schema='library_test_'+process.pid+'_'+Date.now();
  const owner=new pg.Pool({connectionString:process.env.TENDER_LIBRARY_TEST_DATABASE_URL});
  await owner.query('CREATE SCHEMA '+schema);
  const db=new pg.Pool({connectionString:process.env.TENDER_LIBRARY_TEST_DATABASE_URL, options:'-c search_path='+schema+',public'});
  t.after(async()=>{await db.end();await owner.query('DROP SCHEMA '+schema+' CASCADE');await owner.end();});
  for (const file of ['schema-platform','schema-ledger','schema-tenders','schema-tender-projects','schema-tender-library']) {
    await db.query(await readFile(new URL('../src/'+file+'.sql',import.meta.url),'utf8'));
  }
  const first=(sql,values)=>db.query(sql,values).then(result=>result.rows[0].id);
  const a=await first("INSERT INTO branches(code,name) VALUES('TEST-A','签约公司') RETURNING id");
  const b=await first("INSERT INTO branches(code,name) VALUES('TEST-B','项目公司') RETURNING id");
  const uid=await first("INSERT INTO users(username,name,password_hash,branch_id) VALUES('fixture','测试','disabled',$1) RETURNING id",[b]);
  const p=await first("INSERT INTO projects(branch_id,number,name,created_by,updated_by) VALUES($1,'p','项目',$2,$2) RETURNING id",[b,uid]);
  const contract=await first(`INSERT INTO contracts(project_id,number,name,type,party_b,signed_date,amount,status,created_by,updated_by)
    VALUES($1,'c','试验业绩','upstream','签约公司',current_date,100,'approved',$2,$2) RETURNING id`,[p,uid]);
  const tender=await first("INSERT INTO tender_projects(owner_id,responsible_id,name,status,branch_id) VALUES($1,$1,'标书','preparing',$2) RETURNING id",[uid,b]);
  const lot=await first("INSERT INTO tender_lots(project_id,name,maker_id,review_status) VALUES($1,'标段',$2,'approved') RETURNING id",[tender,uid]);
  const requirements='需提交证明';
  const analysis=cleanTenderAnalysis({items:[{type:'qualification',requirement:requirements,section:'业绩',line:1,quote:requirements}]},requirements);
  const draft=await first("INSERT INTO tender_drafts(owner_id,title,content,project_id,requirements,analysis) VALUES($1,'标书','', $2,$3,$4) RETURNING id",[uid,tender,requirements,analysis]);
  const directory=await mkdtemp(join(tmpdir(),'tender-test-proofs-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const storedName=randomUUID();
  const contractProof='%PDF-1.4\nproof';
  await writeFile(join(directory,storedName),contractProof);
  await db.query(`INSERT INTO attachments(kind,record_id,original_name,stored_name,mime_type,size,created_by)
    VALUES('contracts',$1,'台账合同.pdf',$2,'application/pdf',$3,$4)`,[contract,storedName,contractProof.length,uid]);
  const app=express();
  app.use(express.json());
  const reviewer=await first("INSERT INTO users(username,name,password_hash,branch_id) VALUES('reviewer','复核','disabled',$1) RETURNING id",[b]);
  const admin={id:uid,branchId:null,sectorIds:null,permissions:['system.admin','tender.library','tender.write','tender.sensitive']};
  const maker={id:uid,branchId:b,sectorIds:null,permissions:['tender.write']};
  app.use((req,_res,next)=>{req.user=({maker,independent:{...admin,id:reviewer},maintainer:{...maker,id:reviewer,permissions:['tender.library']},other:{...maker,id:reviewer,branchId:a,permissions:['tender.library']}})[req.headers['x-role']] ?? admin;next();});
  mountTenderLibrary(app,{pool:db,assertApprovedLot,attachmentDir:directory,
    permit(user,p){if (!user.permissions.includes(p)) throw Object.assign(new Error('forbidden'),{status:403});},
    async ownedDraft(req,conn,lock,id=req.params.draftId) {
      return (await conn.query('SELECT id,revision,analysis,requirements FROM tender_drafts WHERE id=$1'+(lock ? ' FOR UPDATE' : ''),[id])).rows
        .map(row=>({...row,lotId:lot}))[0];
    },
    transaction,async audit(){},
  });
  mountSettings(app,{pool:db,attachmentDir:directory,transaction,async audit(){}});
  mountTenderModels(app,{pool:db,attachmentDir:directory,transaction:(pool,work)=>work(pool),async audit(){}});
  app.use((error,_req,res,_next)=>res.status(error.status || 500).json({error:error.message}));
  const server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const host='http://127.0.0.1:'+server.address().port+'/api/tenders';
  async function request(url,method='GET',data,role='admin',expect=200) {
    const headers={'x-role':role};
    const multipart=data instanceof FormData;
    if (!multipart && data) headers['Content-Type']='application/json';
    const response=await fetch((url.startsWith('/admin/') ? new URL('/api'+url,host) : host+url),
      {method,headers,body:multipart ? data : JSON.stringify(data)});
    const result=response.headers.get('content-type')?.includes('json') ? await response.json() : await response.text();
    assert.equal(response.status,expect,JSON.stringify(result));
    return result;
  }
  function bundle(metadata,...files) {
    const form=new FormData();
    form.set('metadata',JSON.stringify(metadata));
    for (const [name,contents] of files) form.append('files',new Blob([contents]),name);
    return form;
  }
  const findLibrary=async (kind,q,role='admin')=>
    (await request('/library?'+new URLSearchParams({kind,q}),'GET',undefined,role)).items;
  const {items:contracts}=await request('/library/contracts');
  assert.equal(contracts[0].branchId,a);
  assert.equal(contracts[0].proofCount,1);
  assert.equal((await request('/library/contracts?q='+encodeURIComponent('项目 签约 试验'))).items[0].id,contract);
  const unmatched=await first(`INSERT INTO contracts(project_id,number,name,type,party_b,signed_date,amount,status,created_by,updated_by)
    VALUES($1,'c2','待归属','upstream','未登记的乙方',current_date,100,'approved',$2,$2) RETURNING id`,[p,uid]);
  await request('/library','POST',{kind:'performance',contractId:unmatched},'admin',400);
  const mapped=await request('/library','POST',{kind:'performance',contractId:unmatched,branchId:b},'admin',201);
  const imported=await request('/library/'+mapped.recordId+'/versions/'+mapped.versionId);
  assert.equal(imported.details.partyB,'未登记的乙方');
  assert.equal(imported.details.identifier,'c2');

  const manual={kind:'performance',branchId:b,title:'手工登记业绩',validFrom:'2100-01-01',validTo:'1900-01-01',
    details:{partyB:'错误乙方',project:'测试项目',partyA:'测试甲方',identifier:'手工编号',description:'项目内容'}};
  await request('/library','POST',{...manual,branchId:a},'maintainer',404);
  const created=await request('/library','POST',manual,'maintainer',201);
  const manualUrl='/library/'+created.recordId+'/versions/'+created.versionId;
  const saved=await request(manualUrl);
  assert.equal(saved.details.partyB,'项目公司');
  assert.equal(saved.details.project,'测试项目');
  assert.equal(saved.details.description,'项目内容');
  assert.equal(saved.details.identifier,undefined);
  assert.equal(saved.validFrom,null);
  assert.equal(saved.validTo,null);
  await request(manualUrl,'PUT',{...manual,branchId:a,details:{...manual.details,description:'修订说明'}},'maintainer');
  const edited=await request(manualUrl);
  assert.equal(edited.branchId,b);
  assert.equal(edited.details.partyB,'项目公司');
  assert.equal(edited.details.description,'修订说明');
  assert.equal((await findLibrary('performance','甲方 修订 手工'))[0].recordId,created.recordId);
  assert.equal((await findLibrary('performance','修订','other')).length,0);
  assert.equal(edited.validTo,null);
  const data={kind:'performance',contractId:contract,branchId:b,copyContractProofs:true};
  await request('/library','POST',bundle(data,['伪装.bin','invalid']),'admin',400);
  const r=await request('/library','POST',bundle(data,['验收.pdf','%PDF-1.4\nadditional']),'admin',201);
  const url='/library/'+r.recordId+'/versions/'+r.versionId;
  const {files}=await request(url);
  const f=files.find(item=>item.name==='台账合同.pdf');
  const f2=files.find(item=>item.name==='验收.pdf');
  assert.ok(f && f2);
  const preview=await fetch(host+'/library/files/'+f.id+'?preview=1');
  assert.equal(preview.status,200);
  assert.match(preview.headers.get('content-disposition'),/^inline/);
  assert.equal(preview.headers.get('x-frame-options'),'SAMEORIGIN');
  assert.equal(await preview.text(),contractProof);
  const download=await fetch(host+'/library/files/'+f.id);
  assert.match(download.headers.get('content-disposition'),/^attachment/);
  await request(url+'/publish','POST');
  const candidates='/drafts/'+draft+'/library';
  const cite=candidates+'/'+analysis.items[0].key+'/cite';
  assert.equal((await request(candidates,'GET',undefined,'maker')).items.length,0);
  await request('/library/files/'+f.id+'?draftId='+draft,'GET',undefined,'maker',404);
  await request('/library/'+r.recordId+'/grants','PUT',{branches:[b]});
  assert.equal((await request(candidates,'GET',undefined,'maker')).items[0].branchId,a);
  assert.equal((await request(cite,'POST',{revision:1,fileIds:[f.id,f2.id]},'maker')).revision,2);
  assert.equal((await request(cite,'POST',{revision:2,fileIds:[f.id]},'maker')).files,0);
  await request('/library/'+r.recordId+'/grants','PUT',{branches:[]});
  await request(cite,'POST',{revision:2,fileIds:[f.id]},'maker',409);
  const next=await request('/library/'+r.recordId+'/versions','POST',undefined,'admin',201);
  const nextUrl='/library/'+r.recordId+'/versions/'+next.versionId;
  await db.query("UPDATE tender_library_versions SET valid_to='2000-01-01' WHERE id=$1",[next.versionId]);
  await request(nextUrl,'PUT',{title:'续版业绩',validTo:'2099-01-01'});
  assert.equal((await request(nextUrl)).validTo,'2000-01-01');
  await request(nextUrl+'/publish','POST');
  await request('/library/'+r.recordId+'/grants','PUT',{branches:[b]});
  assert.equal((await request(candidates,'GET',undefined,'maker')).items.length,0);
  await request('/library/files/'+f.id+'?draftId='+draft,'GET',undefined,'maker',404);
  const snapshot=(await db.query('SELECT document,library_provenance FROM tender_material_files WHERE draft_id=$1 ORDER BY id',[draft])).rows.find(file=>file.library_provenance.fileId===f.id);
  assert.equal(snapshot.document.toString(),'%PDF-1.4\nproof');
  assert.equal(snapshot.library_provenance.versionId,r.versionId);
  await request('/library/'+r.recordId,'DELETE',undefined,'maintainer',404);
  await request('/library/'+r.recordId,'DELETE');
  await request(url,'GET',undefined,'admin',404);
  await request('/library/files/'+f.id+'?preview=1','GET',undefined,'admin',404);
  assert.equal((await db.query("SELECT document FROM tender_material_files WHERE draft_id=$1 AND library_provenance->>'fileId'=$2",[draft,String(f.id)])).rows[0].document.toString(),contractProof);
  await request('/library','POST',data,'admin',201);

  const sensitive=await request('/library','POST',{kind:'company',branchId:b,title:'法定代表人身份证',details:{subtype:'身份证'},sensitive:true},'admin',201);
  const sensitiveUrl='/library/'+sensitive.recordId+'/versions/'+sensitive.versionId;
  const sensitiveFile=new FormData();
  sensitiveFile.set('file',new Blob(['%PDF-id']),'身份证.pdf');
  const sf=await request(sensitiveUrl+'/files','POST',sensitiveFile,'admin',201);
  await request(sensitiveUrl+'/publish','POST');
  assert.equal((await findLibrary('company','代表人','maintainer')).length,0);
  await request('/library/files/'+sf.id+'?draftId='+draft,'GET',undefined,'maker',404);
  await request(cite,'POST',{revision:2,fileIds:[sf.id]},'maker',409);
  await request(cite,'POST',{revision:2,fileIds:[sf.id]},'admin');
  await assert.rejects(assertLibrarySnapshotAccess(db,maker,draft),error=>error.status===403);
  const insertExternal=(name,contents)=>first(`INSERT INTO tender_material_files(draft_id,item_key,filename,mime_type,digest,document)
    VALUES($1,$2,$3,'application/pdf',$4,$5) RETURNING id`,[draft,analysis.items[0].key,name,name,Buffer.from(contents)]);
  const external=await insertExternal('补件.pdf','%PDF-external');
  const proposalPath=fileId=>'/drafts/'+draft+'/materials/files/'+fileId+'/library-proposal';
  const proposal={kind:'company',title:'维护审核外部资质',note:'外部提供',revision:3};
  const suggested=await request(proposalPath(external),'POST',proposal,'maker',201);
  assert.equal((await request(proposalPath(external),'POST',proposal,'maker')).id,suggested.id);
  const decision='/library/proposals/'+suggested.id+'/decision';
  assert.equal((await request('/library/proposals','GET',undefined,'other')).items.length,0);
  await request('/library/proposals/'+suggested.id+'/file','GET',undefined,'other',404);
  await request(decision,'POST',{status:'approved'},'other',404);
  assert.equal((await request('/library/proposals','GET',undefined,'admin')).items.length,0);
  await request(decision,'POST',{status:'approved'},'admin',404);
  await request(decision,'POST',{status:'rejected',reason:'退回'},'admin',404);
  await db.query('DELETE FROM tender_material_files WHERE id=$1',[external]);
  assert.equal(await request('/library/proposals/'+suggested.id+'/file','GET',undefined,'maintainer'),'%PDF-external');
  const proposalProof=await fetch(host+'/library/proposals/'+suggested.id+'/file?preview=1',{headers:{'x-role':'maintainer'}});
  assert.match(proposalProof.headers.get('content-disposition'),/^inline/);
  await request(decision,'POST',bundle({status:'approved'},['坏.pdf','bad']),'maintainer',400);
  const promoted=await request(decision,'POST',bundle({status:'approved'},['补充证明.pdf','%PDF-extra']),'maintainer');
  assert.equal((await db.query('SELECT count(*)::int AS count FROM tender_library_files WHERE version_id=$1',[promoted.versionId])).rows[0].count,2);
  assert.equal((await request(decision,'POST',{status:'approved'},'maintainer')).versionId,promoted.versionId);
  const {rows:[stored]}=await db.query(`SELECT status,document FROM tender_library_versions JOIN tender_library_files
    ON version_id=tender_library_versions.id WHERE version_id=$1 AND filename='补件.pdf'`,[promoted.versionId]);
  assert.equal(stored.status,'draft');assert.equal(stored.document.toString(),'%PDF-external');
  const deniedFile=await insertExternal('另一补件.pdf','%PDF-return');
  const rejected=await request(proposalPath(deniedFile),'POST',proposal,'maker',201);
  await request('/library/proposals/'+rejected.id+'/decision','POST',{status:'rejected'},'maintainer',400);
  await request('/library/proposals/'+rejected.id+'/decision','POST',{status:'rejected',reason:'缺少出具单位'},'maintainer');
  assert.equal((await request(proposalPath(deniedFile),'GET',undefined,'maker')).proposal.decisionNote,'缺少出具单位');
  const identityFile=await insertExternal('身份证.pdf','%PDF-identity');
  await request(proposalPath(identityFile),'POST',proposal,'maker',403);
  const confidential=await request(proposalPath(identityFile),'POST',proposal,'admin',201);
  assert.equal((await request('/library/proposals','GET',undefined,'maintainer')).items.length,0);
  await request('/library/proposals/'+confidential.id+'/file','GET',undefined,'maintainer',404);
  await request('/library/proposals/'+confidential.id+'/decision','POST',{status:'approved'},'maintainer',404);
  assert.equal(confidential.revision,4);
  const relabeled=await insertExternal('另份证明.pdf','%PDF-classify');
  const requesting=await request(proposalPath(relabeled),'POST',{...proposal,revision:4},'maker',201);
  const approvePath='/library/proposals/'+requesting.id+'/decision';
  await request(approvePath,'POST',{status:'approved',sensitive:true},'maintainer',403);
  await request(approvePath,'POST',{status:'approved',sensitive:true},'independent');
  await assert.rejects(assertLibrarySnapshotAccess(db,maker,draft,relabeled),error=>error.status===403);
  const {rows:[identity]}=await db.query('INSERT INTO supplier_identities DEFAULT VALUES RETURNING id');
  const supplier=await first("INSERT INTO supplier_catalog(identity_id,name) VALUES($1,'资料测试供应商') RETURNING id",[identity.id]);
  const report={kind:'report',branchId:a,supplierId:supplier,title:'检测报告',details:{category:'板材',model:'S-500'}};
  await request('/library','POST',{...report,details:{}},'admin',400);
  const sr=await request('/library','POST',report,'admin',201);
  const srPath='/library/'+sr.recordId+'/versions/'+sr.versionId;
  const doc=new FormData();
  doc.set('file',new Blob(['%PDF-report']),'报告.pdf');
  await request(srPath+'/files','POST',doc,'admin',201);
  await request(srPath+'/publish','POST');
  const matching=await request(candidates+'?kind=report&model=S-500&supplier='+encodeURIComponent('测试供应商'),'GET',undefined,'maker');
  assert.equal(matching.items.length,1);
  assert.equal(matching.items[0].supplierId,supplier);
  assert.equal((await findLibrary('report','ｓ５００ 测试供 板材'))[0].recordId,sr.recordId);
  for (const q of ['测试供 不存在','%','_','identifier']) assert.equal((await findLibrary('report',q)).length,0);
  const fuzzy=new URLSearchParams({q:'报告.pdf 供',category:'板',model:'s50',supplier:'商 测试'});
  assert.equal((await request(candidates+'?'+fuzzy,'GET',undefined,'maker')).items[0].recordId,sr.recordId);
  assert.equal((await request(candidates+'?model=wrong','GET',undefined,'maker')).items.length,0);
  await request('/library/'+sr.recordId,'DELETE');
  assert.equal((await request(candidates+'?kind=report','GET',undefined,'maker')).items.length,0);
  await request('/library/files/'+matching.items[0].files[0].id+'?preview=1&draftId='+draft,'GET',undefined,'maker',404);
  const mislabeled=await request('/library','POST',{kind:'company',branchId:b,title:'普通证明'},'admin',201);
  const wrongFile=new FormData();
  wrongFile.set('file',new Blob(['%PDF-id']),'身份证.pdf');
  await request('/library/'+mislabeled.recordId+'/versions/'+mislabeled.versionId+'/files','POST',wrongFile,'admin',400);

  const {companyTypes}=await request('/library/options');
  assert.deepEqual(companyTypes.map(type=>type.label),[
    '营业执照副本','企业资质','环境管理体系认证','质量管理体系认证','职业健康安全管理体系认证',
  ]);
  const typeId=companyTypes[0].id;
  const certificateBody={kind:'company',title:'登记证书',branchId:b,companyTypeId:typeId,details:{subtype:'覆盖字典',issuer:'新出具单位',identifier:'C123'}};
  await request('/library','POST',{...certificateBody,companyTypeId:2147483647},'admin',400);
  const certificate=await request('/library','POST',bundle(certificateBody,['证书.pdf','%PDF-certificate']),'admin',201);
  const certificateUrl='/library/'+certificate.recordId+'/versions/'+certificate.versionId;
  const savedCertificate=await request(certificateUrl);
  assert.equal(savedCertificate.companyTypeId,typeId);
  assert.equal(savedCertificate.details.subtype,'营业执照副本');
  assert.equal(savedCertificate.details.issuer,undefined);
  assert.equal((await findLibrary('company','副本 ｃ１２ 项目公司'))[0].recordId,certificate.recordId);
  const dictionaryUrl='/admin/dictionaries/'+typeId;
  await request(dictionaryUrl,'DELETE',undefined,'admin',409);
  await request(certificateUrl+'/publish','POST');
  const revised=await request('/library/'+certificate.recordId+'/versions','POST',undefined,'admin',201);
  const revisedUrl='/library/'+certificate.recordId+'/versions/'+revised.versionId;
  await request(dictionaryUrl,'PUT',{active:false,label:'停用前调整过的名称'});
  await request(revisedUrl,'PUT',{...certificateBody,title:'更新证书'});
  assert.equal((await request(revisedUrl)).companyTypeId,typeId);
  await request('/library','POST',certificateBody,'admin',400);
  await request(dictionaryUrl,'PUT',{active:false,label:'最后一次字典名称'});
  await request(dictionaryUrl,'DELETE');
  assert.ok(!(await request('/admin/dictionaries')).items.some(item=>item.id===typeId));
  assert.ok(!(await request('/library/options')).companyTypes.some(item=>item.id===typeId));
  assert.deepEqual(await request(certificateUrl),{...savedCertificate,status:'published',grants:[]});
  await request(revisedUrl,'PUT',{...certificateBody,title:'删除类型后编辑原草稿'});
  assert.equal((await request(revisedUrl)).details.subtype,'停用前调整过的名称');
  await request('/library','POST',certificateBody,'admin',400);
  await request(dictionaryUrl,'DELETE',undefined,'admin',404);
  const replacement=await request('/admin/dictionaries','POST',{
    category:'company_certificate_types',label:'最后一次字典名称',active:true,sortOrder:50,
  },'admin',201);
  assert.notEqual(replacement.id,typeId);
  await request('/library/certificate-preview','POST',bundle({},['假附件.pdf','文字']),'maker',403);
  await request('/library/certificate-preview','POST',bundle({},['假附件.pdf','文字']),'admin',400);

  const configured=await fetch(new URL('/api/admin/tender-models/deepseek',host),{
    method:'PUT',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({model:'deepseek-v4-pro',enabled:true,key:'test-vision-key'}),
  });
  assert.equal(configured.status,200);
  const realFetch=globalThis.fetch;
  const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXbEAAAAASUVORK5CYII=';
  const image=['资质.jpg',Buffer.from(png,'base64')];
  const certificatePreview='/library/certificate-preview';
  const vision=t.mock.method(globalThis,'fetch',async(url,options)=>{
    if (url!=='https://api.deepseek.com/chat/completions') return realFetch(url,options);
    const {model,messages}=JSON.parse(options.body);
    assert.equal(model,'deepseek-flash');
    assert.equal(messages[1].content[1].image_url.url,'data:image/png;base64,'+png);
    return Response.json({choices:[{message:{content:JSON.stringify({title:[' 营 业 执 照 （副本） ', '示例企业（测试）有限公司'],
      credit:['91350100M000100Y43','91350100M000100Y44'],numbers:['CN2024Q00666'],
      validFrom:['２０２４年６月１日'],validTo:['2027/5/31','2027-02-30']})},finish_reason:'stop'}]});
  });
  try {
    await request(certificatePreview,'POST',bundle({ai:true},image),'maker',403);
    await request(certificatePreview,'POST',bundle({ai:true,sensitive:true},image),'admin',400);
    await request(certificatePreview,'POST',bundle({ai:true},['法人身份证.png',image[1]]),'admin',400);
    const detected=await request(certificatePreview,'POST',bundle({ai:true,companyTypeId:typeId},image));
    assert.deepEqual(detected,{fields:{title:'营业执照副本',identifier:'91350100M000100Y43',
      validFrom:'2024-06-01',validTo:'2027-05-31'},uncertain:[],unreadable:0});
    const savedImage=await request(revisedUrl+'/files','POST',(()=>{
      const form=new FormData();
      form.append('file',new Blob([image[1]]),image[0]);
      return form;
    })(),'admin',201);
    assert.equal(savedImage.name,'资质.png');
    assert.equal((await fetch(host+'/library/files/'+savedImage.id+'?preview=1')).headers.get('content-type'),'image/png');
    assert.equal(vision.mock.calls.filter(call=>call.arguments[0]==='https://api.deepseek.com/chat/completions').length,1);
    assert.equal((await db.query("SELECT model FROM tender_models WHERE provider='deepseek'")).rows[0].model,'deepseek-v4-pro');
  } finally { vision.mock.restore(); }

  const vendor=await request('/library','POST',{kind:'supplier',branchId:a,supplierId:supplier,
    title:'供应资质',details:{identifier:'AB-12',issuer:'检测中心'}},'admin',201);
  assert.equal((await findLibrary('supplier','检测 供应商 ab1'))[0].recordId,vendor.recordId);
  const categories=[
    {kind:'company_other',title:'项目联络资料',branchId:b,details:{subtype:'技术资料'}},
    {kind:'supplier_performance',title:'供应商案例',branchId:a,supplierId:supplier,details:{project:'案例项目'}},
  ];
  await request('/library','POST',{...categories[1],supplierId:null},'admin',400);
  for (const document of categories) {
    const result=await request('/library','POST',bundle(document,['证明.pdf','%PDF-1.4\n'+document.kind]),'admin',201);
    const version='/library/'+result.recordId+'/versions/'+result.versionId;
    await request(version+'/publish','POST');
    const {items}=await request('/library?kind='+document.kind);
    assert.equal(items.length,1);
    assert.equal(items[0].title,document.title);
    const terms=document.kind==='company_other'?'技术 联络':'案例 测试供';
    assert.equal((await findLibrary(document.kind,terms))[0].recordId,result.recordId);
    const visible=await request(candidates+'?kind='+document.kind,'GET',undefined,'maker');
    assert.equal(visible.items.length,1);
    assert.equal(await request('/library/files/'+visible.items[0].files[0].id+'?draftId='+draft,'GET',undefined,'maker'),'%PDF-1.4\n'+document.kind);
  }
  await db.query(await readFile(new URL('../src/schema-tender-library.sql',import.meta.url),'utf8'));
});
