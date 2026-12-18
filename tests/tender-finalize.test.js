import assert from 'node:assert/strict';
import test from 'node:test';
import JSZip from 'jszip';
import { prepareTenderEdition, mountTenderFinalize } from '../src/tender-finalize.js';
import { cleanTenderAnalysis } from '../src/tender-workflow.js';
import { readFile, readdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import express from 'express';
import { mountTenderMaterials } from '../src/tender-materials.js';
import { assertApprovedLot } from '../src/tender-projects.js';
import { audit, transaction } from '../src/platform.js';

test('定稿逐项检查原件、材料有效期、不适用理由和随标保证金要求', () => {
  const item = { id: 'R001', key: 'license', required: true, evidenceRequired: true };
  const material = { key: item.key, confirmed: true, notes: '已核对', notApplicable: false, rationale: '' };
  const proof = { id: 9, key: item.key, name: '营业执照.png', provenance: { validTo: '2026-12-30' } };
  function prepare(materials, files = [], lot = {}) {
    return prepareTenderEdition({ content: '正文' }, { bondRequired: true, deadlineAt: '2026-12-31T09:00:00+08:00', ...lot },
      { items: [item] }, materials, files, [], new Date('2026-12-09T16:01:00Z'));
  }
  assert.match(prepare([]).warnings.join(), /尚未确认/);
  assert.match(prepare([material]).warnings.join(), /缺少要求的原件/);
  assert.match(prepare([material], [proof]).warnings.join(), /未覆盖/);
  assert.match(prepare([{ ...material, notApplicable: true }]).warnings.join(), /不适用/);
  assert.deepEqual(prepare([{ ...material, notApplicable: true, rationale: '本标段免交' }]).warnings, []);
  const valid = { ...proof, provenance: { validFrom: '2026-12-10', validTo: '2026-12-31' } };
  assert.deepEqual(prepare([material], [valid]).warnings, []);
  assert.match(prepare([material], [valid], { bondProofRequired: true }).warnings.join(), /保证金/);
  assert.equal(prepare([{ ...material, confirmed: false }], [valid]).files.length, 0);
  const clause = { ...item,requirement:'投标人自身营业执照',line:1 };
  const partner = { ...valid, provenance:{ ...valid.provenance,kind:'company',branchId:2 } };
  const assess = requirement => prepareTenderEdition({ content:'正文' },{branchId:1}, { items:[{...clause,requirement}] },
    [{...material,confirmedBranchId:1}],[partner],[],new Date('2026-12-10'));
  assert.match(assess(clause.requirement).advisories.join(), /投标人自身/);
  assert.deepEqual(assess('合作制造商的营业执照').advisories,[]);
});

test('归档实际原件、冻结双格式和敏感权限', { skip: !process.env.TENDER_FINALIZE_TEST_DATABASE_URL }, async t => {
  const uri = process.env.TENDER_FINALIZE_TEST_DATABASE_URL;
  const schema = 'tender_final_test_' + process.pid + '_' + Date.now();
  const owner = new pg.Pool({ connectionString: uri });
  await owner.query('CREATE SCHEMA ' + schema);
  const db = new pg.Pool({ connectionString: uri, options: '-c search_path=' + schema + ',public' });
  t.after(async () => {
    await db.end();
    await owner.query('DROP SCHEMA ' + schema + ' CASCADE');
    await owner.end();
  });
  for (const name of ['schema-platform','schema-ledger','schema-tenders','schema-tender-projects','schema-tender-library','schema-tender-workspace','schema-tender-finalize']) {
    await db.query(await readFile(new URL('../src/' + name + '.sql', import.meta.url), 'utf8'));
  }
  const first = (sql, values = []) => db.query(sql, values).then(r => r.rows[0].id);
  const userId = await first("INSERT INTO users(username,name,password_hash) VALUES('test','制作员','disabled') RETURNING id");
  const branch = await first("INSERT INTO branches(code,name) VALUES('A','投标单位') RETURNING id");
  const other = await first("INSERT INTO branches(code,name) VALUES('B','其他单位') RETURNING id");
  const manager = await first("INSERT INTO users(username,name,password_hash,branch_id) VALUES('manager','负责人','disabled',$1) RETURNING id", [branch]);
  const projectId = await first("INSERT INTO tender_projects(owner_id,responsible_id,name,status) VALUES($1,$1,'立项','preparing') RETURNING id", [userId]);
  await db.query('UPDATE tender_projects SET branch_id=$1,responsible_id=$2 WHERE id=$3', [branch,manager,projectId]);
  const lotId = await first("INSERT INTO tender_lots(project_id,name,maker_id,review_status) VALUES($1,'一标段',$2,'approved') RETURNING id", [projectId,userId]);
  const batchId = await transaction(db,async client => {
    const {rows:[batch]} = await client.query(`INSERT INTO tender_project_submissions(project_id,lot_ids,submitted_by,status,decided_by,decided_at)
      VALUES($1,ARRAY[$2::integer],$3,'approved',$4,now()) RETURNING id`, [projectId,lotId,userId,manager]);
    for (const [revision,action,actor,name] of [[1,'submit',userId,'提交员'],[2,'approve',manager,'审批员']]) {
      await client.query(`INSERT INTO tender_lot_history(lot_id,revision,action,actor_id,actor_name,snapshot)
        VALUES($1,$2,$3,$4,$5,$6)`, [lotId,revision,action,actor,name,{project:{id:projectId,branch_id:branch},lot:{id:lotId,name:'一标段'}}]);
    }
    return batch.id;
  });
  const text = '需提交营业执照';
  const analysis = cleanTenderAnalysis({ items: [{ type: 'qualification', section: '资格', quote: text, requirement: text, line: 1,
    material: '营业执照', required: true, evidenceRequired: true }] }, text);
  const draft = await first(`INSERT INTO tender_drafts(owner_id,title,content,project_id,analysis,requirements)
    VALUES($1,'测试标书','# 资格响应 [R001]',$2,$3,$4) RETURNING id`, [userId,projectId,analysis,text]);
  const key = analysis.items[0].key;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const permissions = req.headers['x-sensitive'] === 'yes' ? ['tender.write','tender.sensitive'] : ['tender.write'];
    req.user = { id: userId, name: '制作员', branchId: branch, permissions };
    if (req.headers['x-role'] === 'manager' || req.headers['x-role'] === 'outside') {
      req.user = { id: manager, name: '负责人', branchId: req.headers['x-role'] === 'outside' ? other : branch,
        permissions: ['tender.project', ...permissions.filter(p => p === 'tender.sensitive')] };
    }
    next();
  });
  const attachmentDir = await mkdtemp(join(tmpdir(),'tender-archive-'));
  t.after(() => rm(attachmentDir, {recursive:true,force:true}));
  const deps = { attachmentDir, pool: db, audit, transaction, assertApprovedLot,
    async ownedDraft(req, client = db, lock = false) {
      const { rows: [row] } = await client.query(`SELECT *,owner_id AS "ownerId",project_id AS "projectId" FROM tender_drafts WHERE id=$1 AND owner_id=$2` +
        (lock ? ' FOR UPDATE' : ''), [req.params.draftId,req.user.id]);
      return { ...row, lotId };
    },
  };
  mountTenderFinalize(app, deps);
  mountTenderMaterials(app, deps);
  app.use((e, _req, res, _next) => res.status(e.status || 500).send(e.message));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = 'http://127.0.0.1:' + server.address().port + '/api/tenders';
  async function request(path, status, data, sensitive = true, role = 'maker') {
    const resp = await fetch(url + path, { method: data ? 'POST' : 'GET',
      headers: { 'content-type':'application/json', 'x-role': role, 'x-sensitive': sensitive ? 'yes' : 'no' }, body: JSON.stringify(data) });
    if (resp.status !== status) assert.fail(resp.status + ' ' + await resp.text());
    return resp;
  }
  const base = '/drafts/' + draft;
  await request(base + '/archive', 409, { revision: 1 });
  const preview = await request(base + '/preview', 200, {});
  assert.equal(Buffer.from(await preview.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVU8AAAAASUVORK5CYII=', 'base64');
  await db.query('INSERT INTO tender_materials(draft_id,item_key,requirement,notes,confirmed) VALUES($1,$2,$3,$3,true)', [draft,key,text]);
  const proofId = await first(`INSERT INTO tender_material_files(draft_id,item_key,filename,mime_type,digest,document,library_sensitive)
    VALUES($1,$2,'证件.png','image/png','proof-digest',$3,true) RETURNING id`, [draft,key,png]);
  const sourceId = await first(`INSERT INTO tender_sources(draft_id,name,mime_type,digest,document,extracted)
    VALUES($1,'招标文件.txt','text/plain','source-digest',$2,$3) RETURNING id`, [draft,Buffer.from(text),text]);
  const confirm = await fetch(url + base + '/materials/' + key, { method: 'PUT',
    headers: { 'content-type':'application/json','x-sensitive':'yes','x-draft-revision':'1' },
    body: JSON.stringify({ notes:text,confirmed:true }) });
  assert.equal(confirm.status,200,await confirm.text());
  const check = await (await request(base + '/materials',200)).json();
  assert.equal(check.items[0].confirmed,true);
  assert.equal(check.items[0].files[0].fromLibrary,false);
  await request(base + '/archive', 409, { revision: 1 });
  await request(base + '/archive', 403, { revision: 2 }, false);
  const record = await first("INSERT INTO tender_library_records(kind,branch_id,created_by,sensitive) VALUES('performance',$1,$2,true) RETURNING id", [other,userId]);
  const cited = {recordId:record,kind:'performance',branchId:other,citedForBranchId:branch};
  await db.query('UPDATE tender_material_files SET library_provenance=$1 WHERE id=$2',[cited,proofId]);
  await request(base + '/archive',409,{revision:2});
  await db.query('UPDATE tender_library_records SET grant_branches=ARRAY[$1::integer] WHERE id=$2',[branch,record]);
  await db.query('UPDATE tender_material_files SET library_provenance=$1 WHERE id=$2',[{...cited,citedForBranchId:other},proofId]);
  await request(base + '/archive',409,{revision:2});
  await db.query('UPDATE tender_material_files SET library_provenance=$1 WHERE id=$2',[cited,proofId]);
  await db.query('UPDATE tender_materials SET confirmed_branch_id=$1 WHERE draft_id=$2',[other,draft]);
  assert.match(await (await request(base + '/archive',409,{revision:2})).text(), /重新确认/);
  await db.query('UPDATE tender_materials SET confirmed_branch_id=$1 WHERE draft_id=$2',[branch,draft]);
  const simultaneous = await Promise.all([1, 2].map(() => fetch(url + base + '/archive', {
    method: 'POST', headers: { 'content-type':'application/json', 'x-sensitive':'yes' }, body: JSON.stringify({ revision: 2 }),
  })));
  assert.deepEqual(simultaneous.map(r => r.status).sort(), [200, 201]);
  const [firstArchive, repeatedArchive] = await Promise.all(simultaneous.map(r => r.json()));
  const { id } = firstArchive;
  assert.equal(repeatedArchive.id, id);
  assert.equal((await (await request(base + '/archive', 200, { revision: 2 })).json()).id, id);
  const path = '/archives/' + id;
  const detail = await (await request(path, 200)).json();
  assert.equal(detail.snapshot.approval.submissionId,batchId);
  assert.equal(detail.snapshot.approval.reviewerName,'审批员');
  assert.equal(detail.snapshot.approval.approvedFields.project.branch_id,branch);
  await db.query("UPDATE tender_project_submissions SET reason='新的说明' WHERE id=$1",[batchId]);
  assert.equal((await (await request(path,200)).json()).snapshot.approval.reason,'');
  const list = '/archives?projectId=' + projectId;
  assert.deepEqual((await (await request(list, 200, undefined, true, 'manager')).json()).items.map(a => a.id), [id]);
  assert.equal((await (await request(list, 200, undefined, false, 'manager')).json()).items.length, 0);
  assert.equal((await (await request(list, 200, undefined, true, 'outside')).json()).items.length, 0);
  await request(path + '/export?format=pdf', 404, undefined, true, 'outside');
  await request(path + '/export?format=pdf', 200, undefined, true, 'manager');
  await request(path + '/export?format=pdf', 403, undefined, false, 'manager');
  assert.equal(Buffer.from(await (await request(path + '/files/source/' + sourceId, 200)).arrayBuffer()).toString(), text);
  const pdf = Buffer.from(await (await request(path + '/export?format=pdf', 200)).arrayBuffer());
  const word = Buffer.from(await (await request(path + '/export?format=docx', 200)).arrayBuffer());
  const folder = join(attachmentDir,'tenders');
  const copies = await readdir(folder);
  assert.equal(copies.length,2);
  for (const [ext, bytes] of [['.pdf',pdf],['.docx',word]]) {
    assert.deepEqual(await readFile(join(folder,copies.find(name=>name.endsWith(ext)))),bytes);
  }
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  const zip = await JSZip.loadAsync(word);
  assert.ok(zip.file(/^word\/media\/.+\.jpe?g$/i).length);
  assert.match(await zip.file('word/document.xml').async('string'), /PAGEREF/);
  await db.query('DELETE FROM tender_material_files WHERE id=$1', [proofId]);
  await db.query("UPDATE tender_drafts SET content='新正文',revision=3 WHERE id=$1", [draft]);
  await request(path + '/export', 403, undefined, false);
  await request(path + '/files/proof/' + proofId, 403, undefined, false);
  assert.deepEqual(Buffer.from(await (await request(path + '/files/proof/' + proofId, 200)).arrayBuffer()), png);
  assert.deepEqual(Buffer.from(await (await request(path + '/export?format=pdf', 200)).arrayBuffer()), pdf);
  assert.deepEqual(Buffer.from(await (await request(path + '/export?format=docx', 200)).arrayBuffer()), word);
});
