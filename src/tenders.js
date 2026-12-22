import { HttpError } from './errors.js';
import { branchIds } from './branch-scope.js';
import { callModel, enabledTenderModels } from './tender-models.js';
import { mountBids } from './bid-workspace.js';
import { mountTenderProjects, projectActor, assertApprovedLot, tenderId, tenderPagination } from './tender-projects.js';
import { mountTenderSources } from './tender-sources.js';
import { mountTenderLibrary, assertLibrarySnapshotAccess } from './tender-library.js';
import { mountTenderFinalize } from './tender-finalize.js';
import { tenderCategories } from './tender-workflow.js';
const draftColumns = `id, owner_id AS "ownerId", lot_id AS "lotId", bid_branch_id AS "bidBranchId", title, content, studio, analysis,previous_analysis AS "previousAnalysis",lot_revision AS "lotRevision", revision, project_id AS "projectId", updated_at AS "updatedAt",
  requirements, model_provider AS model, notes`;
function text(value, label, limit, optional = false) {
  const normalized = typeof value === 'string' ? value.trim().toWellFormed() : '';
  if ((!optional && !normalized) || normalized.length > limit || normalized.includes('\0')) {
    throw new HttpError(400, label + '最多 ' + limit + ' 字' + (optional ? '。' : '，请填写有效内容。'));
  }
  return normalized;
}

export function mountTenders(app, { pool, permit, transaction, audit, attachmentDir, modelClient=callModel }) {
  const active = new Set();
  const deps = { pool, permit, transaction, audit, attachmentDir, ownedDraft, assertApprovedLot };
  mountTenderProjects(app, { ...deps, text });
  mountTenderLibrary(app, deps);
  mountTenderFinalize(app, {...deps,chapterMode:true});
  app.use('/api/tenders', (req, _res, next) => { permit(req.user, 'tender.write'); next(); });
  mountTenderSources(app, deps);
  mountBids(app,{...deps,runModel});
  app.get('/api/tenders/models', async (_req, res) => res.json({ items: await enabledTenderModels(pool), categories: tenderCategories }));

  app.post('/api/tenders/lots/:lotId/workspace', async (req, res) => {
    const draft = await transaction(pool, async db => {
      const lot = await assertApprovedLot(db, req.user, req.params.lotId, true);
      const values = [lot.id, lot.projectId, lot.makerId, lot.projectName + ' · ' + lot.name,lot.branchId];
      await db.query(`INSERT INTO tender_drafts(lot_id,project_id,owner_id,title,content,edition,bid_branch_id)
        VALUES ($1,$2,$3,$4,'',2,$5) ON CONFLICT (lot_id,edition) DO NOTHING`,values);
      return (await db.query('SELECT id FROM tender_drafts WHERE lot_id=$1 AND edition=2',[lot.id])).rows[0];
    });
    res.json(draft);
  });
  async function runModel(req, res, model, messages) {
    const actorId = req.user.id;
    if (active.has(actorId)) throw new HttpError(409, '当前账号已有模型请求，请稍后再试。');
    if (active.size >= 8) throw new HttpError(503, '模型请求较多，请稍后再试。');
    const cancel = new AbortController();
    res?.on('close', () => cancel.abort());
    active.add(actorId);
    try {
      return await modelClient(pool, attachmentDir, model, messages, { signal: cancel.signal });
    } finally {
      active.delete(actorId);
    }
  }

  app.get('/api/tenders/drafts', async (req, res) => {
    const paging = tenderPagination(req.query.page);
    const { rows } = await pool.query(`SELECT d.id,d.title,d.lot_id AS "lotId",d.revision,d.updated_at AS "updatedAt",
      p.name AS "projectName",l.name AS "lotName",(d.content <> '') AS "hasContent",a.id AS "archiveId"
      FROM tender_drafts d LEFT JOIN tender_lots l ON l.id=d.lot_id LEFT JOIN tender_projects p ON p.id=d.project_id
      LEFT JOIN tender_archives a ON a.draft_id=d.id AND a.revision=d.revision
      WHERE d.edition=2 AND p.deleted_at IS NULL AND ((d.lot_id IS NULL AND d.owner_id=$2) OR (l.review_status='approved' AND ($1 OR
        (COALESCE(l.maker_id,p.default_maker_id)=$2 AND ($3::integer[] IS NULL OR p.branch_id=ANY($3))))))
      ORDER BY d.id DESC LIMIT $4 OFFSET $5`,[...projectActor(req.user), branchIds(req.user),...paging.parameters]);
    res.json(paging.result(rows));
  });

  app.param('draftId', (_req, _res, next, value) => {
    tenderId(value, '标书不存在。', 404);
    next();
  });

  async function ownedDraft(req, db = pool, lock = false, id = req.params.draftId) {
    const { rows: [draft] } = await db.query(`SELECT ${draftColumns} FROM tender_drafts WHERE edition=2 AND id=$1` + (lock ? ' FOR UPDATE' : ''),
      [tenderId(id,'请选择标书工作稿。')]);
    if (!draft || (!draft.lotId && draft.ownerId !== req.user.id)) throw new HttpError(404,'标书不存在或无权查看。');
    if (!draft.lotId && draft.projectId && (await db.query('SELECT FROM tender_projects WHERE id=$1 AND deleted_at IS NOT NULL',[draft.projectId])).rowCount) {
      throw new HttpError(404,'该标书关联的投标立项已删除。');
    }
    if (draft.lotId) {
      draft.approvedLot=await assertApprovedLot(db,req.user,draft.lotId,lock);
      if(draft.bidBranchId!==draft.approvedLot.branchId) throw new HttpError(409,'投标单位已变化，不能继续使用原单位资料。');
      if(draft.studio.sensitive&&!req.user.permissions.includes('tender.sensitive'))throw new HttpError(403,'没有敏感资料读取权限。');
      await assertLibrarySnapshotAccess(db,req.user,draft.id);
    }
    return draft;
  }

}
