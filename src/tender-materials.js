import { readTenderProofText } from './tender-proof-text.js';
import { createHash } from 'node:crypto';
import { basename, extname } from 'node:path';
import multer from 'multer';
import { HttpError } from './errors.js';
import { tenderId } from './tender-projects.js';
import { assertLibrarySnapshotAccess, sendTenderProof } from './tender-library.js';
import { cleanTenderAnalysis } from './tender-workflow.js';


const maxFile = 20 * 1024 * 1024;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: maxFile, files: 1, fields: 0, parts: 2 } }).single('file');
const types = {
  '.pdf': ['application/pdf', Buffer.from('%PDF-')],
  '.jpg': ['image/jpeg', Buffer.from('ffd8ff', 'hex')],
  '.jpeg': ['image/jpeg', Buffer.from('ffd8ff', 'hex')],
  '.png': ['image/png', Buffer.from('89504e470d0a1a0a', 'hex')],
};

export async function tenderMaterials(db, draftId) {
  const { rows } = await db.query(`SELECT m.item_key AS key, m.requirement, m.notes,
    (m.confirmed AND COALESCE(m.confirmed_branch_id=(SELECT p.branch_id FROM tender_drafts d
      JOIN tender_projects p ON p.id=d.project_id WHERE d.id=m.draft_id),false)) AS confirmed,m.not_applicable AS "notApplicable",m.rationale,
    COALESCE(jsonb_agg(jsonb_build_object('id', f.id, 'name', f.filename, 'extracted', f.extracted, 'fromLibrary', f.library_provenance IS NOT NULL) ORDER BY f.id)
      FILTER (WHERE f.id IS NOT NULL), '[]') AS files
    FROM tender_materials m LEFT JOIN tender_material_files f USING (draft_id, item_key)
    WHERE m.draft_id = $1 GROUP BY m.draft_id, m.item_key ORDER BY m.item_key`, [draftId]);
  return rows;
}

export async function confirmedMaterials(db, draft, analysis) {
  const active = draft.analysis ? new Set(cleanTenderAnalysis(draft.analysis, draft.requirements).items.map(item => item.key)) : new Set();
  const { rows } = await db.query(`SELECT item_key,notes FROM tender_materials WHERE draft_id=$1 AND confirmed AND NOT not_applicable
    AND confirmed_branch_id=(SELECT p.branch_id FROM tender_drafts d JOIN tender_projects p ON p.id=d.project_id WHERE d.id=$1)`, [draft.id]);
  const notes = new Map(rows.map(row => [row.item_key, row.notes]));
  const materials = analysis.items.filter(item => active.has(item.key) && notes.get(item.key)?.trim())
    .map(item => ({ 编号: item.id, 确认资料: notes.get(item.key) }));
  if (materials.reduce((total, item) => total + item.确认资料.length, 0) > 40000) {
    throw new HttpError(400, '已确认的补件信息超过 40,000 字，请在清单中精简后重新生成。');
  }
  return materials;
}

function currentItem(req, draft) {
  const item = draft.analysis && cleanTenderAnalysis(draft.analysis, draft.requirements || undefined).items.find(item => item.key === req.params.itemKey);
  if (!item) throw new HttpError(404, '这项招标要求已更新，请重新打开标书。');
  return item;
}

export function mountTenderMaterials(app, { pool, transaction, audit, ownedDraft }) {
  async function editable(req,db) {
    const draft=await ownedDraft(req,db,true);
    if (!draft.lotId) throw new HttpError(409,'请先关联已批准的标包。');
    if (draft.revision !== Number(req.get('X-Draft-Revision'))) throw new HttpError(409,'标书版本已更新，请重新打开。');
    return draft;
  }
  const bump=(db,id)=>db.query('UPDATE tender_drafts SET revision=revision+1, updated_at=now() WHERE id=$1',[id]);
  const base = '/api/tenders/drafts/:draftId/materials';
  const reading = new Set();
  const dataFile = (req, res, next) => upload(req, res, error => {
    if (error?.code === 'LIMIT_FILE_SIZE') return next(new HttpError(413, '单份补件最多 20 MB。'));
    if (error) return next(new HttpError(400, '请选择有效的补件文件。'));
    next();
  });

  app.get(base, async (req,res) => {
    const draft=await ownedDraft(req);
    await assertLibrarySnapshotAccess(pool,req.user,draft.id);
    res.json({items:await tenderMaterials(pool,draft.id),revision:draft.revision});
  });

  app.post(base + '/:itemKey/files', async (req, _res, next) => {
    currentItem(req, await ownedDraft(req));
    next();
  }, dataFile, async (req, res) => {
    const file = req.file;
    const extension = extname(file?.originalname ?? '').toLowerCase();
    const format = types[extension];
    if (!format || !file.buffer.subarray(0, format[1].length).equals(format[1])) {
      throw new HttpError(400, '补件支持 PDF、JPG、JPEG 或 PNG。');
    }
    const actor = req.user.id;
    const decoded = Buffer.from(file.originalname, 'latin1').toString('utf8');
    const rawName = /^[\x00-\xff]+$/.test(file.originalname) && !decoded.includes('\ufffd') ? decoded : file.originalname;
    const name = basename(rawName).replace(/[\p{Cc}]/gu, '').slice(0, 180).toWellFormed() || '补件' + extension;
    const digest = createHash('sha256').update(file.buffer).digest('hex');
    const draftId = Number(req.params.draftId);
    const itemKey = req.params.itemKey;
    const duplicate = async db => (await db.query(`SELECT id, filename AS name, extracted FROM tender_material_files
      WHERE draft_id = $1 AND item_key = $2 AND digest = $3`, [draftId, itemKey, digest])).rows[0];
    const existing = await duplicate(pool);
    if (existing) { await assertLibrarySnapshotAccess(pool,req.user,draftId,existing.id); return res.json({item:existing,revision:Number(req.get('X-Draft-Revision'))}); }
    if (reading.has(actor) || reading.size >= 3) throw new HttpError(429, '当前有文件正在识别，请稍后重试。');
    reading.add(actor);
    try {
      const extracted = (await readTenderProofText(file.buffer, extension).catch(() => ''))
        .replace(/[\u0000\u000c]/g, '\n').trim().slice(0, 3000).toWellFormed();
      const result = await transaction(pool, async db => {
        const draft = await editable(req,db);
        const item = currentItem(req, draft);
        const repeated = await duplicate(db);
        if (repeated) { await assertLibrarySnapshotAccess(db,req.user,draftId,repeated.id); return {item:repeated,revision:draft.revision}; }
        const { rows: [usage] } = await db.query(`SELECT count(*)::int AS count, COALESCE(sum(octet_length(document)), 0) AS bytes
          FROM tender_material_files WHERE draft_id = $1`, [draft.id]);
        if (usage.count >= 60 || Number(usage.bytes) + file.size > 200 * 1024 * 1024) {
          throw new HttpError(413, '每份标书最多保存 60 个补件，合计不超过 200 MB。');
        }
        await db.query(`INSERT INTO tender_materials (draft_id, item_key, requirement) VALUES ($1,$2,$3)
          ON CONFLICT (draft_id, item_key) DO UPDATE SET confirmed = false`, [draft.id, item.key, item.requirement]);
        const { rows: [saved] } = await db.query(`INSERT INTO tender_material_files
          (draft_id, item_key, filename, mime_type, digest, extracted, document) VALUES ($1,$2,$3,$4,$5,$6,$7)
          RETURNING id, filename AS name, extracted`, [draft.id, item.key, name, format[0], digest, extracted, file.buffer]);
        await audit(db, req.user, 'tender.material-upload', 'tenders', draft.id, { fileId: saved.id });
        await bump(db,draft.id);
        return {item:saved,revision:draft.revision+1};
      });
      res.status(201).json(result);
    } finally {
      reading.delete(actor);
    }
  });

  app.put(base + '/:itemKey', async (req, res) => {
    const { notes, confirmed, notApplicable=false, rationale='' } = req.body ?? {};
    if (typeof notApplicable!=='boolean' || typeof rationale!=='string' || rationale.length>1000 || (notApplicable && !rationale.trim())) throw new HttpError(400,'请填写不适用依据（最多 1000 字）。');
    if (typeof notes !== 'string' || notes.length > 3000 || notes.includes('\0') || typeof confirmed !== 'boolean') {
      throw new HttpError(400, '每项补件说明最多 3,000 字。');
    }
    const entry = await transaction(pool, async db => {
      const draft = await editable(req,db);
      const item = currentItem(req, draft);
      if (confirmed && !notApplicable && (!notes.trim() || item.evidenceRequired)) {
        const result = await db.query('SELECT 1 FROM tender_material_files WHERE draft_id = $1 AND item_key = $2 LIMIT 1', [draft.id, item.key]);
        if (!result.rowCount) throw new HttpError(400, '本项需要先上传证明原件，或按条款填写响应说明。');
      }
      const { rows: [saved] } = await db.query(`INSERT INTO tender_materials (draft_id, item_key, requirement, notes, confirmed,not_applicable,rationale,confirmed_branch_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,CASE WHEN $5 THEN (SELECT branch_id FROM tender_projects WHERE id=$8) END) ON CONFLICT (draft_id, item_key) DO UPDATE
        SET notes = EXCLUDED.notes, confirmed = EXCLUDED.confirmed,not_applicable=EXCLUDED.not_applicable,rationale=EXCLUDED.rationale,confirmed_branch_id=EXCLUDED.confirmed_branch_id RETURNING item_key AS key, notes, confirmed`,
        [draft.id, item.key, item.requirement, notes.trim().toWellFormed(), confirmed,notApplicable,rationale.trim(),draft.projectId]);
      await audit(db, req.user, 'tender.material-update', 'tenders', draft.id, { itemKey: item.key, confirmed });
      await bump(db,draft.id);
      return {item:saved,revision:draft.revision+1};
    });
    res.json(entry);
  });

  app.get(base + '/files/:fileId', async (req, res) => {
    const draft = await ownedDraft(req);
    const id = tenderId(req.params.fileId, '补件文件不存在。', 404);
    await assertLibrarySnapshotAccess(pool,req.user,draft.id,id);
    const { rows: [file] } = await pool.query('SELECT filename, mime_type, document FROM tender_material_files WHERE draft_id = $1 AND id = $2', [draft.id, id]);
    if (!file) throw new HttpError(404, '补件文件不存在。');
    sendTenderProof(req,res,file);
  });

  app.delete(base + '/files/:fileId', async (req, res) => {
    const id = tenderId(req.params.fileId, '补件文件不存在。', 404);
    const revision=await transaction(pool, async db => {
      const draft = await editable(req,db);
      const { rows: [file] } = await db.query('DELETE FROM tender_material_files WHERE draft_id = $1 AND id = $2 RETURNING item_key', [draft.id, id]);
      if (!file) throw new HttpError(404, '补件文件不存在。');
      await db.query('UPDATE tender_materials SET confirmed = false WHERE draft_id = $1 AND item_key = $2', [draft.id, file.item_key]);
      await assertLibrarySnapshotAccess(db,req.user,draft.id);
      await bump(db,draft.id);
      await audit(db, req.user, 'tender.material-delete', 'tenders', draft.id, { fileId: id });
      return draft.revision+1;
    });
    res.json({ok:true,revision});
  });
}
