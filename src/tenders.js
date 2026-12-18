import { HttpError } from './errors.js';
import { branchIds } from './branch-scope.js';
import { callModel, enabledTenderModels } from './tender-models.js';
import { confirmedMaterials, mountTenderMaterials } from './tender-materials.js';
import { mountTenderProjects, projectActor, assertApprovedLot, tenderId, tenderPagination } from './tender-projects.js';
import { mountTenderSources } from './tender-sources.js';
import { mountTenderLibrary, assertLibrarySnapshotAccess } from './tender-library.js';
import { mountTenderFinalize } from './tender-finalize.js';
import { remapReferences, cleanTenderAnalysis, decodeTenderAnalysis, tenderAnalysisPrompt, tenderCategories, tenderWritingPrompt } from './tender-workflow.js';


import {mountStudio,remember} from './tender-studio.js';
const maxRequirements = 800000;
const maxContent = 800000;
const draftColumns = `id, owner_id AS "ownerId", lot_id AS "lotId", title, content, studio, analysis,previous_analysis AS "previousAnalysis",lot_revision AS "lotRevision", revision, project_id AS "projectId", updated_at AS "updatedAt",
  requirements, model_provider AS model, notes`;
function text(value, label, limit, optional = false) {
  const normalized = typeof value === 'string' ? value.trim().toWellFormed() : '';
  if ((!optional && !normalized) || normalized.length > limit || normalized.includes('\0')) {
    throw new HttpError(400, label + '最多 ' + limit + ' 字' + (optional ? '。' : '，请填写有效内容。'));
  }
  return normalized;
}

export function mountTenders(app, { pool, permit, transaction, audit, attachmentDir }) {
  const active = new Set();
  const deps = { pool, permit, transaction, audit, attachmentDir, ownedDraft, assertApprovedLot };
  mountTenderProjects(app, { ...deps, text });
  mountTenderLibrary(app, deps);
  mountTenderFinalize(app, deps);
  app.use('/api/tenders', (req, _res, next) => { permit(req.user, 'tender.write'); next(); });
  mountTenderMaterials(app, deps);
  mountTenderSources(app, deps);
  mountStudio(app,{...deps,runModel});
  app.get('/api/tenders/models', async (_req, res) => res.json({ items: await enabledTenderModels(pool), categories: tenderCategories }));

  app.post('/api/tenders/lots/:lotId/workspace', async (req, res) => {
    const draft = await transaction(pool, async db => {
      const lot = await assertApprovedLot(db, req.user, req.params.lotId, true);
      const values = [lot.id, lot.projectId, lot.makerId, lot.projectName + ' · ' + lot.name];
      await db.query(`INSERT INTO tender_drafts(lot_id,project_id,owner_id,title,content)
        VALUES ($1,$2,$3,$4,'') ON CONFLICT (lot_id) WHERE lot_id IS NOT NULL DO NOTHING`,values);
      return (await db.query('SELECT id FROM tender_drafts WHERE lot_id=$1',[lot.id])).rows[0];
    });
    res.json(draft);
  });
  app.post('/api/tenders/drafts/:draftId/bind', async (req,res) => {
    const draft = await transaction(pool, async db => {
      const row = await ownedDraft(req, db, true);
      if (row.lotId) throw new HttpError(409,'这份标书已经绑定标包。');
      const lot = await assertApprovedLot(db,req.user,req.body?.lotId,true);
      if (row.projectId && row.projectId !== lot.projectId) throw new HttpError(409,'请选择原立项下的标包。');
      if ((await db.query('SELECT id FROM tender_drafts WHERE lot_id=$1',[lot.id])).rowCount) throw new HttpError(409,'该标包已有工作稿。');
      await db.query('UPDATE tender_drafts SET lot_id=$2,project_id=$3,revision=revision+1 WHERE id=$1',[row.id,lot.id,lot.projectId]);
      await audit(db,req.user,'tender.bind','tenders',row.id,{lotId:lot.id});
      return { id:row.id };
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
      return await callModel(pool, attachmentDir, model, messages, { signal: cancel.signal });
    } finally {
      active.delete(actorId);
    }
  }

  app.post('/api/tenders/analyze', async (req, res) => {
    const model = text(req.body?.model, '模型服务商', 20);
    const requirements = text(req.body?.requirements, '招标要求', maxRequirements);
    const draft = await ownedDraft(req,pool,false,req.body?.draftId);
    if (!draft.lotId || !(await pool.query('SELECT id FROM tender_sources WHERE draft_id=$1 LIMIT 1',[draft.id])).rowCount)
      throw new HttpError(409,'请先为已批准标包上传招标原件。');
    const result = await runModel(req, res, model, tenderAnalysisPrompt(requirements));
    res.json(decodeTenderAnalysis(result, requirements));
  });

  app.post('/api/tenders/generate', async (req, res) => {
    const body = req.body ?? {};
    const model = text(body.model, '模型服务商', 20);
    
    const requirements = text(body.requirements, '招标要求', maxRequirements);
    
    const draft = await ownedDraft(req,pool,false,body.draftId);
    if (!draft.lotId || !draft.analysis || draft.requirements !== requirements || draft.model !== model || draft.revision !== body.revision)
      throw new HttpError(409,'请先保存本标包最新的条款分析。');
    await assertLibrarySnapshotAccess(pool,req.user,draft.id);
    const analysis = cleanTenderAnalysis(draft.analysis,requirements);
    
    const section = text(body.section ?? '', '指定章节', 60, true);
    if(draft.studio?.locks?.some(s=>!section||s===section))throw new HttpError(409,'章节已锁定，请先解锁。');
    if (section) {
      analysis.items = analysis.items.filter(item => item.section === section);
      if (!analysis.sections.includes(section)) throw new HttpError(400,'该章节不在当前框架内。');
      analysis.sections=[section];
    }
    const materials = await confirmedMaterials(pool,draft,analysis);
    const messages = tenderWritingPrompt({ title:'本标包', requirements:analysis.items.map(i=>i.quote).join('\n'), notes:'', analysis, materials });
    if (section) messages[0].content += '\n仅输出所选章节，包含章节标题，勿重复全书目录。';
    const result = await runModel(req,res,model,messages);
    const output = result.content.replaceAll('\0', '');
    await audit(pool, req.user, 'tender.generate', 'tenders', null, { provider: model });
    res.json({ content: output.slice(0, maxContent).toWellFormed(), truncated: result.truncated || output.length > maxContent });
  });

  app.get('/api/tenders/drafts', async (req, res) => {
    const paging = tenderPagination(req.query.page);
    const { rows } = await pool.query(`SELECT d.id,d.title,d.lot_id AS "lotId",d.revision,d.updated_at AS "updatedAt",
      p.name AS "projectName",l.name AS "lotName",(d.content <> '') AS "hasContent",a.id AS "archiveId"
      FROM tender_drafts d LEFT JOIN tender_lots l ON l.id=d.lot_id LEFT JOIN tender_projects p ON p.id=d.project_id
      LEFT JOIN tender_archives a ON a.draft_id=d.id AND a.revision=d.revision
      WHERE p.deleted_at IS NULL AND ((d.lot_id IS NULL AND d.owner_id=$2) OR (l.review_status='approved' AND ($1 OR
        (COALESCE(l.maker_id,p.default_maker_id)=$2 AND ($3::integer[] IS NULL OR p.branch_id=ANY($3))))))
      ORDER BY d.id DESC LIMIT $4 OFFSET $5`,[...projectActor(req.user), branchIds(req.user),...paging.parameters]);
    res.json(paging.result(rows));
  });

  app.param('draftId', (_req, _res, next, value) => {
    tenderId(value, '标书不存在。', 404);
    next();
  });

  async function ownedDraft(req, db = pool, lock = false, id = req.params.draftId) {
    const { rows: [draft] } = await db.query(`SELECT ${draftColumns} FROM tender_drafts WHERE id=$1` + (lock ? ' FOR UPDATE' : ''),
      [tenderId(id,'请选择标书工作稿。')]);
    if (!draft || (!draft.lotId && draft.ownerId !== req.user.id)) throw new HttpError(404,'标书不存在或无权查看。');
    if (!draft.lotId && draft.projectId && (await db.query('SELECT FROM tender_projects WHERE id=$1 AND deleted_at IS NOT NULL',[draft.projectId])).rowCount) {
      throw new HttpError(404,'该标书关联的投标立项已删除。');
    }
    if (draft.lotId) {
      draft.approvedLot=await assertApprovedLot(db,req.user,draft.lotId,lock);
      await assertLibrarySnapshotAccess(db,req.user,draft.id);
    }
    return draft;
  }

  app.get('/api/tenders/drafts/:draftId', async (req, res) => {
    const draft = await ownedDraft(req);
    if (draft.analysis) draft.analysis = cleanTenderAnalysis(draft.analysis,draft.requirements);
    res.json(draft);
  });

  app.put('/api/tenders/drafts/:draftId', async (req,res) => {
    const body = req.body ?? {};
    const updated = await transaction(pool,async db => {
      const draft = await ownedDraft(req,db,true);
      if (!draft.lotId) throw new HttpError(409,'请先关联已批准标包。');
      if (draft.revision !== Number(body.revision)) throw new HttpError(409,'工作稿已有更新，请重新打开后再保存。');
      const title = text(body.title,'标书名称',160);
      const requirements = text(body.requirements ?? draft.requirements,'招标正文',maxRequirements,true);
      const model = text(body.model ?? draft.model,'模型服务商',20,true);
      const notes = text(body.notes ?? draft.notes,'补充要求',8000,true);
      let content = text(body.content ?? draft.content,'标书正文',maxContent,true);
      let analysis = draft.requirements === requirements && draft.model === model ? draft.analysis : null;
      if (body.workspace === true) {
        if (!(await db.query('SELECT id FROM tender_sources WHERE draft_id=$1 LIMIT 1',[draft.id])).rowCount)
          throw new HttpError(409,'请上传招标原件后再确认条款。');
        analysis = cleanTenderAnalysis(body.analysis,requirements);
        content=remapReferences(content,draft.analysis||draft.previousAnalysis,analysis);
        if(content.length>maxContent)throw new HttpError(400,'请精简正文后再确认条款。');
        if (!analysis.items.length || analysis.items.length !== body.analysis.items.length)
          throw new HttpError(400,'请核对条款及其原文依据。');
      }
      const {rows:[saved]} = await db.query(`UPDATE tender_drafts SET title=$2,requirements=$3,model_provider=$4,
        notes=$5,content=$6,previous_analysis=CASE WHEN $7::jsonb IS NULL THEN COALESCE(analysis,previous_analysis) ELSE previous_analysis END,
        analysis=$7,lot_revision=$8,revision=revision+1,updated_at=now() WHERE id=$1 AND
        (title,requirements,model_provider,notes,content,analysis,lot_revision) IS DISTINCT FROM
        ($2,$3,$4,$5,$6,$7::jsonb,$8::int) RETURNING ${draftColumns}`,
        [draft.id,title,requirements,model,notes,content,analysis,draft.approvedLot.revision]);
      if (!saved) return draft;
      await remember(db,draft,req.user);
      await audit(db,req.user,'tender.update','tenders',draft.id,{revision:saved.revision});
      return saved;
    });
    res.json(updated);
  });
}
