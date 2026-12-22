import { getAttachmentDirectory } from './settings.js';
import { storeTenderFiles } from './host-storage.js';
import {issues,official} from './tender-studio.js';
import { mountBidArchives } from './bid-archives.js';
import { createHash, randomUUID } from 'node:crypto';
import { branchIds } from './branch-scope.js';
import { HttpError } from './errors.js';
import { assertLibrarySnapshotAccess } from './tender-library.js';
import { tenderId, tenderPagination } from './tender-projects.js';
import { renderTenderEdition } from './tender-word.js';
import { tenderSourceLocations } from './tender-sources.js';
import { cleanTenderAnalysis } from './tender-workflow.js';

const digest = data => createHash('sha256').update(data).digest('hex');
const cnDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
const docxType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

function downloadable(res, name, data, mime, inline = false) {
  res.attachment(name.replace(/[\\/:"*?<>|\p{Cc}]/gu, '_')).type(mime).set('Cache-Control', 'private, no-store');
  if (inline) res.set('Content-Disposition', res.get('Content-Disposition').replace(/^attachment/, 'inline'));
  return res.send(data);
}

function checkSensitive(user, snapshot) {
  if (snapshot?.sensitive && !user.permissions.includes('tender.sensitive')) throw new HttpError(403, '当前账号无权读取含敏感原件的标书存档。');
}

export function prepareTenderEdition(draft, lot, analysis, materials, attachments, bonds, now = new Date()) {
  const warnings = [];
  const advisories = [];
  const matrix = [];
  const files = [];
  const today = cnDate.format(now);
  const deadline = lot.deadlineAt ? cnDate.format(new Date(lot.deadlineAt)) : today;
  if (!draft.content?.trim()) warnings.push('请填写并保存标书正文。');
  if (!analysis.items.length) warnings.push('请先分析并核对招标要点。');
  if (/【待补充[^】]*】/.test(draft.content)) warnings.push('正文仍有待补充占位，请补齐后保存。');
  const locations = tenderSourceLocations(draft.requirements);
  for (const item of analysis.items) {
    let entry = materials.find(m => m.key === item.key);
    if (entry?.confirmed && entry.confirmedBranchId !== lot.branchId) {
      warnings.push(item.id + ' 需要按当前投标单位重新确认。');
      entry = { ...entry, confirmed: false };
    }
    const related = attachments.filter(f => f.key === item.key);
    const references = [];
    const applicable = !entry?.notApplicable;
    let status = entry?.confirmed ? (applicable ? '已确认' : '不适用') : '待确认';
    if (!applicable && (!entry.confirmed || !entry.rationale.trim())) {
      warnings.push(item.id + ' 请确认不适用的理由。');
    } else if (applicable && item.required && !entry?.confirmed) {
      warnings.push(item.id + ' 尚未确认必填响应。');
    }
    if (applicable && entry?.confirmed && item.evidenceRequired && !related.length) {
      warnings.push(item.id + ' 缺少要求的原件。');
    }
    if (applicable && item.required && entry?.confirmed && !entry.notes.trim() && !related.length) {
      warnings.push(item.id + ' 缺少响应说明或原件。');
    }
    if (applicable && !entry?.confirmed && (related.length || entry?.notes.trim())) {
      warnings.push(item.id + ' 有尚未确认的资料。');
    }
    if (applicable && entry?.confirmed) {
      related.forEach(file => {
        const provenance = file.provenance;
        if (provenance && ((provenance.validFrom && (provenance.validFrom > today || provenance.validFrom > deadline)) ||
          (provenance.validTo && (provenance.validTo < today || provenance.validTo < deadline)))) {
          warnings.push(item.id + ' 的「' + file.name + '」未覆盖当前日期和投标截止日。');
        }
        if (provenance?.kind === 'company' && provenance.branchId !== lot.branchId &&
          /(?:投标人|投标单位|投标企业|响应供应商)(?:自身|本人|本单位|本企业|本公司|的?(?:营业执照|法定代表人|法人身份证|资质证书))/.test(
            [item.requirement,item.quote,item.material].join(' '))) {
          advisories.push(item.id + ' 的条款涉及投标人自身证照，「' + file.name + '」来自其他单位，请核对本单位证明是否齐全。');
        }
        const label = '附件 ' + (files.length + 1) + '　' + file.name;
        files.push({ ...file, label, kind: 'proof' });
        references.push(label);
      });
    }
    if (!entry && !item.required) status = '未选用';
    matrix.push({ ...item, location: locations[item.line - 1], status, notes: entry?.confirmed ? (applicable ? entry.notes : entry.rationale) : '', references });
  }
  if (lot.bondProofRequired) {
    if (!['paid', 'refunded', 'forfeited'].includes(lot.bondStatus) || !bonds.length) warnings.push('请核对保证金办理状态并上传缴款凭证。');
    for (const file of bonds) {
      files.push({ ...file, kind: 'bond', label: '附件 ' + (files.length + 1) + '　保证金凭证　' + file.name });
    }
  }
  return { warnings, advisories, matrix, files };
}

async function checkCitationScope(db, user, lot, attachments) {
  const citations = attachments.filter(file => file.provenance);
  if (!citations.length) return;
  const ids = [...new Set(citations.map(file => file.provenance.recordId))];
  const { rows } = await db.query(`SELECT r.id,r.sensitive,r.branch_id AS "branchId",r.supplier_id AS "supplierId",
      (r.branch_id IS NOT DISTINCT FROM $2::integer OR $2=ANY(r.grant_branches) OR r.supplier_id IS NOT NULL) AS allowed,
      (s.id IS NULL OR s.active) AS "supplierActive"
    FROM tender_library_records r LEFT JOIN supplier_catalog s ON s.id=r.supplier_id WHERE r.id=ANY($1::integer[]) FOR SHARE OF r`,
  [ids,lot.branchId]);
  const records = new Map(rows.map(record => [record.id, record]));
  for (const file of citations) {
    const citation = file.provenance;
    const record = records.get(citation.recordId);
    if (record?.sensitive && !user.permissions.includes('tender.sensitive')) throw new HttpError(403, '当前账号无权读取引用的敏感原件。');
    if (!record?.allowed || !record.supplierActive || record.branchId !== citation.branchId ||
      (Object.hasOwn(citation,'citedForBranchId') ? citation.citedForBranchId : citation.branchId) !== lot.branchId) {
      throw new HttpError(409, '引用资料的主体、供应商状态或授权与当前投标单位不符，请移除后重新核对。');
    }
    file.sensitive ||= record.sensitive;
    file.authorization = record.branchId === lot.branchId ? '本单位资料' : record.supplierId != null ? '供应商公共资料' : '跨单位授权';
  }
}

export async function approvedSubmission(db, lot) {
  const { rows: [entry] } = await db.query(`SELECT s.id AS "submissionId",s.project_id AS "projectId",s.lot_ids AS "lotIds",s.reason,
      s.submitted_by AS "submitterId",sh.actor_name AS "submitterName",s.submitted_at AS "submittedAt",
      s.decided_by AS "reviewerId",ah.actor_name AS "reviewerName",s.decided_at AS "approvedAt",
      ah.revision AS "lotRevision",ah.snapshot AS "approvedFields"
    FROM tender_project_submissions s JOIN tender_lot_history ah ON ah.lot_id=$1 AND ah.action='approve'
      AND ah.actor_id=s.decided_by AND ah.created_at=s.decided_at
    JOIN tender_lot_history sh ON sh.lot_id=$1 AND sh.action='submit' AND sh.actor_id=s.submitted_by AND sh.created_at=s.submitted_at
    WHERE s.project_id=$2 AND $1=ANY(s.lot_ids) AND s.status='approved' ORDER BY s.id DESC LIMIT 1`, [lot.id,lot.projectId]);
  return entry ?? null;
}

export function mountTenderFinalize(app, { pool, transaction, audit, attachmentDir, ownedDraft, assertApprovedLot, chapterMode = false }) {
  const base = '/api/tenders';
  let rendering = false;
  const permit = (req, _res, next) => {
    if (!req.user.permissions.includes('tender.write')) throw new HttpError(403, '当前账号没有标书制作权限。');
    next();
  };

  const archivePermit = (req, _res, next) => {
    if (!req.user.permissions.some(p => ['tender.write', 'tender.project', 'system.admin'].includes(p))) {
      throw new HttpError(403, '当前账号没有标书归档查看权限。');
    }
    next();
  };
  const archiveSource = 'tender_archives a JOIN tender_drafts d ON d.id=a.draft_id LEFT JOIN tender_projects p ON p.id=a.project_id';
  const archiveScope = (chapterMode ? 'd.edition=2 AND ' : '') + `((a.snapshot IS NULL AND $3 AND d.owner_id=$1)
    OR (a.snapshot IS NOT NULL AND ($5 OR (($2::integer[] IS NULL OR (a.snapshot#>>'{lot,branchId}')::integer=ANY($2)) AND (
      ($3 AND $1 IN ((a.snapshot->>'ownerId')::integer,(a.snapshot#>>'{lot,makerId}')::integer))
      OR ($4 AND p.responsible_id=$1 AND ($2 IS NULL OR p.branch_id=ANY($2))) )))))`;
  const archiveActor = user => [user.id, branchIds(user), user.permissions.includes('tender.write'),
    user.permissions.includes('tender.project'), user.permissions.includes('system.admin')];
  if (!chapterMode) {
  app.get('/api/tenders/drafts/:draftId/check',permit,async(req,res)=>{
    const d=await ownedDraft(req);
    if(!d.lotId)throw new HttpError(409,'请先关联标包。');
    const materials=(await pool.query('SELECT item_key AS key,notes,confirmed,confirmed_branch_id AS "confirmedBranchId",not_applicable AS "notApplicable",rationale FROM tender_materials WHERE draft_id=$1',[d.id])).rows;
    const files=(await pool.query('SELECT item_key AS key,filename AS name,library_provenance AS provenance FROM tender_material_files WHERE draft_id=$1',[d.id])).rows;
    const {rows:[bond]}=await pool.query('SELECT bond_proof_required AS "bondProofRequired",bond_status AS "bondStatus" FROM tender_lots WHERE id=$1',[d.lotId]);
    const {rows:bonds}=await pool.query("SELECT filename AS name FROM tender_lot_files WHERE lot_id=$1 AND kind='bond'",[d.lotId]);
    const edition=prepareTenderEdition(d,{...d.approvedLot,...bond},d.analysis||{items:[]},materials,files,bonds);
    const report=issues(d,edition.matrix);
    report.errors.push(...edition.warnings);
    report.risks.push(...edition.advisories);
    res.json({...report,matrix:edition.matrix});
  });
  async function assemble(req, preview) {
    const requested = preview && req.body?.revision == null ? null : tenderId(req.body?.revision, '请先保存并刷新标书版本。');
    return transaction(pool, async db => {
      const draft = await ownedDraft(req, db, true);
      const lot = await assertApprovedLot(db, req.user, draft.lotId, true);
      if (draft.projectId !== lot.projectId) throw new HttpError(409, '标书与标段所属立项不一致。');
      const revision = requested ?? draft.revision;
      if (draft.revision !== revision) throw new HttpError(409, '正文或资料已有变更，请刷新后重新核对。');
      await assertLibrarySnapshotAccess(db, req.user, draft.id);
      const { rows: materials } = await db.query(`SELECT item_key AS key,notes,confirmed,confirmed_branch_id AS "confirmedBranchId",not_applicable AS "notApplicable",rationale
        FROM tender_materials WHERE draft_id=$1 ORDER BY item_key`, [draft.id]);
      const { rows: attachments } = await db.query(`SELECT id,item_key AS key,filename AS name,mime_type,digest,library_sensitive AS sensitive,
        library_provenance AS provenance FROM tender_material_files WHERE draft_id=$1 ORDER BY id`, [draft.id]);
      await checkCitationScope(db,req.user,lot,attachments);
      if (!preview) {
        const { rows: [existing] } = await db.query('SELECT id,snapshot FROM tender_archives WHERE draft_id=$1 AND revision=$2', [draft.id, revision]);
        if (existing) {
          checkSensitive(req.user, existing.snapshot);
          if (!existing.snapshot) throw new HttpError(409, '此版本已有历史 Word 存档，请保存新版本后定稿。');
          if (existing.snapshot.lot.revision !== lot.revision || existing.snapshot.lot.projectRevision !== lot.projectRevision) {
            throw new HttpError(409, '立项或标段已更新，请保存新版本后定稿。');
          }
          return { id: existing.id, created: false };
        }
      }
      const { rows: [bond] } = await db.query(`SELECT bond_required AS "bondRequired",bond_proof_required AS "bondProofRequired",bond_status AS "bondStatus",bond_amount AS "bondAmount",
        bond_method AS "bondMethod",bond_terms AS "bondTerms",bond_evidence AS "bondEvidence" FROM tender_lots WHERE id=$1`, [lot.id]);
      Object.assign(lot, bond);
      const { rows: bonds } = lot.bondProofRequired ? await db.query(`SELECT id,filename AS name,mime_type FROM tender_lot_files
        WHERE lot_id=$1 AND kind='bond' ORDER BY id`, [lot.id]) : { rows: [] };
      const analysis = draft.analysis ? cleanTenderAnalysis(draft.analysis, draft.requirements) : { items: [], more: false };
      const { warnings, advisories, matrix, files } = prepareTenderEdition(draft, lot, analysis, materials, attachments, bonds);
      const review=issues(draft,matrix);
      warnings.push(...review.errors);
      const template=draft.studio?.template;
      let layout;
      if(template){
        const data=(await db.query('SELECT document FROM tender_patterns WHERE id=$1',[template.id])).rows[0];
        if(!data) throw new HttpError(409,'请重新选择模板。');
        const vars={'项目名称':lot.projectName,'投标单位':lot.branchName,'标包编号':lot.number,'投标总价':draft.studio.price?.total,'金额大写':draft.studio.price?.capital};
        const map={};
        for(const [key,v] of Object.entries(template.map)){
          map[key]=Object.hasOwn(vars,v)?vars[v]:v;
          if(!map[key]) warnings.push('模板字段未完成：'+key);
        }
        layout={bytes:data.document,map};
      }
      const { rows: sources } = await db.query(`SELECT id,name,mime_type,digest,extracted,created_at AS "createdAt"
          FROM tender_sources WHERE draft_id=$1 ORDER BY id`, [draft.id]);
      const approval = await approvedSubmission(db, lot);
      if (!approval || approval.approvedFields?.project?.branch_id !== lot.branchId) warnings.push('当前投标单位缺少可核对的标段审批单及通过时的快照。');
      if (!sources.length) warnings.push('请先上传本标包的招标原件。');
      if (!preview && warnings.length) throw new HttpError(409, warnings.join('\n'));
      if (rendering) throw new HttpError(429, '正在排版另一份标书，请稍后重试。');
      rendering = true;
      try {
        for (const file of files) {
          const table = file.kind === 'bond' ? 'tender_lot_files' : 'tender_material_files';
          const { rows: [source] } = await db.query('SELECT document FROM ' + table + ' WHERE id=$1', [file.id]);
          file.document = source.document;
          file.digest ??= digest(source.document);
        }
        const { document, pdf } = await renderTenderEdition({...draft,content:official(draft,lot),layout}, lot, matrix, preview ? [...warnings,...advisories] : warnings, files);
        if (preview) {
          await audit(db, req.user, 'tender.preview', 'tenders', draft.id, { revision }, lot.branchId);
          return { title: draft.title, pdf };
        }
        const proofs = files.map(({document: _document, ...metadata}) => metadata);
        const snapshot = { ownerId: draft.ownerId, draft, lot, approval, review, advisories, matrix, sources, proofs, materials, archivedBy: { id: req.user.id, name: req.user.name },
          sensitive: attachments.some(file => file.sensitive), docxDigest: digest(document), pdfDigest: digest(pdf) };
        const { rows: [item] } = await db.query(`INSERT INTO tender_archives(draft_id,project_id,revision,title,document,pdf_document,snapshot)
          VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [draft.id, lot.projectId, revision, draft.title, document, pdf, snapshot]);
        await db.query(`INSERT INTO tender_archive_files(archive_id,kind,origin_id,filename,mime_type,digest,document)
          SELECT $1,'source',id,name,mime_type,digest,document FROM tender_sources WHERE draft_id=$2`, [item.id, draft.id]);
        for (const file of files) {
          await db.query(`INSERT INTO tender_archive_files(archive_id,kind,origin_id,filename,mime_type,digest,document)
            VALUES($1,$2,$3,$4,$5,$6,$7)`, [item.id, file.kind, file.id, file.name, file.mime_type, file.digest, file.document]);
        }
        const directory = await getAttachmentDirectory(db, 'tenders');
        const key = randomUUID();
        await audit(db, req.user, 'tender.archive', 'tender-archives', item.id, { draftId: draft.id, revision, lotId: lot.id, directory, key }, lot.branchId);
        await storeTenderFiles(directory, attachmentDir, document, pdf, key);
        return { id: item.id, created: true };
      } finally {
        rendering = false;
      }
    });
  }

  app.post(base + '/drafts/:draftId/preview', permit, async (req, res) => {
    const result = await assemble(req, true);
    downloadable(res, result.title + '.pdf', result.pdf, 'application/pdf', true);
  });

  app.post(base + '/drafts/:draftId/archive', permit, async (req, res) => {
    const result = await assemble(req, false);
    res.status(result.created ? 201 : 200).json({ id: result.id });
  });

  }
  if (chapterMode) mountBidArchives(app,{pool,transaction,audit,archiveForUser,archivePermit});
  async function archiveForUser(req, db) {
    const id = tenderId(req.params.id, '标书存档不存在。', 404);
    const { rows: [archive] } = await db.query(`SELECT a.id,a.title,a.revision,a.archived_at AS "archivedAt",a.snapshot
      FROM ${archiveSource} WHERE ${archiveScope} AND a.id=$6`, [...archiveActor(req.user), id]);
    if (!archive) throw new HttpError(404, '标书存档不存在。');
    checkSensitive(req.user, archive.snapshot);
    return archive;
  }

  app.get(base + '/archives', archivePermit, async (req, res) => {
    const page = tenderPagination(req.query.page);
    const project = req.query.projectId == null ? null : tenderId(req.query.projectId, '立项编号无效。');
    const { rows } = await pool.query(`SELECT a.id,a.title,a.revision,a.project_id AS "projectId",
      COALESCE(a.snapshot#>>'{lot,projectName}',CASE WHEN $5 OR ($1 IN (p.owner_id,p.responsible_id)
        AND ($2::integer[] IS NULL OR p.branch_id IS NULL OR p.branch_id=ANY($2))) THEN p.name END) AS "projectName",
      a.snapshot#>>'{lot,name}' AS "lotName",
      a.archived_at AS "archivedAt",(a.pdf_document IS NOT NULL) AS "hasPdf"
      FROM ${archiveSource} WHERE ${archiveScope} AND ($6 OR NOT COALESCE((a.snapshot->>'sensitive')::boolean,false))
        AND ($7::integer IS NULL OR a.project_id=$7) ORDER BY a.id DESC LIMIT $8 OFFSET $9`,
    [...archiveActor(req.user), req.user.permissions.includes('tender.sensitive'), project, ...page.parameters]);
    res.json(page.result(rows));
  });

  app.get(base + '/archives/:id', archivePermit, async (req, res) => res.json(await archiveForUser(req, pool)));

  app.get(base + '/archives/:id/export', archivePermit, async (req, res) => {
    const archive = await archiveForUser(req, pool);
    const format = req.query.format ?? 'docx';
    if (!['docx', 'pdf'].includes(format)) throw new HttpError(400, '请选择 Word 或 PDF 格式。');
    const column = format === 'pdf' ? 'pdf_document' : 'document';
    const { rows: [file] } = await pool.query('SELECT ' + column + ' AS document FROM tender_archives WHERE id=$1', [archive.id]);
    if (!file.document) throw new HttpError(409, '此历史版本只保存了 Word 文件。');
    await audit(pool, req.user, 'tender.archive-export', 'tender-archives', archive.id, { format }, archive.snapshot?.lot.branchId);
    downloadable(res, archive.title + '.' + format, file.document, format === 'pdf' ? 'application/pdf' : docxType);
  });

  app.get(base + '/archives/:id/files/:kind/:originId', archivePermit, async (req, res) => {
    const archive = await archiveForUser(req, pool);
    const origin = tenderId(req.params.originId, '归档原件不存在。', 404);
    const { rows: [file] } = await pool.query(`SELECT filename,mime_type,document FROM tender_archive_files
      WHERE archive_id=$1 AND kind=$2 AND origin_id=$3`, [archive.id, req.params.kind, origin]);
    if (!file) throw new HttpError(404, '归档原件不存在。');
    await audit(pool, req.user, 'tender.archive-file', 'tender-archives', archive.id,
      { kind: req.params.kind, originId: origin }, archive.snapshot?.lot.branchId);
    downloadable(res, file.filename, file.document, file.mime_type);
  });
}
